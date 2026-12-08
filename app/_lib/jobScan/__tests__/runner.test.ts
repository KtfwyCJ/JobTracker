import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CallModel } from '../../resume/llm'
import { readLog, writeLog, type LogRow } from '../log'
import { BusyError, RefusedError, canRankPhase, currentState, markPushed, push, pushView, startRank, startScan, __resetRunnerForTests, type RunnerDeps } from '../runner'
import { EMPTY_STATE, readState, stripDescriptions, writeState } from '../state'
import { readUsage, usageSummary } from '../usage'
import type { SourceResult } from '../sources'
import type { RawScanJob, ScanJob, ScanSource, ScanState } from '../types'

const NOW = new Date(2026, 11, 7, 12, 0, 0)
const DESC = 'D'.repeat(300)

const raw = (over: Partial<RawScanJob> = {}): RawScanJob => ({
  source: 'freehire',
  sourceId: Math.random().toString(36).slice(2),
  title: 'Software Engineer',
  company: 'Acme',
  location: 'Berlin, Germany',
  url: 'https://example.com/job',
  postedAt: '2026-12-01T00:00:00.000Z',
  description: DESC,
  ...over,
})

const ok = (source: ScanSource, jobs: RawScanJob[]) => async (): Promise<SourceResult> => ({
  jobs,
  status: { source, status: 'ok', count: jobs.length },
})

const rankOut = (technical = 80) => ({
  eligibility: { verdict: 'PASS', quote: '' },
  language: { verdict: 'PASS', quote: '' },
  location: { verdict: 'PASS', note: '' },
  technical,
  experience: 80,
  career: 80,
  strengths: ['s'],
  gaps: ['g'],
  deadline: null,
})

/** Triage: fit from a title→fit map (default High). Rank: success unless the title is in `failRank`. */
/** Triage prompts list numbered titles; rank prompts start with "Title:". */
const isRankPrompt = (user: string) => /^Title: /m.test(user)
const HAIKU = 'claude-haiku-5-5'

/**
 * Triage: fit from a title→fit map (default High). Rank: success unless the title is in `failRank`;
 * `screen` sets the Haiku screening result per title (default: passes to the Opus stage).
 * `calls.rank` lists final-stage (Opus) rank calls, `calls.screen` the Haiku ones.
 */
function fakeCall(opts: { fits?: Record<string, string>; failRank?: string[]; screen?: Record<string, number | 'german'> } = {}) {
  const calls = { triage: 0, rank: [] as string[], screen: [] as string[], models: [] as (string | undefined)[], efforts: [] as string[] }
  const call: CallModel = async ({ user, effort, model }) => {
    if (!isRankPrompt(user)) {
      calls.triage++
      const lines = user.split('\n').filter((l) => /^\d+\. /.test(l))
      return {
        results: lines.map((l, i) => {
          const title = l.replace(/^\d+\. /, '').split(' — ')[0]
          return { index: i + 1, fit: opts.fits?.[title] ?? 'High' }
        }),
      }
    }
    const title = /^Title: (.*)$/m.exec(user)![1]
    calls.models.push(model)
    calls.efforts.push(effort)
    if (opts.failRank?.includes(title)) throw new Error('model exploded')
    if (model === HAIKU) {
      calls.screen.push(title)
      const sc = opts.screen?.[title]
      if (sc === 'german') return { ...rankOut(), language: { verdict: 'FAIL', quote: 'fließend Deutsch' } }
      if (typeof sc === 'number') return { ...rankOut(sc), experience: sc, career: sc }
      return rankOut()
    }
    calls.rank.push(title)
    return rankOut()
  }
  return { call, calls }
}

let root: string
const noFetch = (async () => {
  throw new Error('network disabled')
}) as unknown as typeof fetch

function deps(over: Partial<RunnerDeps> = {}): Partial<RunnerDeps> {
  return { root, call: fakeCall().call, fetch: noFetch, send: async () => {}, now: () => NOW, sources: {}, ...over }
}

const logRow = (over: Partial<LogRow> = {}): LogRow => ({
  date: '2026-12-01', title: 'Software Engineer', company: 'Acme', location: 'Berlin', url: 'u', source: 'freehire',
  fit: 'High', score: null, grade: null, pushedAt: null, ...over,
})

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-'))
  __resetRunnerForTests()
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
  __resetRunnerForTests()
})

describe('test safety', () => {
  it('refuses real defaults under vitest', () => {
    expect(() => currentState({})).toThrow('runner deps must be injected in tests: missing root, call, fetch, send, sources')
    expect(() => currentState(deps())).not.toThrow()
  })
})

describe('state', () => {
  it('reads EMPTY_STATE when missing and round-trips atomically', () => {
    expect(readState(root)).toEqual(EMPTY_STATE)
    const s: ScanState = { ...EMPTY_STATE, phase: 'scanned', batchId: 'b' }
    writeState(s, root)
    expect(readState(root)).toEqual(s)
    expect(fs.readdirSync(path.join(root, 'job-scan'))).toEqual(['state.json'])
  })

  it('writes compact JSON (no indentation)', () => {
    writeState({ ...EMPTY_STATE, phase: 'scanned' }, root)
    const text = fs.readFileSync(path.join(root, 'job-scan', 'state.json'), 'utf8')
    expect(text).not.toContain('\n')
    expect(JSON.parse(text).phase).toBe('scanned')
  })

  it('stripDescriptions drops job descriptions without mutating the state', () => {
    const job: ScanJob = { key: 'k', title: 't', company: 'c', locations: [], url: 'u', source: 'freehire', sourceId: '1', postedAt: '', fit: 'High', selected: true, preferred: false }
    const s: ScanState = { ...EMPTY_STATE, jobs: [{ ...job, description: DESC }, { ...job, key: 'k2' }] }
    const out = stripDescriptions(s)
    expect(out.jobs.map((j) => 'description' in j)).toEqual([false, false])
    expect(out.jobs[0]).toEqual(job)
    expect(s.jobs[0].description).toBe(DESC)
  })
})

describe('startScan', () => {
  it('scan dedupes against the log', async () => {
    writeLog([logRow({ title: 'Software Engineer (m/w/d)', company: 'Acme GmbH' })], root)
    await startScan({}, deps({
      sources: { freehire: ok('freehire', [raw(), raw({ title: 'AI Engineer', company: 'Beta' })]) },
    }))
    const s = readState(root)
    expect(s.jobs.map((j) => j.title)).toEqual(['AI Engineer'])
    const log = readLog(root)
    expect(log).toHaveLength(2)
    expect(log.filter((r) => r.title.startsWith('Software Engineer'))).toHaveLength(1)
  })

  it('saves triage progress in batches while classifying titles', async () => {
    const snapshots: Array<ScanState['progress']> = []
    const base = fakeCall().call
    const call: CallModel = async (args) => {
      if (!isRankPrompt(args.user)) snapshots.push(readState(root).progress)
      return base(args)
    }
    const many = Array.from({ length: 230 }, (_, i) => raw({ title: `Software Engineer ${i}`, company: `Co${i}` }))
    await startScan({}, deps({ call, sources: { freehire: ok('freehire', many) } }))
    expect(snapshots).toEqual([
      { done: 0, total: 3, label: 'Triaging titles…' },
      { done: 1, total: 3, label: 'Triaging titles…' },
      { done: 2, total: 3, label: 'Triaging titles…' },
    ])
    expect(readState(root).jobs).toHaveLength(230)
  })

  it('keeps other sources when one fails', async () => {
    await startScan({}, deps({
      sources: {
        linkedin: async () => ({ jobs: [], status: { source: 'linkedin', status: 'blocked', count: 0 } }),
        freehire: ok('freehire', [raw({ company: 'A' }), raw({ company: 'B' })]),
      },
    }))
    const s = readState(root)
    expect(s.phase).toBe('scanned')
    expect(s.jobs).toHaveLength(2)
    expect(s.sources.map((x) => [x.source, x.status])).toEqual([['linkedin', 'blocked'], ['freehire', 'ok']])
    expect(s.batchId).toBe(NOW.toISOString())
    expect(s.scannedAt).toBe(NOW.toISOString())
    expect(s.pushedAt).toBeNull()
    expect(s.progress).toBeNull()
  })

  it('records a throwing source as error and keeps going', async () => {
    await startScan({}, deps({
      sources: {
        linkedin: async () => { throw new Error('boom') },
        freehire: ok('freehire', [raw()]),
      },
    }))
    const s = readState(root)
    expect(s.sources[0]).toMatchObject({ source: 'linkedin', status: 'error', error: 'boom' })
    expect(s.jobs).toHaveLength(1)
  })

  it('drops German-titled, off-direction and non-German-location jobs', async () => {
    await startScan({}, deps({
      sources: {
        freehire: ok('freehire', [
          raw({ title: 'Softwareentwickler', company: 'A' }),
          raw({ title: 'Sales Manager', company: 'B' }),
          raw({ title: 'Software Engineer', company: 'C', location: 'Vienna, Austria' }),
          raw({ title: 'Software Engineer', company: 'D' }),
          raw({ title: 'Software Engineer', company: 'E', location: 'Zürich' }),
          raw({ title: 'Software Engineer', company: 'F', location: 'Remote' }),
          raw({ title: 'Software Engineer', company: 'G', location: 'Luxembourg' }),
        ]),
      },
    }))
    expect(readState(root).jobs.map((j) => j.company)).toEqual(['D', 'G'])
    expect(readLog(root).map((r) => r.company)).toEqual(['D', 'G'])
  })

  it('scan writes every new job to the log including Low fit, and orders by fit', async () => {
    const { call } = fakeCall({ fits: { 'Low Software Dev': 'Low', 'Mid AI Engineer': 'Medium', 'Odd Platform Engineer': 'Bogus' } })
    await startScan({}, deps({
      call,
      sources: {
        freehire: ok('freehire', [
          raw({ title: 'Low Software Dev', company: 'L', location: 'Munich, Germany' }),
          raw({ title: 'Odd Platform Engineer', company: 'Q' }),
          raw({ title: 'Mid AI Engineer', company: 'M' }),
          raw({ title: 'Top Software Engineer', company: 'H' }),
        ]),
      },
    }))
    const s = readState(root)
    expect(s.jobs.map((j) => [j.title, j.fit, j.selected])).toEqual([
      ['Top Software Engineer', 'High', true],
      ['Mid AI Engineer', 'Medium', true],
      ['Odd Platform Engineer', '?', false],
      ['Low Software Dev', 'Low', false],
    ])
    const log = readLog(root)
    expect(log).toHaveLength(4)
    expect(log.find((r) => r.title === 'Low Software Dev')).toEqual({
      date: '2026-12-07', title: 'Low Software Dev', company: 'L', location: 'Munich, Germany',
      url: 'https://example.com/job', source: 'freehire', fit: 'Low', score: null, grade: null, pushedAt: null,
    })
  })

  it('throws BusyError synchronously while a scan is in flight', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const first = startScan({}, deps({
      sources: { freehire: async () => { await gate; return ok('freehire', [raw()])() } },
    }))
    expect(readState(root).phase).toBe('scanning')
    expect(() => startScan({}, deps())).toThrow(BusyError)
    expect(() => startRank('all', deps())).toThrow(BusyError)
    expect(() => push(deps())).toThrow(BusyError)
    release()
    await first
    expect(readState(root).phase).toBe('scanned')
  })

  it('never rejects; a failure records the error and restores idle', async () => {
    const badCall = (async () => { throw new Error('unused') }) as CallModel
    // Make the log unreadable as a file path → the scan pipeline throws.
    fs.mkdirSync(path.join(root, 'job-scan', 'job-scan-log.md'), { recursive: true })
    await expect(startScan({}, deps({ call: badCall, sources: { freehire: ok('freehire', [raw()]) } }))).resolves.toBeUndefined()
    const s = readState(root)
    expect(s.phase).toBe('idle')
    expect(s.error).toBeTruthy()
    await expect(startScan({}, deps())).resolves.toBeUndefined()
  })
})

async function scanned(titles: string[], over: Partial<RunnerDeps> = {}) {
  await startScan({}, deps({
    ...over,
    sources: { freehire: ok('freehire', titles.map((t, i) => raw({ title: t, company: `C${i}` }))) },
  }))
}

describe('startRank', () => {
  it('one failing rank does not stop the batch', async () => {
    await scanned(['Software Engineer', 'AI Engineer', 'Platform Engineer'])
    const { call } = fakeCall({ failRank: ['AI Engineer'] })
    await startRank('all', deps({ call }))
    const s = readState(root)
    expect(s.phase).toBe('ranked')
    expect(s.progress).toBeNull()
    const ai = s.jobs.find((j) => j.title === 'AI Engineer')!
    expect(ai.rankError).toBe('model exploded')
    expect(ai.rank).toBeUndefined()
    expect(s.jobs.filter((j) => j.rank)).toHaveLength(2)
    // failed job sorts after the ranked ones
    expect(s.jobs[2].title).toBe('AI Engineer')
    const log = readLog(root)
    expect(log.find((r) => r.title === 'Software Engineer')).toMatchObject({ score: 80, grade: 'Strong Fit', date: '2026-12-07', fit: 'High' })
    expect(log.find((r) => r.title === 'AI Engineer')).toMatchObject({ score: null, grade: null })
  })

  it('rank skips already-ranked jobs', async () => {
    await scanned(['Software Engineer', 'AI Engineer', 'Platform Engineer'])
    await startRank('all', deps({ call: fakeCall({ failRank: ['AI Engineer'] }).call }))
    const second = fakeCall()
    await startRank('all', deps({ call: second.call }))
    expect(second.calls.rank).toEqual(['AI Engineer'])
    expect(readState(root).jobs.every((j) => j.rank && !j.rankError)).toBe(true)
  })

  it('ranks only the given keys and marks them selected', async () => {
    await scanned(['Software Engineer', 'AI Engineer'])
    const key = readState(root).jobs.find((j) => j.title === 'AI Engineer')!.key
    const c = fakeCall()
    await startRank([key], deps({ call: c.call }))
    expect(c.calls.rank).toEqual(['AI Engineer'])
    const s = readState(root)
    expect(s.jobs.filter((j) => j.selected).map((j) => j.key)).toEqual([key])
  })

  it('records JD fetch failure', async () => {
    await startScan({}, deps({ sources: { freehire: ok('freehire', [raw({ description: undefined })]) } }))
    const c = fakeCall()
    await startRank('all', deps({ call: c.call }))
    const s = readState(root)
    expect(c.calls.rank).toEqual([])
    expect(s.jobs[0].rankError).toBe('Could not fetch the JD')
    // nothing got a score → back to 'scanned', so no empty digest can be pushed
    expect(s.phase).toBe('scanned')
  })

  it('excludes a reposted LinkedIn job without calling the model', async () => {
    const li = raw({ source: 'linkedin', sourceId: '123', title: 'Frontend Engineer', description: undefined })
    const fr = raw({ title: 'AI Engineer' })
    await startScan({}, deps({ sources: { linkedin: ok('linkedin', [li]), freehire: ok('freehire', [fr]) } }))
    const html =
      '<span class="posted-time-ago__text topcard__flavor--metadata"> Reposted 3 days ago </span>' +
      `<div class="show-more-less-html__markup">${'x '.repeat(200)}</div>`
    const fetchLi = (async () => new Response(html)) as unknown as typeof fetch
    const c = fakeCall()
    await startRank('all', deps({ call: c.call, fetch: fetchLi }))
    expect(c.calls.rank).toEqual(['AI Engineer'])
    const s = readState(root)
    const fe = s.jobs.find((j) => j.title === 'Frontend Engineer')!
    expect(fe.rank).toMatchObject({ excluded: true, reposted: true, excludedReason: 'Reposted on LinkedIn' })
    expect(fe.rankError).toBeUndefined()
    expect(s.phase).toBe('ranked')
    const row = readLog(root).find((r) => r.title === 'Frontend Engineer')!
    expect(row).toMatchObject({ score: null, grade: 'Reposted' })
  })

  it('excludes an offline GermanTechJobs job without calling the model', async () => {
    const gone = raw({ source: 'germantechjobs', title: 'Frontend Engineer', url: 'https://germantechjobs.de/jobs/Gone', description: undefined })
    await startScan({}, deps({ sources: { germantechjobs: ok('germantechjobs', [gone]), freehire: ok('freehire', [raw({ title: 'AI Engineer' })]) } }))
    const listing = '<script>window.__detailedJob = "JOB_PLACEHOLDER"</script>'
    const c = fakeCall()
    await startRank('all', deps({ call: c.call, fetch: (async () => new Response(listing)) as unknown as typeof fetch }))
    expect(c.calls.rank).toEqual(['AI Engineer'])
    const fe = readState(root).jobs.find((j) => j.title === 'Frontend Engineer')!
    expect(fe.rank).toMatchObject({ excluded: true, offline: true, excludedReason: 'Job is no longer online' })
    expect(fe.rankError).toBeUndefined()
    expect(readLog(root).find((r) => r.title === 'Frontend Engineer')).toMatchObject({ score: null, grade: 'Offline' })
  })

  it('never pushes a reposted job', async () => {
    const li = raw({ source: 'linkedin', sourceId: '123', title: 'Frontend Engineer', description: undefined })
    await startScan({}, deps({ sources: { linkedin: ok('linkedin', [li]), freehire: ok('freehire', [raw({ title: 'AI Engineer' })]) } }))
    const html =
      '<span class="posted-time-ago__text"> Reposted 1 week ago </span>' +
      `<div class="show-more-less-html__markup">${'x '.repeat(200)}</div>`
    await startRank('all', deps({ fetch: (async () => new Response(html)) as unknown as typeof fetch }))
    let sent: { text: string } | null = null
    const r = await push(deps({ send: async (m) => { sent = m } }))
    expect(r.sent).toBe(1)
    expect(sent!.text).toContain('AI Engineer')
    expect(readLog(root).find((x) => x.title === 'Frontend Engineer')!.pushedAt).toBeNull()
  })

  it('two-stage rank: Haiku screens every job, Opus (effort low) re-ranks only promising ones', async () => {
    await scanned(['Software Engineer', 'AI Engineer', 'Platform Engineer'])
    const c = fakeCall({ screen: { 'AI Engineer': 30, 'Platform Engineer': 'german' } })
    await startRank('all', deps({ call: c.call }))
    expect(c.calls.screen.sort()).toEqual(['AI Engineer', 'Platform Engineer', 'Software Engineer'])
    expect(c.calls.rank).toEqual(['Software Engineer'])
    expect(c.calls.models.filter((m) => m !== HAIKU)).toEqual(['claude-opus-5-5'])
    expect(c.calls.efforts[c.calls.models.indexOf('claude-opus-5-5')]).toBe('low')
    const s = readState(root)
    const byTitle = (t: string) => s.jobs.find((j) => j.title === t)!.rank!
    expect(byTitle('Software Engineer').screened).toBeFalsy()
    expect(byTitle('AI Engineer')).toMatchObject({ screened: true, total: 30, excluded: false })
    expect(byTitle('Platform Engineer')).toMatchObject({ screened: true, excluded: true })
    const u = usageSummary(readUsage(root), NOW)
    expect(u.rank.jobs).toBe(0) // fake calls report no usage
  })

  it('a job whose page is gone (404) is excluded as offline without a model call', async () => {
    await startScan({}, deps({ sources: { directory: ok('directory', [raw({ source: 'directory', title: 'AI Engineer', description: undefined })]) } }))
    const c = fakeCall()
    await startRank('all', deps({ call: c.call, fetch: (async () => new Response('', { status: 404 })) as unknown as typeof fetch }))
    expect(c.calls.screen).toEqual([])
    expect(readState(root).jobs[0].rank).toMatchObject({ excluded: true, offline: true })
  })

  it('a rate-limited LinkedIn JD is fetched through Apify when a token is set', async () => {
    const li = raw({ source: 'linkedin', sourceId: '777', title: 'AI Engineer', description: undefined })
    const f = (async (u: string) =>
      u.startsWith('https://api.apify.com')
        ? new Response(JSON.stringify([{ id: '777', description: 'We build AI products. '.repeat(20) }]), { status: 201 })
        : new Response('', { status: 429 })) as unknown as typeof fetch
    await startScan({}, deps({ fetch: f, sources: { linkedin: ok('linkedin', [li]) } }))
    const c = fakeCall()
    await startRank('all', deps({ call: c.call, fetch: f, apifyToken: 'tok' }))
    expect(c.calls.screen).toEqual(['AI Engineer'])
    expect(readState(root).jobs[0].rankError).toBeUndefined()

    // without a token it stays a fetch failure
    writeState({ ...readState(root), jobs: readState(root).jobs.map((j) => ({ ...j, rank: undefined })) }, root)
    await startRank('all', deps({ call: fakeCall().call, fetch: f }))
    expect(readState(root).jobs[0].rankError).toBe('Could not fetch the JD')
  })

  it('resumes from an interrupted state', async () => {
    await scanned(['Software Engineer'])
    writeState({ ...readState(root), phase: 'ranking' }, root)
    expect(currentState(deps()).phase).toBe('interrupted')
    await startRank('all', deps())
    expect(readState(root).phase).toBe('ranked')
  })
})

describe('currentState', () => {
  it('marks a stale running phase interrupted without writing it', () => {
    writeState({ ...EMPTY_STATE, phase: 'ranking' }, root)
    expect(currentState(deps()).phase).toBe('interrupted')
    expect(readState(root).phase).toBe('ranking')
  })

  it('reports the running phase while a run is in flight', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const run = startScan({}, deps({ sources: { freehire: async () => { await gate; return ok('freehire', [])() } } }))
    expect(currentState(deps()).phase).toBe('scanning')
    release()
    await run
  })
})

describe('push', () => {
  async function ranked() {
    await scanned(['Software Engineer', 'AI Engineer'])
    await startRank('all', deps())
  }

  it('sends once, sets pushedAt in state and log; a second push fails', async () => {
    await ranked()
    const sent: string[] = []
    const send = async (m: { subject: string }) => { sent.push(m.subject) }
    await expect(push(deps({ send }))).resolves.toEqual({ sent: 2 })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('岗位推送 2026-12-07')
    const s = readState(root)
    expect(s.phase).toBe('pushed')
    expect(s.pushedAt).toBe(NOW.toISOString())
    expect(readLog(root).every((r) => r.pushedAt === '2026-12-07')).toBe(true)

    expect(s.jobs.every((j) => j.pushedAt === NOW.toISOString())).toBe(true)

    await expect(push(deps({ send }))).rejects.toThrow('No ranked results to push')
    expect(sent).toHaveLength(1)
  })

  it('on send failure keeps phase ranked, pushedAt null, log untouched, and rethrows', async () => {
    await ranked()
    const before = fs.readFileSync(path.join(root, 'job-scan', 'job-scan-log.md'), 'utf8')
    const send = async () => { throw new Error('smtp down') }
    await expect(push(deps({ send }))).rejects.toThrow('smtp down')
    const s = readState(root)
    expect(s.phase).toBe('ranked')
    expect(s.pushedAt).toBeNull()
    expect(s.error).toBe('smtp down')
    expect(fs.readFileSync(path.join(root, 'job-scan', 'job-scan-log.md'), 'utf8')).toBe(before)
    await expect(startScan({}, deps())).resolves.toBeUndefined()
  })
})

describe('guards against double pushes', () => {
  type Mail = { subject: string; html: string; text: string }
  async function rankedBatch(titles = ['Software Engineer', 'AI Engineer']) {
    await scanned(titles)
    await startRank('all', deps())
  }
  function spySend() {
    const mails: Mail[] = []
    return { mails, send: async (m: Mail) => { mails.push(m) } }
  }

  it('push skips jobs already marked pushed in state', async () => {
    await rankedBatch()
    const s0 = readState(root)
    writeState({ ...s0, jobs: s0.jobs.map((j) => (j.title === 'AI Engineer' ? { ...j, pushedAt: NOW.toISOString() } : j)) }, root)
    const { mails, send } = spySend()
    await expect(push(deps({ send }))).resolves.toEqual({ sent: 1 })
    expect(mails[0].text).toContain('Software Engineer')
    expect(mails[0].text).not.toContain('AI Engineer')
    await expect(startScan({}, deps())).resolves.toBeUndefined() // flag released
  })

  it('push skips jobs whose log row is already pushed', async () => {
    await rankedBatch()
    writeLog(readLog(root).map((r) => (r.title === 'AI Engineer' ? { ...r, pushedAt: '2026-12-01' } : r)), root)
    const { mails, send } = spySend()
    await expect(push(deps({ send }))).resolves.toEqual({ sent: 1 })
    expect(mails[0].text).toContain('Software Engineer')
    expect(mails[0].text).not.toContain('AI Engineer')
    expect(readLog(root).find((r) => r.title === 'AI Engineer')!.pushedAt).toBe('2026-12-01')
  })

  it('push refuses with 没有可推送的岗位 when nothing is pushable', async () => {
    await rankedBatch()
    writeLog(readLog(root).map((r) => ({ ...r, pushedAt: '2026-12-01' })), root)
    const { mails, send } = spySend()
    await expect(push(deps({ send }))).rejects.toThrow(RefusedError)
    expect(mails).toHaveLength(0)
    expect(readState(root).phase).toBe('ranked')
  })

  it('rank of only excluded jobs still counts as ranked, but push refuses an all-excluded batch', async () => {
    await scanned(['Software Engineer'])
    const call: CallModel = async () => ({ ...rankOut(), language: { verdict: 'FAIL', quote: 'fließend Deutsch' } })
    await startRank('all', deps({ call }))
    expect(readState(root).phase).toBe('ranked')
    const { mails, send } = spySend()
    await expect(push(deps({ send }))).rejects.toThrow('Nothing new to push')
    expect(mails).toHaveLength(0)
  })

  it('an interrupted scan does not resurrect the previous (pushed) batch', async () => {
    await rankedBatch()
    await push(deps())
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const run = startScan({}, deps({ sources: { freehire: async () => { await gate; return ok('freehire', [])() } } }))
    const during = readState(root)
    expect(during).toMatchObject({ phase: 'scanning', jobs: [], batchId: null, pushedAt: null })
    // simulate the server dying mid-scan: the flag is gone, the file still says scanning
    __resetRunnerForTests()
    const seen = currentState(deps())
    expect(seen).toMatchObject({ phase: 'interrupted', interruptedFrom: 'scanning', jobs: [] })
    expect(readState(root)).not.toHaveProperty('interruptedFrom')

    const c = fakeCall()
    await startRank('all', deps({ call: c.call }))
    expect(c.calls.rank).toEqual([])
    expect(readState(root)).toMatchObject({ phase: 'scanning', error: 'The last scan was interrupted. Please scan again.' })
    const { mails, send } = spySend()
    await expect(push(deps({ send }))).rejects.toThrow()
    expect(mails).toHaveLength(0)
    release()
    await run.catch(() => {})
  })

  it('a failed scan restores the prior batch from memory', async () => {
    await rankedBatch()
    const prior = readState(root)
    fs.rmSync(path.join(root, 'job-scan', 'job-scan-log.md'))
    fs.mkdirSync(path.join(root, 'job-scan', 'job-scan-log.md'))
    await startScan({}, deps({ sources: { freehire: ok('freehire', [raw({ company: 'New' })]) } }))
    const s = readState(root)
    expect(s.jobs).toEqual(prior.jobs)
    expect(s.batchId).toBe(prior.batchId)
    expect(s.phase).toBe('ranked')
    expect(s.error).toBeTruthy()
  })

  it('rank refuses a leftover pushing phase', async () => {
    await rankedBatch()
    writeState({ ...readState(root), phase: 'pushing' }, root)
    expect(currentState(deps())).toMatchObject({ phase: 'interrupted', interruptedFrom: 'pushing' })
    const c = fakeCall()
    await startRank('all', deps({ call: c.call }))
    expect(c.calls.rank).toEqual([])
    expect(readState(root)).toMatchObject({ phase: 'pushing', error: 'The last push may or may not have gone out. Check your inbox.' })
  })

  it('rank resumes a leftover ranking phase (interruptedFrom ranking)', async () => {
    await scanned(['Software Engineer'])
    writeState({ ...readState(root), phase: 'ranking' }, root)
    expect(currentState(deps()).interruptedFrom).toBe('ranking')
    await startRank('all', deps())
    expect(readState(root).phase).toBe('ranked')
  })

  it('markPushed records a leftover push without sending', async () => {
    await rankedBatch()
    writeState({ ...readState(root), phase: 'pushing' }, root)
    expect(markPushed(deps())).toEqual({ marked: 2 })
    const s = readState(root)
    expect(s.phase).toBe('pushed')
    expect(s.pushedAt).toBe(NOW.toISOString())
    expect(readLog(root).every((r) => r.pushedAt === '2026-12-07')).toBe(true)
    expect(() => markPushed(deps())).toThrow()
    await expect(startScan({}, deps())).resolves.toBeUndefined() // flag released
  })

  it('markPushed refuses unless the push outcome is unknown, and when busy', async () => {
    await rankedBatch()
    expect(() => markPushed(deps())).toThrow('No push awaiting confirmation')
    const s0 = readState(root)
    writeState({ ...s0, phase: 'pushing', jobs: s0.jobs.map((j) => ({ ...j, pushedAt: NOW.toISOString() })) }, root)
    expect(() => markPushed(deps())).toThrow('Nothing new to push')
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const run = startScan({}, deps({ sources: { freehire: async () => { await gate; return ok('freehire', [])() } } }))
    expect(() => markPushed(deps())).toThrow(BusyError)
    release()
    await run
  })

  it('a bookkeeping failure after a successful send resolves with a warning', async () => {
    await rankedBatch()
    const mails: Mail[] = []
    const send = async (m: Mail) => {
      mails.push(m)
      // make the next state write fail (its temp path is now a directory)
      fs.mkdirSync(path.join(root, 'job-scan', 'state.json.tmp'))
    }
    const r = await push(deps({ send }))
    expect(r.sent).toBe(2)
    expect(r.warning).toMatch(/^Email sent, but recording it failed: /)
    expect(mails).toHaveLength(1)
    // the log was written first, so a retry cannot re-send these jobs
    expect(readLog(root).every((r) => r.pushedAt === '2026-12-07')).toBe(true)
    await expect(startScan({}, deps())).resolves.toBeUndefined() // flag released
  })
})

describe('scan window', () => {
  it('days overrides the config for that run and is remembered as scanDays', async () => {
    const seen: number[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const run = startScan({ days: 1 }, deps({
      sources: {
        freehire: async (cfg) => {
          seen.push(cfg.days)
          await gate
          return ok('freehire', [raw()])()
        },
      },
    }))
    expect(readState(root).scanDays).toBe(1) // already while scanning
    release()
    await run
    expect(seen).toEqual([1])
    expect(readState(root).scanDays).toBe(1)
  })

  it('defaults to the configured days (14)', async () => {
    const seen: number[] = []
    await startScan({}, deps({ sources: { freehire: async (cfg) => { seen.push(cfg.days); return ok('freehire', [])() } } }))
    expect(seen).toEqual([14])
    expect(readState(root).scanDays).toBe(14)
  })

  it('since drops jobs posted before it, keeps undated ones, and is remembered', async () => {
    const since = new Date(2026, 11, 7, 10, 0, 0).toISOString()
    const seenSince: (string | undefined)[] = []
    await startScan({ days: 1, since }, deps({
      sources: {
        freehire: async (cfg) => {
          seenSince.push(cfg.since)
          return ok('freehire', [
            raw({ title: 'Old Software Engineer', company: 'A', postedAt: new Date(2026, 11, 7, 9, 0, 0).toISOString() }),
            raw({ title: 'New Software Engineer', company: 'B', postedAt: new Date(2026, 11, 7, 11, 0, 0).toISOString() }),
            raw({ title: 'Undated Software Engineer', company: 'C', postedAt: '' }),
          ])()
        },
      },
    }))
    expect(seenSince).toEqual([since])
    const s = readState(root)
    expect(s.jobs.map((j) => j.title).sort()).toEqual(['New Software Engineer', 'Undated Software Engineer'])
    expect(s.scanSince).toBe(since)
    expect(s.scanDays).toBe(1)
  })

  it('a preset scan clears a remembered since', async () => {
    writeState({ ...EMPTY_STATE, scanSince: '2026-12-07T09:00:00.000Z' }, root)
    await startScan({ days: 3 }, deps({ sources: { freehire: ok('freehire', []) } }))
    expect(readState(root).scanSince).toBeNull()
  })

  it('GermanTechJobs jobs are kept or dropped by their real first-posted date', async () => {
    const gtj = (title: string, url: string) =>
      raw({ source: 'germantechjobs', title, company: title, url, postedAt: NOW.toISOString(), description: undefined })
    const page = (created: string) =>
      `<script>window.__detailedJob = ${JSON.stringify({ createdAt: created, description: 'x '.repeat(150) })}</script>`
    const pages: Record<string, string> = {
      'https://germantechjobs.de/jobs/old': page('2026-10-01T09:00:00.000Z'),
      'https://germantechjobs.de/jobs/new': page(new Date(2026, 11, 6, 9, 0, 0).toISOString()),
    }
    const f = (async (u: string) => new Response(pages[u] ?? '', { status: pages[u] ? 200 : 404 })) as unknown as typeof fetch
    await startScan({ days: 3 }, deps({
      fetch: f,
      sources: { germantechjobs: ok('germantechjobs', [gtj('Old Software Engineer', 'https://germantechjobs.de/jobs/old'), gtj('New Software Engineer', 'https://germantechjobs.de/jobs/new')]) },
    }))
    const s = readState(root)
    expect(s.jobs.map((j) => j.title)).toEqual(['New Software Engineer'])
    expect(s.jobs[0].postedAt).toBe(new Date(2026, 11, 6, 9, 0, 0).toISOString())
    // the dropped old job is not logged either, so a later wider scan can still find it
    expect(readLog(root).map((r) => r.title)).toEqual(['New Software Engineer'])
  })

  it('drops jobs whose description is written in German before triage', async () => {
    const de = 'Wir suchen dich als Software Engineer. Du entwickelst mit uns moderne Anwendungen für unsere Kunden und bist verantwortlich für die Weiterentwicklung unserer Plattform. Das bringst du mit: Erfahrung mit TypeScript, sehr gute Deutschkenntnisse und eine strukturierte Arbeitsweise. Wir bieten dir flexible Arbeitszeiten.'
    await startScan({}, deps({ sources: { freehire: ok('freehire', [
      raw({ title: 'German Software Engineer', company: 'A', description: de }),
      raw({ title: 'English Software Engineer', company: 'B' }),
    ]) } }))
    expect(readState(root).jobs.map((j) => j.title)).toEqual(['English Software Engineer'])
  })

  it('drops LinkedIn reposts at scan time', async () => {
    const page = (p: string) => `<span class="posted-time-ago__text"> ${p} </span><div class="show-more-less-html__markup">${'x '.repeat(150)}</div>`
    const f = (async (u: string) => new Response(page(u.endsWith('/111') ? 'Reposted 2 days ago' : '1 day ago'))) as unknown as typeof fetch
    await startScan({}, deps({ fetch: f, sources: { linkedin: ok('linkedin', [
      raw({ source: 'linkedin', sourceId: '111', title: 'Old Software Engineer', company: 'A', description: undefined }),
      raw({ source: 'linkedin', sourceId: '222', title: 'Fresh Software Engineer', company: 'B', description: undefined }),
    ]) } }))
    const s = readState(root)
    expect(s.jobs.map((j) => j.title)).toEqual(['Fresh Software Engineer'])
    expect(s.jobs[0].description).toContain('x x')
  })

  it('drops StepStone jobs whose JD (read at scan time) is in German', async () => {
    const de = 'Wir suchen dich als Software Engineer. Du entwickelst mit uns moderne Anwendungen für unsere Kunden und bist verantwortlich für die Weiterentwicklung unserer Plattform. Das bringst du mit: Erfahrung mit TypeScript, sehr gute Deutschkenntnisse und eine strukturierte Arbeitsweise. Wir bieten dir flexible Arbeitszeiten.'
    const en = 'We are looking for a Software Engineer to join our team. You will build modern applications for our customers and work closely with the product team. What you bring: experience with TypeScript and React, a structured way of working, and the will to learn. We offer flexible working hours.'
    const page = (d: string) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: d })}</script>`
    const f = (async (u: string) => new Response(page(u.endsWith('/de') ? de : en))) as unknown as typeof fetch
    await startScan({}, deps({ fetch: f, sources: { stepstone: ok('stepstone', [
      raw({ source: 'stepstone', sourceId: '1', title: 'German Software Engineer', company: 'A', url: 'https://ss/de', description: undefined }),
      raw({ source: 'stepstone', sourceId: '2', title: 'English Software Engineer', company: 'B', url: 'https://ss/en', description: undefined }),
    ]) } }))
    const s = readState(root)
    expect(s.jobs.map((j) => j.title)).toEqual(['English Software Engineer'])
    expect(s.jobs[0].description).toContain('We are looking for')
  })

  it('records real Claude token usage for triage and rank', async () => {
    const base = fakeCall().call
    const call: CallModel = async (args) => {
      args.onUsage?.({ input: 100, output: 50, cacheRead: isRankPrompt(args.user) ? 3000 : 0, cacheWrite: 0 })
      return base(args)
    }
    await startScan({}, deps({ call, sources: { freehire: ok('freehire', [raw({ title: 'AI Engineer' })]) } }))
    await startRank('all', deps({ call }))
    const s = usageSummary(readUsage(root), NOW)
    expect(s.triage.calls).toBe(1)
    expect(s.rank.calls).toBe(1)
    expect(s.total).toBeGreaterThan(0)
  })

  it('EMPTY_STATE remembers 14 days', () => {
    expect(EMPTY_STATE.scanDays).toBe(14)
    expect(EMPTY_STATE.scanSince).toBeNull()
  })
})

describe('retry after push', () => {
  const LATER = new Date(2026, 11, 7, 15, 0, 0)
  const spy = () => {
    const mails: { subject: string; text: string }[] = []
    return { mails, send: async (m: { subject: string; text: string }) => { mails.push(m) } }
  }
  /** Rank output per title: 'fail' throws, 'german' is a language FAIL, anything else passes. */
  function callFor(plan: Record<string, 'fail' | 'german'>): CallModel {
    const base = fakeCall().call
    return async (args) => {
      if (!isRankPrompt(args.user)) return base(args)
      const title = /^Title: (.*)$/m.exec(args.user)![1]
      if (plan[title] === 'fail') throw new Error('Could not fetch the JD')
      if (plan[title] === 'german') return { ...rankOut(), language: { verdict: 'FAIL', quote: 'fließend Deutsch' } }
      return rankOut()
    }
  }
  async function pushedWithFailure(plan: Record<string, 'fail' | 'german'> = { 'Platform Engineer': 'fail' }) {
    await scanned(['Software Engineer', 'AI Engineer', 'Platform Engineer'])
    await startRank('all', deps({ call: callFor(plan) }))
    const first = spy()
    await push(deps({ send: first.send }))
    return first
  }
  const keyOf = (title: string) => readState(root).jobs.find((j) => j.title === title)!.key

  it('ranks failed jobs after a push and pushes only the new results', async () => {
    const first = await pushedWithFailure()
    expect(first.mails[0].text).toContain('Software Engineer')
    expect(readState(root).phase).toBe('pushed')

    await startRank([keyOf('Platform Engineer')], deps({ call: callFor({}), now: () => LATER }))
    let s = readState(root)
    expect(s.phase).toBe('ranked')
    expect(s.jobs.find((j) => j.title === 'Platform Engineer')!.rank).toBeDefined()
    expect(s.jobs.find((j) => j.title === 'Platform Engineer')!.rankError).toBeUndefined()

    const second = spy()
    await expect(push(deps({ send: second.send, now: () => LATER }))).resolves.toEqual({ sent: 1 })
    expect(second.mails[0].text).toContain('Platform Engineer')
    expect(second.mails[0].text).not.toContain('Software Engineer')
    expect(second.mails[0].text).not.toContain('AI Engineer')
    s = readState(root)
    expect(s.phase).toBe('pushed')
    expect(s.pushedAt).toBe(LATER.toISOString())
    expect(readLog(root).find((r) => r.title === 'Platform Engineer')!.pushedAt).toBe('2026-12-07')
    await expect(push(deps({ send: second.send }))).rejects.toThrow('No ranked results to push')
    expect(second.mails).toHaveLength(1)
  })

  it('returns to pushed when a retry yields nothing new to push', async () => {
    await pushedWithFailure()
    await startRank([keyOf('Platform Engineer')], deps({ call: callFor({ 'Platform Engineer': 'german' }) }))
    expect(readState(root).phase).toBe('pushed')
    const { mails, send } = spy()
    await expect(push(deps({ send }))).rejects.toThrow('No ranked results to push')
    expect(mails).toHaveLength(0)
  })

  it('lists only newly excluded jobs in the next mail', async () => {
    const first = await pushedWithFailure({ 'AI Engineer': 'german', 'Platform Engineer': 'fail' })
    expect(first.mails[0].text).toContain('AI Engineer')
    await startRank([keyOf('Platform Engineer')], deps({ call: callFor({}), now: () => LATER }))
    const second = spy()
    await push(deps({ send: second.send, now: () => LATER }))
    expect(second.mails[0].text).toContain('Platform Engineer')
    expect(second.mails[0].text).not.toContain('AI Engineer')
  })

  it('a legacy pushed batch (log-only marks, no per-job pushedAt) never resends', async () => {
    await pushedWithFailure({ 'AI Engineer': 'german', 'Platform Engineer': 'fail' })
    const s0 = readState(root)
    const legacy = s0.jobs.map((j) => {
      const c = { ...j }
      delete c.pushedAt
      delete c.rankedAt
      return c
    })
    writeState({ ...s0, jobs: legacy }, root)
    await startRank([keyOf('Platform Engineer')], deps({ call: callFor({}), now: () => LATER }))
    const second = spy()
    await expect(push(deps({ send: second.send, now: () => LATER }))).resolves.toEqual({ sent: 1 })
    expect(second.mails[0].text).not.toContain('Software Engineer')
    expect(second.mails[0].text).not.toContain('AI Engineer')
  })

  it('markPushed after a retry records only the unpushed results', async () => {
    await pushedWithFailure()
    await startRank([keyOf('Platform Engineer')], deps({ call: callFor({}), now: () => LATER }))
    writeState({ ...readState(root), phase: 'pushing' }, root)
    expect(markPushed(deps({ now: () => LATER }))).toEqual({ marked: 1 })
    const s = readState(root)
    expect(s.phase).toBe('pushed')
    expect(s.jobs.find((j) => j.title === 'Platform Engineer')!.pushedAt).toBe(LATER.toISOString())
  })
})

describe('pushView', () => {
  it('counts pushable results and marks log-pushed jobs for display', async () => {
    await scanned(['Software Engineer', 'AI Engineer', 'Platform Engineer'])
    await startRank('all', deps({ call: fakeCall({ failRank: ['Platform Engineer'] }).call }))
    writeLog(readLog(root).map((r) => (r.title === 'AI Engineer' ? { ...r, pushedAt: '2026-12-01' } : r)), root)
    const v = pushView(readState(root), readLog(root))
    expect(v.pushableCount).toBe(1)
    expect(v.jobs.find((j) => j.title === 'AI Engineer')!.pushedAt).toBe('2026-12-01')
    expect(v.jobs.find((j) => j.title === 'Software Engineer')!.pushedAt).toBeUndefined()
  })
})

describe('canRankPhase', () => {
  it('allows ranking from scanned, ranked, pushed and interrupted only', () => {
    for (const p of ['scanned', 'ranked', 'pushed', 'interrupted'] as const) expect(canRankPhase(p), p).toBe(true)
    for (const p of ['idle', 'scanning', 'ranking', 'pushing'] as const) expect(canRankPhase(p), p).toBe(false)
  })
})

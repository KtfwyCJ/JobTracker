import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CallModel } from '../../resume/llm'
import { readLog, writeLog, type LogRow } from '../log'
import { BusyError, currentState, push, startRank, startScan, __resetRunnerForTests, type RunnerDeps } from '../runner'
import { EMPTY_STATE, readState, writeState } from '../state'
import type { SourceResult } from '../sources'
import type { RawScanJob, ScanSource, ScanState } from '../types'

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
function fakeCall(opts: { fits?: Record<string, string>; failRank?: string[] } = {}) {
  const calls = { triage: 0, rank: [] as string[] }
  const call: CallModel = async ({ user, effort }) => {
    if (effort === 'low') {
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
    calls.rank.push(title)
    if (opts.failRank?.includes(title)) throw new Error('model exploded')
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

describe('state', () => {
  it('reads EMPTY_STATE when missing and round-trips atomically', () => {
    expect(readState(root)).toEqual(EMPTY_STATE)
    const s: ScanState = { ...EMPTY_STATE, phase: 'scanned', batchId: 'b' }
    writeState(s, root)
    expect(readState(root)).toEqual(s)
    expect(fs.readdirSync(path.join(root, 'job-scan'))).toEqual(['state.json'])
  })
})

describe('startScan', () => {
  it('scan dedupes against the log', async () => {
    writeLog([logRow({ title: 'Software Engineer (m/w/d)', company: 'Acme GmbH' })], root)
    await startScan(deps({
      sources: { freehire: ok('freehire', [raw(), raw({ title: 'AI Engineer', company: 'Beta' })]) },
    }))
    const s = readState(root)
    expect(s.jobs.map((j) => j.title)).toEqual(['AI Engineer'])
    const log = readLog(root)
    expect(log).toHaveLength(2)
    expect(log.filter((r) => r.title.startsWith('Software Engineer'))).toHaveLength(1)
  })

  it('keeps other sources when one fails', async () => {
    await startScan(deps({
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
    await startScan(deps({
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
    await startScan(deps({
      sources: {
        freehire: ok('freehire', [
          raw({ title: 'Softwareentwickler', company: 'A' }),
          raw({ title: 'Sales Manager', company: 'B' }),
          raw({ title: 'Software Engineer', company: 'C', location: 'Vienna, Austria' }),
          raw({ title: 'Software Engineer', company: 'D' }),
        ]),
      },
    }))
    expect(readState(root).jobs.map((j) => j.company)).toEqual(['D'])
    expect(readLog(root).map((r) => r.company)).toEqual(['D'])
  })

  it('scan writes every new job to the log including Low fit, and orders by fit', async () => {
    const { call } = fakeCall({ fits: { 'Low Software Dev': 'Low', 'Mid AI Engineer': 'Medium', 'Odd Platform Engineer': 'Bogus' } })
    await startScan(deps({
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
    const first = startScan(deps({
      sources: { freehire: async () => { await gate; return ok('freehire', [raw()])() } },
    }))
    expect(readState(root).phase).toBe('scanning')
    expect(() => startScan(deps())).toThrow(BusyError)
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
    await expect(startScan(deps({ call: badCall, sources: { freehire: ok('freehire', [raw()]) } }))).resolves.toBeUndefined()
    const s = readState(root)
    expect(s.phase).toBe('idle')
    expect(s.error).toBeTruthy()
    await expect(startScan(deps())).resolves.toBeUndefined()
  })
})

async function scanned(titles: string[], over: Partial<RunnerDeps> = {}) {
  await startScan(deps({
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
    await startScan(deps({ sources: { freehire: ok('freehire', [raw({ description: undefined })]) } }))
    const c = fakeCall()
    await startRank('all', deps({ call: c.call }))
    const s = readState(root)
    expect(c.calls.rank).toEqual([])
    expect(s.jobs[0].rankError).toBe('JD 获取失败')
    expect(s.phase).toBe('ranked')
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
    const run = startScan(deps({ sources: { freehire: async () => { await gate; return ok('freehire', [])() } } }))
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

    await expect(push(deps({ send }))).rejects.toThrow('没有可推送的排序结果')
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
    await expect(startScan(deps())).resolves.toBeUndefined()
  })
})

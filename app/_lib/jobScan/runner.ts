import { anthropicCall, type CallModel, HAIKU_MODEL, OPUS_MODEL } from '../resume/llm'
import { loadProfilePrompt, loadScanConfig, type ScanConfig } from './config'
import { fetchJdDetail } from './jd'
import { pLimit } from './limit'
import { formatLocations, loggedKeys, readLog, upsertRows, writeLog, type LogRow } from './log'
import { gmailSend, buildEmail, type SendMail } from './mail'
import { dedupeKey, isGermanTitle, matchesDirection, mergeDuplicates } from './normalize'
import { offlineRank, rankJob, repostRank, sortRanked } from './rank'
import { SOURCES, type Fetch, type SourceResult } from './sources'
import { errMessage } from './sources/shared'
import { verifyGermanTechJobs } from './sources/germantechjobs'
import { fetchLinkedInJdViaApify, linkedInId, verifyLinkedIn } from './sources/linkedin'
import { verifyArbeitnow } from './sources/arbeitnow'
import { verifyFreehire } from './sources/freehire'
import { verifyStepStone } from './sources/stepstone'
import { isGermanText } from './lang'
import { addUsage } from './usage'
import { EMPTY_STATE, readState, writeState } from './state'
import { isTargetLocation } from './targetLocation'
import { TRIAGE_BATCH_SIZE, triageTitles } from './triage'
import type { Fit, Phase, RankResult, RunningPhase, ScanJob, ScanSource, ScanState } from './types'

export interface RunnerDeps {
  root: string
  sources: Partial<typeof SOURCES>
  call: CallModel
  fetch: Fetch
  send: SendMail
  now: () => Date
  /** Apify token for fetching rate-limited LinkedIn JDs at rank time (optional). */
  apifyToken?: string
}

export class BusyError extends Error {
  constructor() {
    super('Another task is already running')
    this.name = 'BusyError'
  }
}

/** A request the current state does not allow (maps to HTTP 400). */
export class RefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RefusedError'
  }
}

const RUNNING_PHASES: Phase[] = ['scanning', 'ranking', 'pushing']
const isRunningPhase = (p: Phase): p is RunningPhase => RUNNING_PHASES.includes(p)
const SOURCE_LABELS: Record<ScanSource, string> = {
  linkedin: 'LinkedIn',
  freehire: 'Freehire',
  arbeitsagentur: 'Arbeitsagentur',
  arbeitnow: 'Arbeitnow',
  directory: 'Company sites',
  workable: 'Workable',
  germantechjobs: 'GermanTechJobs',
  stepstone: 'StepStone',
  indeed: 'Indeed',
}
const FIT_ORDER: Record<Fit, number> = { High: 0, Medium: 1, '?': 2, Low: 3 }
const RANK_CONCURRENCY = 3

const g = globalThis as unknown as { __jobScanRunning?: boolean }

export function isRunning(): boolean {
  return g.__jobScanRunning === true
}

/** Test-only: clear the in-flight flag. */
export function __resetRunnerForTests(): void {
  g.__jobScanRunning = false
}

function resolveDeps(d: Partial<RunnerDeps> = {}): RunnerDeps {
  if (process.env.VITEST) {
    const missing = (['root', 'call', 'fetch', 'send', 'sources'] as const).filter((k) => d[k] === undefined)
    if (missing.length) throw new Error(`runner deps must be injected in tests: missing ${missing.join(', ')}`)
  }
  return {
    root: d.root ?? process.cwd(),
    sources: d.sources ?? SOURCES,
    call: d.call ?? anthropicCall,
    fetch: d.fetch ?? globalThis.fetch,
    send: d.send ?? gmailSend,
    now: d.now ?? (() => new Date()),
    apifyToken: d.apifyToken ?? (process.env.VITEST ? undefined : process.env.APIFY_TOKEN),
  }
}

/** Local calendar date as YYYY-MM-DD. */
function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Synchronously claim the running flag, or throw BusyError. */
function claim(): void {
  if (isRunning()) throw new BusyError()
  g.__jobScanRunning = true
}

export function currentState(deps: Partial<RunnerDeps> = {}): ScanState {
  const s = readState(resolveDeps(deps).root)
  if (isRunningPhase(s.phase) && !isRunning()) return { ...s, phase: 'interrupted', interruptedFrom: s.phase }
  return s
}

export function startScan(opts: { days?: number; since?: string } = {}, deps: Partial<RunnerDeps> = {}): Promise<void> {
  const d = resolveDeps(deps)
  claim()
  let cfg: ScanConfig
  let prior: ScanState = EMPTY_STATE
  let state: ScanState
  const entries = Object.entries(d.sources) as [ScanSource, NonNullable<RunnerDeps['sources'][ScanSource]>][]
  try {
    prior = readState(d.root)
    const base = loadScanConfig(d.root)
    cfg = { ...base, days: opts.days ?? base.days, ...(opts.since ? { since: opts.since } : {}) }
    // Drop the old batch from disk while scanning: if this run dies, nothing from the
    // previous batch (possibly already pushed) can be ranked or pushed again.
    state = {
      ...prior,
      batchId: null,
      jobs: [],
      pushedAt: null,
      phase: 'scanning',
      error: null,
      scanDays: cfg.days,
      scanSince: opts.since ?? null,
      progress: { done: 0, total: entries.length, label: 'Fetching…' },
    }
    writeState(state, d.root)
  } catch (e) {
    g.__jobScanRunning = false
    tryWrite({ ...prior, error: errMessage(e) }, d.root)
    return Promise.resolve()
  }

  const save = () => writeState(state, d.root)

  return (async () => {
    try {
      let done = 0
      const results = await Promise.all(
        entries.map(async ([source, search]): Promise<SourceResult> => {
          let res: SourceResult
          try {
            res = await search(cfg, d.fetch)
          } catch (e) {
            res = { jobs: [], status: { source, status: 'error', count: 0, error: errMessage(e) } }
          }
          done++
          state.progress = { done, total: entries.length, label: `Fetching ${SOURCE_LABELS[source]}…` }
          save()
          return res
        }),
      )

      const raw = results
        .flatMap((r) => r.jobs)
        .filter((j) => isTargetLocation(j.location))
        .filter((j) => postedOnOrAfter(j.postedAt, cfg.since))
        .filter((j) => matchesDirection(j.title, cfg.directionWords) && !isGermanTitle(j.title))
      const log = readLog(d.root)
      const seen = loggedKeys(log)
      const unseen = mergeDuplicates(raw).filter((j) => !seen.has(j.key))

      // GermanTechJobs dates are re-activation dates: check each candidate's real first-posted date.
      const cutoff = cfg.since ? Date.parse(cfg.since) : d.now().getTime() - cfg.days * 86_400_000
      const verifyLabel = 'Checking GermanTechJobs posting dates…'
      const gtjChecked = await verifyGermanTechJobs(unseen, d.fetch, cutoff, (done, total) => {
        state.progress = { done, total, label: verifyLabel }
        save()
      })
      // Arbeitnow dates are pick-up dates: read the employer's own posting date.
      const anChecked = await verifyArbeitnow(gtjChecked, d.fetch, cutoff, (done, total) => {
        state.progress = { done, total, label: 'Checking Arbeitnow posting dates…' }
        save()
      })
      // freehire dates Greenhouse jobs by their last update: use Greenhouse's first_published.
      const fhChecked = await verifyFreehire(anChecked, d.fetch, cutoff, (done, total) => {
        state.progress = { done, total, label: 'Checking freehire posting dates…' }
        save()
      })
      // LinkedIn reposts look new: open each candidate's page (slowly) and drop reposts.
      const liChecked = await verifyLinkedIn(fhChecked, d.fetch, {
        onProgress: (done, total) => {
          state.progress = { done, total, label: 'Checking LinkedIn postings…' }
          save()
        },
      })
      // StepStone results carry no JD: read it from each job page so German ads can be dropped.
      const ssChecked = await verifyStepStone(liChecked, d.fetch, {
        onProgress: (done, total) => {
          state.progress = { done, total, label: 'Reading StepStone job ads…' }
          save()
        },
      })
      // A JD written in German almost always requires German: drop it before paying for triage.
      const fresh = ssChecked.filter((j) => !(j.description && isGermanText(j.description)))

      const triageLabel = 'Triaging titles…'
      state.progress = { done: 0, total: Math.ceil(fresh.length / TRIAGE_BATCH_SIZE), label: triageLabel }
      save()
      const fits = await triageTitles(
        fresh.map(({ key, title, company }) => ({ key, title, company })),
        loadProfilePrompt(d.root).text,
        d.call,
        (done, total) => {
          state.progress = { done, total, label: triageLabel }
          save()
        },
        (u) => addUsage(d.root, 'triage', u, d.now()),
      )
      const jobs: ScanJob[] = fresh
        .map((j) => {
          const fit = fits.get(j.key) ?? '?'
          return { ...j, fit, selected: fit === 'High' || fit === 'Medium' }
        })
        .sort((a, b) => FIT_ORDER[a.fit] - FIT_ORDER[b.fit])

      const now = d.now()
      const date = ymd(now)
      const rows: LogRow[] = jobs.map((j) => ({
        date,
        title: j.title,
        company: j.company,
        location: formatLocations(j.locations),
        url: j.url,
        source: j.source,
        fit: j.fit,
        score: null,
        grade: null,
        pushedAt: null,
      }))
      writeLog([...log, ...rows], d.root)

      state = {
        batchId: now.toISOString(),
        scannedAt: now.toISOString(),
        phase: 'scanned',
        progress: null,
        sources: results.map((r) => r.status),
        jobs,
        pushedAt: null,
        error: null,
        scanDays: cfg.days,
        scanSince: opts.since ?? null,
      }
      save()
    } catch (e) {
      tryWrite({ ...prior, phase: prior.batchId ? prior.phase : 'idle', progress: null, error: errMessage(e) }, d.root)
    } finally {
      g.__jobScanRunning = false
    }
  })()
}

/** Haiku screen scores below this are final (Weak/Poor Fit); at or above it, Opus re-ranks. */
export const SCREEN_RERANK_MIN = 45

/**
 * Two-stage rank: Claude Haiku 5.5 screens every job cheaply; its result is final when it excludes
 * the job or scores it below SCREEN_RERANK_MIN. Otherwise Claude Opus 5.5 (effort low) re-ranks it.
 */
async function rankTwoStage(job: ScanJob, jd: string, profile: string, d: RunnerDeps): Promise<RankResult> {
  const screen = await rankJob(job, jd, profile, d.call, d.now(), (u) => addUsage(d.root, 'screen', u, d.now(), HAIKU_MODEL), {
    model: HAIKU_MODEL,
    effort: 'medium',
  })
  if (screen.excluded || screen.total < SCREEN_RERANK_MIN) return { ...screen, screened: true }
  return rankJob(job, jd, profile, d.call, d.now(), (u) => addUsage(d.root, 'rank', u, d.now(), OPUS_MODEL), {
    model: OPUS_MODEL,
    effort: 'low',
  })
}

/** Keep undated jobs; with no cutoff keep everything. */
function postedOnOrAfter(postedAt: string, since: string | undefined): boolean {
  if (!since || !postedAt) return true
  const t = Date.parse(postedAt)
  return Number.isNaN(t) || t >= Date.parse(since)
}

/** Best-effort state write used on error paths; never throws. */
function tryWrite(s: ScanState, root: string): void {
  try {
    writeState(s, root)
  } catch {
    /* nothing else we can do */
  }
}

const RANKABLE: Phase[] = ['scanned', 'ranked', 'pushed', 'interrupted']

/** Phases a rank may start from (the rank route and startRank share this). */
export function canRankPhase(phase: Phase): boolean {
  return RANKABLE.includes(phase)
}

/** Why rank must not start from this on-disk phase (null = may start). */
export function rankRefusal(phase: Phase): string | null {
  if (phase === 'scanning') return 'The last scan was interrupted. Please scan again.'
  if (phase === 'pushing') return 'The last push may or may not have gone out. Check your inbox.'
  if (phase === 'ranking') return null
  return RANKABLE.includes(phase) ? null : `Cannot rank in phase: ${phase}`
}

export function startRank(keys: string[] | 'all', deps: Partial<RunnerDeps> = {}): Promise<void> {
  const d = resolveDeps(deps)
  claim()
  let state: ScanState = EMPTY_STATE
  let targets: string[] = []
  try {
    state = readState(d.root)
    // We hold the flag, so any running phase on disk is left over from a dead run.
    const refusal = rankRefusal(state.phase)
    if (refusal) {
      // Keep the on-disk phase so currentState() still reports where the dead run stopped.
      tryWrite({ ...state, error: refusal }, d.root)
      g.__jobScanRunning = false
      return Promise.resolve()
    }
    if (isRunningPhase(state.phase)) state.phase = 'interrupted'
    if (keys !== 'all') {
      const wanted = new Set(keys)
      state.jobs = state.jobs.map((j) => ({ ...j, selected: wanted.has(j.key) }))
    }
    targets = state.jobs.filter((j) => (keys === 'all' || j.selected) && !j.rank).map((j) => j.key)
    state = { ...state, phase: 'ranking', error: null, progress: { done: 0, total: targets.length, label: 'Ranking…' } }
    writeState(state, d.root)
  } catch (e) {
    g.__jobScanRunning = false
    tryWrite({ ...state, error: errMessage(e) }, d.root)
    return Promise.resolve()
  }

  const save = () => writeState(state, d.root)
  // 'ranked' while something is left to push; a batch that was pushed before and has nothing new goes back to 'pushed'.
  const fallbackPhase = (): Phase => {
    let log: LogRow[] = []
    try {
      log = readLog(d.root)
    } catch {
      /* phase is a best effort here */
    }
    if (pushableJobs(state.jobs, log).length > 0) return 'ranked'
    if (state.pushedAt) return 'pushed'
    return state.jobs.some((j) => j.rank) ? 'ranked' : 'scanned'
  }

  return (async () => {
    try {
      const profile = loadProfilePrompt(d.root).text
      const limit = pLimit(RANK_CONCURRENCY)
      let done = 0
      const update = (key: string, patch: Partial<ScanJob>) => {
        state.jobs = state.jobs.map((j) => {
          if (j.key !== key) return j
          const next = { ...j, ...patch }
          if (patch.rank) {
            delete next.rankError
            next.rankedAt = d.now().toISOString()
          }
          return next
        })
      }

      await Promise.all(
        targets.map((key) =>
          limit(async () => {
            const job = state.jobs.find((j) => j.key === key)!
            try {
              let jd = await fetchJdDetail(job, d.fetch)
              // LinkedIn rate-limited the detail page: fetch the JD through Apify instead (paid, ~$0.0015).
              const liId = linkedInId(job)
              if (jd.blocked && liId && d.apifyToken) {
                const text = await fetchLinkedInJdViaApify(liId, d.fetch, d.apifyToken)
                if (text) jd = { text, reposted: false }
              }
              if (jd.reposted) update(key, { rank: repostRank() })
              else if (jd.offline) update(key, { rank: offlineRank() })
              else if (jd.text === null) update(key, { rankError: 'Could not fetch the JD' })
              else update(key, { rank: await rankTwoStage(job, jd.text, profile, d) })
            } catch (e) {
              update(key, { rankError: errMessage(e) })
            }
            done++
            state.progress = { done, total: targets.length, label: `Ranking ${job.title}` }
            save()
          }),
        ),
      )

      // Nothing scored (all JD/rank failures) → stay 'scanned' so an empty digest can't be pushed.
      state = { ...state, jobs: sortRanked(state.jobs), phase: fallbackPhase(), progress: null }
      save()

      const log = readLog(d.root)
      const byKey = new Map(log.map((r) => [dedupeKey(r.company, r.title), r]))
      const date = ymd(d.now())
      const updates: LogRow[] = state.jobs
        .filter((j) => j.rank)
        .map((j) => {
          const existing = byKey.get(dedupeKey(j.company, j.title))
          return {
            date: existing?.date ?? date,
            title: existing?.title ?? j.title,
            company: existing?.company ?? j.company,
            location: existing?.location ?? formatLocations(j.locations),
            url: existing?.url ?? j.url,
            source: existing?.source ?? j.source,
            fit: existing?.fit ?? j.fit,
            score: j.rank!.reposted || j.rank!.offline ? null : j.rank!.total,
            grade: j.rank!.reposted ? 'Reposted' : j.rank!.offline ? 'Offline' : j.rank!.grade,
            pushedAt: existing?.pushedAt ?? null,
          }
        })
      writeLog(upsertRows(log, updates), d.root)
    } catch (e) {
      tryWrite({ ...state, phase: fallbackPhase(), progress: null, error: errMessage(e) }, d.root)
    } finally {
      g.__jobScanRunning = false
    }
  })()
}

/** Ranked, not excluded, and not already pushed (per job in state, or per row in the log). */
export function pushableJobs(jobs: ScanJob[], log: LogRow[]): ScanJob[] {
  const done = new Set(log.filter((r) => r.pushedAt).map((r) => dedupeKey(r.company, r.title)))
  return jobs.filter(
    (j) => j.rank && !j.rankError && !j.rank.excluded && !j.pushedAt && !done.has(dedupeKey(j.company, j.title)),
  )
}

/** For the UI: how many results a push would send, and pushed marks filled in from the log for older batches. */
export function pushView(state: ScanState, log: LogRow[]): { jobs: ScanJob[]; pushableCount: number } {
  const loggedPush = new Map(log.filter((r) => r.pushedAt).map((r) => [dedupeKey(r.company, r.title), r.pushedAt!]))
  const jobs = state.jobs.map((j) => {
    if (j.pushedAt) return j
    const at = loggedPush.get(dedupeKey(j.company, j.title))
    return at ? { ...j, pushedAt: at } : j
  })
  return { jobs, pushableCount: pushableJobs(state.jobs, log).length }
}

/** Excluded jobs not yet listed in a mail: after an earlier push, only those ranked since then. */
function newlyExcluded(state: ScanState): ScanJob[] {
  return state.jobs.filter(
    (j) =>
      j.rank?.excluded &&
      !j.pushedAt &&
      (!state.pushedAt || (j.rankedAt !== undefined && j.rankedAt > state.pushedAt)),
  )
}

/** Mark `pushed` (+ the excluded lines that went out) as sent: log first (the dedupe source of truth), then state. */
function recordPushed(state: ScanState, pushed: ScanJob[], listed: ScanJob[], now: Date, root: string): ScanState {
  const date = ymd(now)
  const iso = now.toISOString()
  const keys = new Set(pushed.map((j) => dedupeKey(j.company, j.title)))
  writeLog(readLog(root).map((r) => (keys.has(dedupeKey(r.company, r.title)) ? { ...r, pushedAt: date } : r)), root)
  const sent = new Set([...pushed, ...listed].map((j) => j.key))
  const jobs = state.jobs.map((j) => (sent.has(j.key) ? { ...j, pushedAt: iso } : j))
  const next: ScanState = { ...state, jobs, phase: 'pushed', progress: null, error: null, pushedAt: iso }
  writeState(next, root)
  return next
}

export interface PushResult {
  sent: number
  warning?: string
}

export function push(deps: Partial<RunnerDeps> = {}): Promise<PushResult> {
  const d = resolveDeps(deps)
  claim()
  let state: ScanState
  let pushed: ScanJob[]
  let listed: ScanJob[]
  try {
    state = readState(d.root)
    if (state.phase !== 'ranked') throw new RefusedError('No ranked results to push')
    pushed = pushableJobs(state.jobs, readLog(d.root))
    if (pushed.length === 0) throw new RefusedError('Nothing new to push')
    listed = newlyExcluded(state)
    state = { ...state, phase: 'pushing', error: null, progress: { done: 0, total: 1, label: 'Sending email…' } }
    writeState(state, d.root)
  } catch (e) {
    g.__jobScanRunning = false
    return Promise.reject(e)
  }

  return (async () => {
    try {
      const now = d.now()
      // Only what hasn't gone out before: new results plus newly excluded one-liners.
      const mailKeys = new Set([...pushed, ...listed].map((j) => j.key))
      const mailJobs = state.jobs.filter((j) => mailKeys.has(j.key))
      try {
        await d.send(buildEmail(mailJobs, ymd(now), loadProfilePrompt(d.root).careerGoalsMissing))
      } catch (e) {
        tryWrite({ ...state, phase: 'ranked', progress: null, error: errMessage(e) }, d.root)
        throw e
      }
      // The mail is out: from here on a failure must never be reported as a send failure.
      try {
        recordPushed(state, pushed, listed, now, d.root)
      } catch (e) {
        return { sent: pushed.length, warning: `Email sent, but recording it failed: ${errMessage(e)}` }
      }
      return { sent: pushed.length }
    } finally {
      g.__jobScanRunning = false
    }
  })()
}

/**
 * Resolve a push whose outcome is unknown (server died in 'pushing'): the user checked
 * their inbox and confirms it arrived. Same bookkeeping as a successful push, no mail.
 */
export function markPushed(deps: Partial<RunnerDeps> = {}): { marked: number } {
  const d = resolveDeps(deps)
  claim()
  try {
    const state = readState(d.root)
    if (state.phase !== 'pushing') throw new RefusedError('No push awaiting confirmation')
    const pushed = pushableJobs(state.jobs, readLog(d.root))
    if (pushed.length === 0) throw new RefusedError('Nothing new to push')
    recordPushed(state, pushed, newlyExcluded(state), d.now(), d.root)
    return { marked: pushed.length }
  } finally {
    g.__jobScanRunning = false
  }
}

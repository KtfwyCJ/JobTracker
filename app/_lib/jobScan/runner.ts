import { locationMatchesCountry } from '../location'
import { anthropicCall, type CallModel } from '../resume/llm'
import { loadProfilePrompt, loadScanConfig } from './config'
import { fetchJd } from './jd'
import { pLimit } from './limit'
import { formatLocations, loggedKeys, readLog, upsertRows, writeLog, type LogRow } from './log'
import { gmailSend, buildEmail, type SendMail } from './mail'
import { dedupeKey, isGermanTitle, matchesDirection, mergeDuplicates } from './normalize'
import { rankJob, sortRanked } from './rank'
import { SOURCES, type Fetch, type SourceResult } from './sources'
import { errMessage } from './sources/shared'
import { EMPTY_STATE, readState, writeState } from './state'
import { triageTitles } from './triage'
import type { Fit, Phase, ScanJob, ScanSource, ScanState } from './types'

export interface RunnerDeps {
  root: string
  sources: Partial<typeof SOURCES>
  call: CallModel
  fetch: Fetch
  send: SendMail
  now: () => Date
}

export class BusyError extends Error {
  constructor() {
    super('已有任务在运行')
    this.name = 'BusyError'
  }
}

const RUNNING_PHASES: Phase[] = ['scanning', 'ranking', 'pushing']
const SOURCE_LABELS: Record<ScanSource, string> = {
  linkedin: 'LinkedIn',
  freehire: 'Freehire',
  arbeitsagentur: 'Arbeitsagentur',
  arbeitnow: 'Arbeitnow',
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
  return {
    root: d.root ?? process.cwd(),
    sources: d.sources ?? SOURCES,
    call: d.call ?? anthropicCall,
    fetch: d.fetch ?? globalThis.fetch,
    send: d.send ?? gmailSend,
    now: d.now ?? (() => new Date()),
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
  if (RUNNING_PHASES.includes(s.phase) && !isRunning()) return { ...s, phase: 'interrupted' }
  return s
}

export function startScan(deps: Partial<RunnerDeps> = {}): Promise<void> {
  const d = resolveDeps(deps)
  claim()
  let prior: ScanState = EMPTY_STATE
  let state: ScanState
  const entries = Object.entries(d.sources) as [ScanSource, NonNullable<RunnerDeps['sources'][ScanSource]>][]
  try {
    prior = readState(d.root)
    state = { ...prior, phase: 'scanning', error: null, progress: { done: 0, total: entries.length, label: '抓取中…' } }
    writeState(state, d.root)
  } catch (e) {
    g.__jobScanRunning = false
    tryWrite({ ...prior, error: errMessage(e) }, d.root)
    return Promise.resolve()
  }

  const save = () => writeState(state, d.root)

  return (async () => {
    try {
      const cfg = loadScanConfig(d.root)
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
          state.progress = { done, total: entries.length, label: `抓取 ${SOURCE_LABELS[source]}…` }
          save()
          return res
        }),
      )

      const raw = results
        .flatMap((r) => r.jobs)
        .filter((j) => locationMatchesCountry(j.location, 'Germany'))
        .filter((j) => matchesDirection(j.title, cfg.directionWords) && !isGermanTitle(j.title))
      const log = readLog(d.root)
      const seen = loggedKeys(log)
      const fresh = mergeDuplicates(raw).filter((j) => !seen.has(j.key))

      state.progress = { done: 0, total: fresh.length, label: '初筛 title…' }
      save()
      const fits = await triageTitles(
        fresh.map(({ key, title, company }) => ({ key, title, company })),
        loadProfilePrompt(d.root).text,
        d.call,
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
      }
      save()
    } catch (e) {
      tryWrite({ ...prior, phase: prior.batchId ? prior.phase : 'idle', progress: null, error: errMessage(e) }, d.root)
    } finally {
      g.__jobScanRunning = false
    }
  })()
}

/** Best-effort state write used on error paths; never throws. */
function tryWrite(s: ScanState, root: string): void {
  try {
    writeState(s, root)
  } catch {
    /* nothing else we can do */
  }
}

const RANKABLE: Phase[] = ['scanned', 'ranked', 'interrupted']

export function startRank(keys: string[] | 'all', deps: Partial<RunnerDeps> = {}): Promise<void> {
  const d = resolveDeps(deps)
  claim()
  let state: ScanState = EMPTY_STATE
  let targets: string[] = []
  try {
    state = readState(d.root)
    // We hold the flag, so any running phase on disk is left over from a dead run.
    if (RUNNING_PHASES.includes(state.phase)) state.phase = 'interrupted'
    if (!RANKABLE.includes(state.phase)) {
      tryWrite({ ...state, error: `当前阶段无法排序: ${state.phase}` }, d.root)
      g.__jobScanRunning = false
      return Promise.resolve()
    }
    if (keys !== 'all') {
      const wanted = new Set(keys)
      state.jobs = state.jobs.map((j) => ({ ...j, selected: wanted.has(j.key) }))
    }
    targets = state.jobs.filter((j) => (keys === 'all' || j.selected) && !j.rank).map((j) => j.key)
    state = { ...state, phase: 'ranking', error: null, progress: { done: 0, total: targets.length, label: '排序中…' } }
    writeState(state, d.root)
  } catch (e) {
    g.__jobScanRunning = false
    tryWrite({ ...state, error: errMessage(e) }, d.root)
    return Promise.resolve()
  }

  const save = () => writeState(state, d.root)
  const fallbackPhase = (): Phase => (state.jobs.some((j) => j.rank) ? 'ranked' : 'scanned')

  return (async () => {
    try {
      const profile = loadProfilePrompt(d.root).text
      const limit = pLimit(RANK_CONCURRENCY)
      let done = 0
      const update = (key: string, patch: Partial<ScanJob>) => {
        state.jobs = state.jobs.map((j) => {
          if (j.key !== key) return j
          const next = { ...j, ...patch }
          if (patch.rank) delete next.rankError
          return next
        })
      }

      await Promise.all(
        targets.map((key) =>
          limit(async () => {
            const job = state.jobs.find((j) => j.key === key)!
            try {
              const jd = await fetchJd(job, d.fetch)
              if (jd === null) update(key, { rankError: 'JD 获取失败' })
              else update(key, { rank: await rankJob(job, jd, profile, d.call) })
            } catch (e) {
              update(key, { rankError: errMessage(e) })
            }
            done++
            state.progress = { done, total: targets.length, label: `排序 ${job.title}` }
            save()
          }),
        ),
      )

      state = { ...state, jobs: sortRanked(state.jobs), phase: 'ranked', progress: null }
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
            score: j.rank!.total,
            grade: j.rank!.grade,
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

export function push(deps: Partial<RunnerDeps> = {}): Promise<{ sent: number }> {
  const d = resolveDeps(deps)
  claim()
  let state: ScanState
  try {
    state = readState(d.root)
    if (state.phase !== 'ranked') throw new Error('没有可推送的排序结果')
    state = { ...state, phase: 'pushing', error: null, progress: { done: 0, total: 1, label: '发送邮件…' } }
    writeState(state, d.root)
  } catch (e) {
    g.__jobScanRunning = false
    return Promise.reject(e)
  }

  return (async () => {
    try {
      const now = d.now()
      const date = ymd(now)
      const pushed = state.jobs.filter((j) => j.rank && !j.rankError && !j.rank.excluded)
      try {
        await d.send(buildEmail(state.jobs, date, loadProfilePrompt(d.root).careerGoalsMissing))
      } catch (e) {
        tryWrite({ ...state, phase: 'ranked', progress: null, error: errMessage(e) }, d.root)
        throw e
      }
      state = { ...state, phase: 'pushed', progress: null, pushedAt: now.toISOString() }
      writeState(state, d.root)

      const keys = new Set(pushed.map((j) => dedupeKey(j.company, j.title)))
      const log = readLog(d.root).map((r) => (keys.has(dedupeKey(r.company, r.title)) ? { ...r, pushedAt: date } : r))
      writeLog(log, d.root)
      return { sent: pushed.length }
    } finally {
      g.__jobScanRunning = false
    }
  })()
}

'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Fit, Phase, ScanJob, ScanState } from '../../_lib/jobScan/types'
import {
  SCAN_WINDOWS,
  filterByAge,
  formatPosted,
  formatScanTime,
  groupJobs,
  interruptedNotice,
  locationText,
  pushStatusText,
  rankAllNeedsConfirm,
  rankMarkers,
  showPushConfirm,
  sourceBadge,
  sourceLabel,
  tickSummary,
  toLocalInputValue,
  localInputToIso,
  displayReason,
} from './jobScanView'

type UsageView = {
  month: string
  triage: { calls: number; cost: number }
  screen: { calls: number; cost: number }
  rank: { calls: number; cost: number; jobs: number; avg: number }
  total: number
  cacheHitRate: number
}
type PanelState = ScanState & {
  running: boolean
  mailMissing: string[]
  careerGoalsMissing: boolean
  pushableCount: number
  usage?: UsageView
}

const money = (n: number) => `$${n.toFixed(2)}`

const FITS: Fit[] = ['High', 'Medium', 'Low', '?']
const DEFAULT_FITS: Fit[] = ['High', 'Medium']
const AGE_CHIPS: { days: number | null; label: string }[] = [
  { days: null, label: 'All' },
  { days: 1, label: '24 hours' },
  { days: 3, label: '3 days' },
  { days: 7, label: '7 days' },
]
const FIT_STYLE: Record<Fit, string> = {
  High: 'bg-green-100 text-green-700',
  Medium: 'bg-amber-100 text-amber-700',
  Low: 'bg-zinc-100 text-zinc-500',
  '?': 'bg-zinc-100 text-zinc-400',
}
const GRADE_STYLE: Record<string, string> = {
  'Strong Fit': 'bg-green-100 text-green-700',
  'Good Fit': 'bg-emerald-100 text-emerald-700',
  'Moderate Fit': 'bg-amber-100 text-amber-700',
  'Weak Fit': 'bg-orange-100 text-orange-700',
  'Poor Fit': 'bg-red-100 text-red-700',
}
const MARKER_TITLE: Record<string, string> = { '⚠': 'Needs checking', '🔥': 'Deadline soon', '📍': 'Preferred location' }
const BADGE_TONE = {
  ok: 'bg-zinc-100 text-zinc-600',
  warn: 'bg-amber-100 text-amber-700',
  error: 'bg-red-100 text-red-700',
}
const BTN = 'rounded-lg px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40'
const BTN_PRIMARY = `${BTN} bg-zinc-900 text-white hover:bg-zinc-700`
const BTN_GHOST = `${BTN} border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50`

export default function JobScanPanel() {
  const [state, setState] = useState<PanelState | null>(null)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [fits, setFits] = useState<Set<Fit>>(new Set(DEFAULT_FITS))
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmScan, setConfirmScan] = useState(false)
  const [confirmPush, setConfirmPush] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [notice, setNotice] = useState<{ text: string; warn: boolean } | null>(null)
  const [confirmRankAll, setConfirmRankAll] = useState(false)
  const [days, setDays] = useState<number | null>(null)
  const [custom, setCustom] = useState<boolean | null>(null)
  const [sinceLocal, setSinceLocal] = useState('')
  const [ageDays, setAgeDays] = useState<number | null>(null)

  const batchRef = useRef<string | null | undefined>(undefined)
  const phaseRef = useRef<Phase | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/job-scan/state', { cache: 'no-store' })
      const next = (await res.json()) as PanelState
      if (batchRef.current !== next.batchId) {
        batchRef.current = next.batchId
        setTicked(new Set(next.jobs.filter((j) => j.selected && !j.rank).map((j) => j.key)))
        setConfirmScan(false)
        setConfirmPush(false)
        setConfirmRankAll(false)
      }
      // The window selector starts from the last scan's window (persisted in state).
      setDays((d) => d ?? next.scanDays ?? 14)
      setCustom((c) => c ?? Boolean(next.scanSince))
      setSinceLocal((v) => v || (next.scanSince ? toLocalInputValue(next.scanSince) : ''))
      if (phaseRef.current === 'ranking' && next.phase === 'ranked') setConfirmPush(true)
      phaseRef.current = next.phase
      setState(next)
    } catch (e) {
      setActionError(`Could not load state: ${e instanceof Error ? e.message : String(e)}`)
    }
  }, [])

  useEffect(() => {
    const t = setTimeout(() => void load(), 0)
    return () => clearTimeout(t)
  }, [load])

  const running = state?.running ?? false
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => void load(), 2000)
    return () => clearInterval(id)
  }, [running, load])

  async function post(url: string, body?: unknown): Promise<Record<string, unknown> | null> {
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) {
        setActionError(typeof json.error === 'string' ? json.error : `Request failed (${res.status})`)
        return null
      }
      return json
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
      return null
    } finally {
      setBusy(false)
      await load()
    }
  }

  const jobs = useMemo(() => state?.jobs ?? [], [state])
  const groups = useMemo(() => groupJobs(jobs), [jobs])
  const now = new Date()
  const fitVisible = groups.unranked.filter((j) => fits.has(j.fit))
  const { visible, hiddenUndated: hiddenUndatedUnranked } = filterByAge(fitVisible, ageDays, now)
  const { tickedKeys, hiddenTicked, counter } = tickSummary(groups.unranked, visible, ticked)
  const rankedAge = filterByAge(groups.ranked, ageDays, now)
  const excludedAge = filterByAge(groups.excluded, ageDays, now)
  const hiddenUndated = hiddenUndatedUnranked + rankedAge.hiddenUndated + excludedAge.hiddenUndated
  const allVisibleTicked = visible.length > 0 && visible.every((j) => ticked.has(j.key))
  const phase = state?.phase ?? 'idle'
  const disabled = busy || running
  const mailMissing = state?.mailMissing ?? []
  const pushable = state?.pushableCount ?? 0
  const pushNoun = state?.pushedAt ? 'new results' : 'results'
  const canRank = phase === 'scanned' || phase === 'ranked' || phase === 'pushed'
  const unrankedCount = jobs.filter((j) => !j.rank).length
  const interrupted = interruptedNotice(state?.interruptedFrom)

  function startScan() {
    setConfirmScan(false)
    setConfirmPush(false)
    setConfirmRankAll(false)
    if (custom) {
      const since = localInputToIso(sinceLocal)
      if (!since) {
        setActionError('Pick a date and time to scan from')
        return
      }
      void post('/api/job-scan/scan', { since })
    } else {
      void post('/api/job-scan/scan', { days: days ?? 14 })
    }
  }
  function onRankAllClick() {
    if (rankAllNeedsConfirm(unrankedCount)) setConfirmRankAll(true)
    else rankAll()
  }
  function rankAll() {
    setConfirmRankAll(false)
    void post('/api/job-scan/rank', { all: true })
  }
  function retryFailed() {
    void post('/api/job-scan/rank', { keys: groups.errored.map((j) => j.key) })
  }
  function onScanClick() {
    if (pushable > 0) setConfirmScan(true)
    else startScan()
  }
  function toggleTick(key: string) {
    setTicked((p) => {
      const n = new Set(p)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })
  }
  function toggleAll() {
    setTicked((p) => {
      const n = new Set(p)
      for (const j of visible) {
        if (allVisibleTicked) n.delete(j.key)
        else n.add(j.key)
      }
      return n
    })
  }
  function toggleFit(f: Fit) {
    setFits((p) => {
      const n = new Set(p)
      if (n.has(f)) n.delete(f)
      else n.add(f)
      return n
    })
  }
  function toggleExpanded(key: string) {
    setExpanded((p) => {
      const n = new Set(p)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })
  }
  function resumeRank() {
    const pending = jobs.filter((j) => !j.rank).map((j) => j.key)
    const anyRanked = jobs.some((j) => j.rank)
    void post('/api/job-scan/rank', anyRanked && pending.length ? { keys: pending } : { all: true })
  }
  async function push() {
    setConfirmPush(false)
    const json = await post('/api/job-scan/push')
    if (!json) return
    // A warning = the mail went out but recording it failed: still a send, never a failure.
    if (typeof json.warning === 'string') setNotice({ text: json.warning, warn: true })
    else setNotice({ text: `Sent ${String(json.sent ?? '')} results`, warn: false })
  }
  async function markPushed() {
    const json = await post('/api/job-scan/mark-pushed')
    if (json) setNotice({ text: `Marked ${String(json.marked ?? '')} results as pushed`, warn: false })
  }

  const errorText = actionError ?? state?.error ?? null

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-white">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-zinc-200 px-4 py-3">
        <button onClick={onScanClick} disabled={disabled} className={BTN_PRIMARY}>
          Scan jobs
        </button>
        <select
          value={custom ? 'since' : String(days ?? 14)}
          onChange={(e) => {
            if (e.target.value === 'since') {
              setCustom(true)
              setSinceLocal((v) => v || toLocalInputValue(new Date(Date.now() - 86_400_000).toISOString()))
            } else {
              setCustom(false)
              setDays(Number(e.target.value))
            }
          }}
          disabled={disabled}
          aria-label="Scan window"
          className="rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-sm text-zinc-700 disabled:opacity-40"
        >
          {SCAN_WINDOWS.map((w) => (
            <option key={w.days} value={w.days}>{w.label}</option>
          ))}
          <option value="since">Since…</option>
        </select>
        {custom && (
          <input
            type="datetime-local"
            value={sinceLocal}
            onChange={(e) => setSinceLocal(e.target.value)}
            min={toLocalInputValue(new Date(Date.now() - 30 * 86_400_000).toISOString())}
            max={toLocalInputValue(new Date().toISOString())}
            disabled={disabled}
            aria-label="Posted since"
            className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-sm text-zinc-700 disabled:opacity-40"
          />
        )}
        <span className="text-sm text-zinc-600">
          {state === null
            ? 'Loading…'
            : state.scannedAt
              ? `Last scan ${formatScanTime(state.scannedAt)} · ${jobs.length} new jobs`
              : 'Not scanned yet'}
        </span>
        <span className={`text-sm ${state?.pushedAt ? 'text-green-700' : 'text-zinc-400'}`}>
          {pushStatusText(state?.pushedAt ?? null)}
        </span>
        {state?.usage && (
          <span
            className="text-xs text-zinc-500"
            title={`Claude API, ${state.usage.month}: triage ${state.usage.triage.calls} calls (${money(state.usage.triage.cost)}) · quick screen (Haiku) ${state.usage.screen.calls} jobs (${money(state.usage.screen.cost)}) · full rank (Opus) ${state.usage.rank.calls} jobs (${money(state.usage.rank.cost)}) · prompt cache hit ${Math.round(state.usage.cacheHitRate * 100)}%`}
          >
            Claude this month {money(state.usage.total)}
            {state.usage.rank.jobs > 0 && ` · ~${money(state.usage.rank.avg)}/ranked job`}
          </span>
        )}
        <div className="flex flex-wrap gap-1.5">
          {(state?.sources ?? []).map((s) => {
            const b = sourceBadge(s)
            return (
              <span key={s.source} title={b.title} className={`rounded-full px-2 py-0.5 text-xs ${BADGE_TONE[b.tone]}`}>
                {b.text}
              </span>
            )
          })}
        </div>
        {running && state?.progress && (
          <span className="text-sm text-blue-600">
            {state.progress.label} {state.progress.done}/{state.progress.total}
          </span>
        )}
        {errorText && <span className="text-sm text-red-600">{errorText}</span>}
        {notice && <span className={`text-sm ${notice.warn ? 'text-amber-700' : 'text-green-700'}`}>{notice.text}</span>}
      </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {state?.careerGoalsMissing && (
            <div className="rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-700">
              No career goals found in your profile; ranking will lack career-direction context
            </div>
          )}

          {confirmScan && (
            <div className="flex items-center gap-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <span>These results have not been emailed yet. A new scan will discard them.</span>
              <button onClick={startScan} className={BTN_PRIMARY}>Scan anyway</button>
              <button onClick={() => setConfirmScan(false)} className={BTN_GHOST}>Cancel</button>
            </div>
          )}

          {phase === 'interrupted' && (
            <div className="flex items-center gap-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <span>{interrupted.message}</span>
              {interrupted.action === 'resume' && (
                <button onClick={resumeRank} disabled={disabled} className={BTN_PRIMARY}>Resume ranking</button>
              )}
              {interrupted.action === 'markPushed' && (
                <button onClick={() => void markPushed()} disabled={disabled} className={BTN_PRIMARY}>Mark as pushed</button>
              )}
            </div>
          )}

          {confirmRankAll && (
            <div className="flex items-center gap-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <span>This will call Claude {unrankedCount} times. Continue?</span>
              <button onClick={rankAll} disabled={disabled} className={BTN_PRIMARY}>Continue</button>
              <button onClick={() => setConfirmRankAll(false)} className={BTN_GHOST}>Cancel</button>
            </div>
          )}

          {confirmPush && showPushConfirm(phase, pushable) && (
            <div className="flex items-center gap-3 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800">
              <span>Email these {pushable} {pushNoun}?</span>
              <button onClick={push} disabled={disabled || mailMissing.length > 0} className={BTN_PRIMARY}>Send</button>
              <button onClick={() => setConfirmPush(false)} className={BTN_GHOST}>Not now</button>
            </div>
          )}

          {(groups.ranked.length > 0 || groups.errored.length > 0 || groups.excluded.length > 0) && (
            <section>
              <div className="mb-2 flex flex-wrap items-center gap-3">
                <h3 className="text-sm font-semibold text-zinc-700">Ranked ({rankedAge.visible.length})</h3>
                <AgeChips value={ageDays} onChange={setAgeDays} hiddenUndated={hiddenUndated} />
                {phase === 'ranked' && (
                  <button
                    onClick={() => void push()}
                    disabled={disabled || mailMissing.length > 0 || pushable === 0}
                    className={BTN_PRIMARY}
                  >
                    {state?.pushedAt ? `Email ${pushable} new results` : 'Email results'}
                  </button>
                )}
                {groups.errored.length > 0 && canRank && (
                  <button onClick={retryFailed} disabled={disabled} className={BTN_GHOST}>
                    Retry failed ({groups.errored.length})
                  </button>
                )}
                {phase === 'pushed' && <span className="text-sm text-green-700">Pushed ✓</span>}
                {mailMissing.length > 0 && (
                  <span className="text-xs text-amber-700">Missing mail settings: {mailMissing.join(', ')}</span>
                )}
              </div>
              <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
                {rankedAge.visible.map((j) => (
                  <RankedRow key={j.key} job={j} now={now} open={expanded.has(j.key)} onToggle={() => toggleExpanded(j.key)} />
                ))}
                {groups.errored.map((j) => (
                  <li key={j.key} className="px-3 py-2 text-sm">
                    <span className="text-zinc-800">{j.title} · {j.company}</span>
                    <div className="text-xs text-red-600">Rank failed: {displayReason(j.rankError)}</div>
                  </li>
                ))}
              </ul>
              {excludedAge.visible.length > 0 && (
                <div className="mt-3">
                  <h3 className="mb-1 text-sm font-semibold text-zinc-500">✕ Excluded ({excludedAge.visible.length})</h3>
                  <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 bg-zinc-50">
                    {excludedAge.visible.map((j) => (
                      <li key={j.key} className="px-3 py-2 text-sm text-zinc-500">
                        {j.title} · {j.company}
                        <span className="ml-2 text-xs text-zinc-400">{displayReason(j.rank?.excludedReason)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}
          {jobs.length > 0 && groups.unranked.length > 0 && (
            <section>
              <div className="mb-2 flex flex-wrap items-center gap-3 text-sm">
                <label className="flex items-center gap-1.5 text-zinc-600">
                  <input type="checkbox" checked={allVisibleTicked} onChange={toggleAll} />
                  Select all
                </label>
                {FITS.map((f) => (
                  <button
                    key={f}
                    onClick={() => toggleFit(f)}
                    className={`rounded-full border px-2.5 py-0.5 text-xs ${
                      fits.has(f) ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 text-zinc-500 hover:bg-zinc-50'
                    }`}
                  >
                    {f}
                  </button>
                ))}
                <AgeChips value={ageDays} onChange={setAgeDays} hiddenUndated={hiddenUndated} />
                <span className="text-zinc-500">{counter}</span>
                <div className="ml-auto flex gap-2">
                  <button
                    onClick={() => void post('/api/job-scan/rank', { keys: tickedKeys })}
                    disabled={disabled || tickedKeys.length === 0}
                    className={BTN_PRIMARY}
                  >
                    Rank selected ({tickedKeys.length}){hiddenTicked > 0 && ` (incl. ${hiddenTicked} hidden by filters)`}
                  </button>
                  <button onClick={onRankAllClick} disabled={disabled || unrankedCount === 0} className={BTN_GHOST}>
                    Rank all ({unrankedCount})
                  </button>
                </div>
              </div>
              <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
                {visible.map((j) => (
                  <ScanRow key={j.key} job={j} now={now} checked={ticked.has(j.key)} onToggle={() => toggleTick(j.key)} />
                ))}
                {visible.length === 0 && <li className="px-3 py-3 text-sm text-zinc-400">No jobs match the current filters</li>}
              </ul>
            </section>
          )}

        </div>
    </div>
  )
}

function AgeChips({ value, onChange, hiddenUndated }: { value: number | null; onChange: (d: number | null) => void; hiddenUndated: number }) {
  return (
    <div className="flex items-center gap-1.5 text-xs text-zinc-500">
      <span>Posted:</span>
      {AGE_CHIPS.map((c) => (
        <button
          key={c.label}
          onClick={() => onChange(c.days)}
          aria-pressed={value === c.days}
          className={`rounded-full border px-2.5 py-0.5 text-xs ${
            value === c.days ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 text-zinc-500 hover:bg-zinc-50'
          }`}
        >
          {c.label}
        </button>
      ))}
      {value !== null && hiddenUndated > 0 && <span>{hiddenUndated} undated hidden</span>}
    </div>
  )
}

function PostedAt({ iso, now }: { iso: string; now: Date }) {
  return (
    <span className="shrink-0 text-xs text-zinc-400" title={iso ? `Posted ${iso.slice(0, 10)}` : undefined}>
      {formatPosted(iso, now)}
    </span>
  )
}

function ScanRow({ job, now, checked, onToggle }: { job: ScanJob; now: Date; checked: boolean; onToggle: () => void }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2 text-sm">
      <input type="checkbox" checked={checked} onChange={onToggle} aria-label={`Select ${job.title}`} />
      <span className={`rounded px-1.5 py-0.5 text-xs ${FIT_STYLE[job.fit]}`}>{job.fit}</span>
      <span className="min-w-0 flex-1 truncate text-zinc-900" title={job.title}>{job.title}</span>
      <span className="truncate text-zinc-600">{job.company}</span>
      <span className="truncate text-xs text-zinc-400" title={job.locations.join(' / ')}>{locationText(job.locations)}</span>
      <PostedAt iso={job.postedAt} now={now} />
      <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-500">{sourceLabel(job.source)}</span>
      <a href={job.url} target="_blank" rel="noreferrer" className="text-zinc-400 hover:text-zinc-900" aria-label="Open link">↗</a>
    </li>
  )
}

function RankedRow({ job, now, open, onToggle }: { job: ScanJob; now: Date; open: boolean; onToggle: () => void }) {
  const r = job.rank!
  return (
    <li className="px-3 py-2 text-sm">
      <div className="flex items-center gap-3">
        <span className="w-8 text-right font-semibold text-zinc-900">{r.total}</span>
        <span className={`rounded px-1.5 py-0.5 text-xs ${GRADE_STYLE[r.grade] ?? 'bg-zinc-100 text-zinc-600'}`}>{r.grade}</span>
        {rankMarkers(job).map((m) => <span key={m} title={MARKER_TITLE[m]}>{m}</span>)}
        <button onClick={onToggle} className="min-w-0 flex-1 truncate text-left text-zinc-900 hover:underline" aria-expanded={open}>
          {job.title} · {job.company}
        </button>
        {r.screened && (
          <span className="rounded bg-zinc-100 px-1 text-[10px] text-zinc-500" title="Scored by the quick Haiku screen only (below the Opus re-rank threshold)">
            quick
          </span>
        )}
        {job.pushedAt && <span className="text-xs text-green-700">Pushed</span>}
        <PostedAt iso={job.postedAt} now={now} />
        <a href={job.url} target="_blank" rel="noreferrer" className="text-zinc-400 hover:text-zinc-900" aria-label="Open link">↗</a>
      </div>
      {open && (
        <div className="mt-2 grid gap-3 pl-11 text-xs sm:grid-cols-2">
          <div>
            <div className="mb-1 font-semibold text-green-700">Strengths</div>
            <ul className="list-disc space-y-0.5 pl-4 text-zinc-600">{r.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul>
          </div>
          <div>
            <div className="mb-1 font-semibold text-red-700">Gaps</div>
            <ul className="list-disc space-y-0.5 pl-4 text-zinc-600">{r.gaps.map((s, i) => <li key={i}>{s}</li>)}</ul>
          </div>
        </div>
      )}
    </li>
  )
}

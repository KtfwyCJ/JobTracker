import type { Phase, RunningPhase, ScanJob, ScanSource, SourceStatusEntry } from '../../_lib/jobScan/types'

const SOURCE_LABELS: Record<ScanSource, string> = {
  linkedin: 'LinkedIn',
  freehire: 'freehire',
  arbeitsagentur: 'BA',
  arbeitnow: 'Arbeitnow',
  directory: '公司官网',
  workable: 'Workable',
  germantechjobs: 'GermanTechJobs',
}

export function sourceLabel(source: ScanSource): string {
  return SOURCE_LABELS[source] ?? source
}

export function formatScanTime(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function locationText(locations: string[]): string {
  if (locations.length === 0) return ''
  return locations.length === 1 ? locations[0] : `${locations[0]} (+${locations.length - 1})`
}

export function pushStatusText(pushedAt: string | null): string {
  return pushedAt ? `已推送 ✓ ${formatScanTime(pushedAt)}` : '未推送'
}

export function groupJobs(jobs: ScanJob[]) {
  const byTotal = (a: ScanJob, b: ScanJob) => b.rank!.total - a.rank!.total
  return {
    unranked: jobs.filter((j) => !j.rank && !j.rankError),
    ranked: jobs.filter((j) => j.rank && !j.rank.excluded && !j.rankError).sort(byTotal),
    excluded: jobs.filter((j) => j.rank?.excluded && !j.rankError).sort(byTotal),
    errored: jobs.filter((j) => j.rankError),
  }
}

export function rankMarkers(job: ScanJob): string[] {
  const r = job.rank
  if (!r) return []
  return [r.flagged ? '⚠' : '', r.urgent ? '🔥' : '', job.preferred ? '📍' : ''].filter(Boolean)
}

/** When a job was posted, relative to `now` in local calendar days. */
export function formatPosted(iso: string, now: Date): string {
  if (!iso) return '日期未知'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '日期未知'
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((day(now) - day(d)) / 86400000)
  if (days <= 0) return '今天'
  if (days <= 7) return `${days}天前`
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Client-side "posted within" filter; with a limit, undated or unparseable jobs are hidden and counted. */
export function filterByAge(jobs: ScanJob[], maxDays: number | null, now: Date): { visible: ScanJob[]; hiddenUndated: number } {
  if (maxDays === null) return { visible: jobs, hiddenUndated: 0 }
  const limit = maxDays * 86400000
  const visible: ScanJob[] = []
  let hiddenUndated = 0
  for (const j of jobs) {
    const t = j.postedAt ? new Date(j.postedAt).getTime() : NaN
    if (Number.isNaN(t)) hiddenUndated++
    else if (now.getTime() - t <= limit) visible.push(j)
  }
  return { visible, hiddenUndated }
}

/** Tick bookkeeping for the unranked list: the counter covers visible rows only; Rank uses every ticked unranked job. */
export function tickSummary(unranked: ScanJob[], visible: ScanJob[], ticked: Set<string>) {
  const tickedKeys = unranked.filter((j) => ticked.has(j.key)).map((j) => j.key)
  const visibleTicked = visible.filter((j) => ticked.has(j.key)).length
  return {
    tickedKeys,
    visibleTicked,
    hiddenTicked: tickedKeys.length - visibleTicked,
    counter: `已选 ${visibleTicked} / ${visible.length}`,
  }
}

export function sourceBadge(s: SourceStatusEntry): { text: string; tone: 'ok' | 'warn' | 'error'; title: string | undefined } {
  const label = sourceLabel(s.source)
  if (s.status === 'ok') {
    return s.count > 0
      ? { text: `${label} ${s.count} ✓`, tone: 'ok', title: s.error }
      : { text: `${label} 0 ⚠`, tone: 'warn', title: '该来源返回 0 条' }
  }
  if (s.status === 'blocked') {
    return { text: s.count > 0 ? `${label} ${s.count} blocked` : `${label} blocked`, tone: 'warn', title: s.error }
  }
  return { text: `${label} error`, tone: 'error', title: s.error }
}

export const RANK_CONFIRM_THRESHOLD = 30

/** Rank 全部 makes one paid Claude call per job: confirm above the threshold. */
export function rankAllNeedsConfirm(n: number): boolean {
  return n > RANK_CONFIRM_THRESHOLD
}

/** What the panel offers after a run died, by the phase it died in. */
export function interruptedNotice(from: RunningPhase | undefined): { message: string; action: 'resume' | 'markPushed' | null } {
  if (from === 'ranking') return { message: '上次排序被中断', action: 'resume' }
  if (from === 'scanning') return { message: '上次扫描被中断，请重新扫描', action: null }
  if (from === 'pushing') return { message: '上次推送结果未知，请检查邮箱', action: 'markPushed' }
  return { message: '上次任务被中断', action: null }
}

export function showPushConfirm(phase: Phase, pushable: number): boolean {
  return phase === 'ranked' && pushable > 0
}

export const SCAN_WINDOWS = [
  { days: 1, label: '24小时' },
  { days: 3, label: '3天' },
  { days: 7, label: '7天' },
  { days: 14, label: '14天' },
] as const

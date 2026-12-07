import type { ScanJob, ScanSource } from '../../_lib/jobScan/types'

const SOURCE_LABELS: Record<ScanSource, string> = {
  linkedin: 'LinkedIn',
  freehire: 'freehire',
  arbeitsagentur: 'BA',
  arbeitnow: 'Arbeitnow',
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

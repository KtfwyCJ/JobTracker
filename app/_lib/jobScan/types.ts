export type ScanSource = 'linkedin' | 'freehire' | 'arbeitsagentur' | 'arbeitnow' | 'directory' | 'workable' | 'germantechjobs' | 'stepstone' | 'indeed'
export type Fit = 'High' | 'Medium' | 'Low' | '?'
export type Gate = 'PASS' | 'FLAG' | 'FAIL'
export type Grade = 'Strong Fit' | 'Good Fit' | 'Moderate Fit' | 'Weak Fit' | 'Poor Fit'

export interface RawScanJob {
  source: ScanSource
  sourceId: string
  title: string
  company: string
  location: string
  url: string
  postedAt: string
  description?: string
  /** For aggregators (freehire): the original job board and its id, e.g. { source: 'greenhouse', id: 'flix:887…' }. */
  origin?: { source: string; id: string }
}

export interface RankResult {
  eligibility: { verdict: 'PASS' | 'FAIL' | 'UNVERIFIED'; quote: string }
  language: { verdict: Gate; quote: string }
  location: { verdict: Gate; note: string }
  technical: number
  experience: number
  career: number
  strengths: string[]
  gaps: string[]
  deadline: string | null
  total: number
  grade: Grade
  excluded: boolean
  excludedReason: string | null
  flagged: boolean
  urgent: boolean
  /** LinkedIn marked the posting "Reposted" — excluded without a model call. */
  reposted?: boolean
  /** The job page is gone (taken down) — excluded without a model call. */
  offline?: boolean
  /** Decided by the cheap Haiku screen alone (excluded or scored below the re-rank threshold). */
  screened?: boolean
}

export interface ScanJob {
  key: string
  title: string
  company: string
  locations: string[]
  url: string
  source: ScanSource
  sourceId: string
  postedAt: string
  description?: string
  origin?: { source: string; id: string }
  fit: Fit
  selected: boolean
  preferred: boolean
  rank?: RankResult
  rankError?: string
  /** ISO time this job's rank was set (used to tell new exclusions from already-mailed ones). */
  rankedAt?: string
  /** ISO time this job went out in a push mail (as a result or as an excluded line). */
  pushedAt?: string
}

export interface SourceStatusEntry {
  source: ScanSource
  status: 'ok' | 'blocked' | 'error'
  count: number
  error?: string
  /** Extra info for the badge tooltip, e.g. "via Apify · 37 results · ≈$0.07". */
  note?: string
}

export type RunningPhase = 'scanning' | 'ranking' | 'pushing'
export type Phase = 'idle' | 'scanning' | 'scanned' | 'ranking' | 'ranked' | 'pushing' | 'pushed' | 'interrupted'

export interface ScanState {
  batchId: string | null
  scannedAt: string | null
  phase: Phase
  progress: { done: number; total: number; label: string } | null
  sources: SourceStatusEntry[]
  jobs: ScanJob[]
  pushedAt: string | null
  error: string | null
  /** Scan window (days) of the last scan; the panel's selector starts from it. */
  scanDays: number
  /** Exact 'posted after' cutoff of the last scan (ISO), or null for a preset window. */
  scanSince: string | null
  /** Only on currentState()'s copy: the running phase a dead run left on disk. Never persisted. */
  interruptedFrom?: RunningPhase
}

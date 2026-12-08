import fs from 'node:fs'
import path from 'node:path'
import { HAIKU_MODEL, OPUS_MODEL, type TokenUsage } from '../resume/llm'

/** USD per million tokens (cache write = 5-minute TTL, 1.25x input). */
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  [OPUS_MODEL]: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  [HAIKU_MODEL]: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
}

export function costOf(u: TokenUsage, model: string = OPUS_MODEL): number {
  const p = PRICES[model] ?? PRICES[OPUS_MODEL]
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1_000_000
}

/** triage: title triage; screen: Haiku first-pass rank; rank: Opus rank. */
export type UsageKind = 'triage' | 'screen' | 'rank'
interface Bucket extends TokenUsage {
  calls: number
  /** Accumulated USD at each call's own model price (older ledgers lack it: priced as Opus). */
  cost?: number
}
/** Per month ("YYYY-MM") and kind. */
export type UsageLedger = Record<string, Partial<Record<UsageKind, Bucket>>>

const file = (root: string) => path.join(root, 'job-scan', 'usage.json')
const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const empty = (): Bucket => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 })
const bucketCost = (b: Bucket) => b.cost ?? costOf(b)

export function readUsage(root: string): UsageLedger {
  try {
    return JSON.parse(fs.readFileSync(file(root), 'utf8')) as UsageLedger
  } catch {
    return {}
  }
}

/** Add one call's usage (synchronous read-modify-write, so concurrent rank tasks cannot interleave). */
export function addUsage(root: string, kind: UsageKind, u: TokenUsage, now: Date, model: string = OPUS_MODEL): void {
  const ledger = readUsage(root)
  const month = (ledger[monthOf(now)] ??= {})
  const b = (month[kind] ??= empty())
  const before = bucketCost(b)
  b.calls++
  b.input += u.input
  b.output += u.output
  b.cacheRead += u.cacheRead
  b.cacheWrite += u.cacheWrite
  b.cost = before + costOf(u, model)
  fs.mkdirSync(path.dirname(file(root)), { recursive: true })
  const tmp = `${file(root)}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(ledger))
  fs.renameSync(tmp, file(root))
}

export interface UsageSummary {
  month: string
  triage: { calls: number; cost: number }
  /** Haiku first pass: one call per ranked job. */
  screen: { calls: number; cost: number }
  /** Opus re-rank of the promising jobs; `jobs` and `avg` cover both stages. */
  rank: { calls: number; cost: number; jobs: number; avg: number }
  total: number
  /** Share of input tokens served from the prompt cache. */
  cacheHitRate: number
}

export function usageSummary(ledger: UsageLedger, now: Date): UsageSummary {
  const month = monthOf(now)
  const t = ledger[month]?.triage ?? empty()
  const s = ledger[month]?.screen ?? empty()
  const r = ledger[month]?.rank ?? empty()
  const [tc, sc, rc] = [bucketCost(t), bucketCost(s), bucketCost(r)]
  const jobs = s.calls || r.calls
  const all = [t, s, r]
  const inputs = all.reduce((n, b) => n + b.input + b.cacheRead + b.cacheWrite, 0)
  return {
    month,
    triage: { calls: t.calls, cost: tc },
    screen: { calls: s.calls, cost: sc },
    rank: { calls: r.calls, cost: rc, jobs, avg: jobs ? (sc + rc) / jobs : 0 },
    total: tc + sc + rc,
    cacheHitRate: inputs ? all.reduce((n, b) => n + b.cacheRead, 0) / inputs : 0,
  }
}

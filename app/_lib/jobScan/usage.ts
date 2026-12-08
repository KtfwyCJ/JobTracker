import fs from 'node:fs'
import path from 'node:path'
import type { TokenUsage } from '../resume/llm'

/** Claude Opus 5.5 list prices, USD per million tokens (cache write = 5-minute TTL, 1.25x input). */
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }

export function costOf(u: TokenUsage): number {
  return (u.input * PRICE.input + u.output * PRICE.output + u.cacheRead * PRICE.cacheRead + u.cacheWrite * PRICE.cacheWrite) / 1_000_000
}

export type UsageKind = 'triage' | 'rank'
interface Bucket extends TokenUsage {
  calls: number
}
/** Per month ("YYYY-MM") and kind. */
export type UsageLedger = Record<string, Partial<Record<UsageKind, Bucket>>>

const file = (root: string) => path.join(root, 'job-scan', 'usage.json')
const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const empty = (): Bucket => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })

export function readUsage(root: string): UsageLedger {
  try {
    return JSON.parse(fs.readFileSync(file(root), 'utf8')) as UsageLedger
  } catch {
    return {}
  }
}

/** Add one call's usage (synchronous read-modify-write, so concurrent rank tasks cannot interleave). */
export function addUsage(root: string, kind: UsageKind, u: TokenUsage, now: Date): void {
  const ledger = readUsage(root)
  const month = (ledger[monthOf(now)] ??= {})
  const b = (month[kind] ??= empty())
  b.calls++
  b.input += u.input
  b.output += u.output
  b.cacheRead += u.cacheRead
  b.cacheWrite += u.cacheWrite
  fs.mkdirSync(path.dirname(file(root)), { recursive: true })
  const tmp = `${file(root)}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(ledger))
  fs.renameSync(tmp, file(root))
}

export interface UsageSummary {
  month: string
  triage: { calls: number; cost: number }
  rank: { calls: number; cost: number; avg: number }
  total: number
  /** Share of input tokens served from the prompt cache. */
  cacheHitRate: number
}

export function usageSummary(ledger: UsageLedger, now: Date): UsageSummary {
  const month = monthOf(now)
  const t = ledger[month]?.triage ?? empty()
  const r = ledger[month]?.rank ?? empty()
  const tc = costOf(t)
  const rc = costOf(r)
  const inputs = t.input + r.input + t.cacheRead + r.cacheRead + t.cacheWrite + r.cacheWrite
  return {
    month,
    triage: { calls: t.calls, cost: tc },
    rank: { calls: r.calls, cost: rc, avg: r.calls ? rc / r.calls : 0 },
    total: tc + rc,
    cacheHitRate: inputs ? (t.cacheRead + r.cacheRead) / inputs : 0,
  }
}

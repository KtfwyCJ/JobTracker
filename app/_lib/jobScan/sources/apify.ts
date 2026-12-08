import type { ScanConfig } from '../config'
import { errMessage, type Fetch } from './shared'

/** Apify is paid per result: only the first few queries are sent, each capped. */
export const APIFY_QUERY_COUNT = 5
export const APIFY_MAX_PER_QUERY = 20
const RUN_TIMEOUT_SEC = 240

export type ApifyRun = { status: 'ok'; items: unknown[]; error?: undefined } | { status: 'error'; error: string; items?: undefined }

/** Run an Apify actor synchronously and return its dataset items. */
export async function runApifyActor(actor: string, input: object, token: string, f: Fetch): Promise<ApifyRun> {
  try {
    const res = await f(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?timeout=${RUN_TIMEOUT_SEC}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout((RUN_TIMEOUT_SEC + 30) * 1000),
    })
    if (res.status === 402) return { status: 'error', error: 'Apify monthly usage limit reached' }
    if (res.status === 401 || res.status === 403) return { status: 'error', error: 'Apify rejected the token (APIFY_TOKEN)' }
    if (!res.ok) return { status: 'error', error: `Apify HTTP ${res.status}` }
    const items = (await res.json()) as unknown
    return Array.isArray(items) ? { status: 'ok', items } : { status: 'error', error: 'Apify returned no item list' }
  } catch (e) {
    return { status: 'error', error: errMessage(e) }
  }
}

const UNIT_MS: Record<string, number> = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 }

/** "3 hours ago" / "1 day ago" / "just now" → ISO time relative to `now`; null if not understood. */
export function relativeAgo(text: string, now: Date): string | null {
  if (/just now|moments? ago/i.test(text)) return now.toISOString()
  const m = text.match(/(\d+)\s*(minute|hour|day|week|month)s?\s+ago/i)
  return m ? new Date(now.getTime() - Number(m[1]) * UNIT_MS[m[2].toLowerCase()]).toISOString() : null
}

/** Exact "posted after" cutoff for a scan. */
export function scanCutoff(cfg: ScanConfig, now = Date.now()): number {
  return cfg.since ? Date.parse(cfg.since) : now - cfg.days * 86_400_000
}

export const usd = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`

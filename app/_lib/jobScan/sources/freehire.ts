import type { ScanConfig } from '../config'
import type { RawScanJob } from '../types'
import { pLimit } from '../limit'
import { fetchGreenhouseFirstPublished } from '../jd'
import { errMessage, FETCH_TIMEOUT_MS, HttpError, isoOrEmpty, summarize, type Fetch, type SourceResult } from './shared'

interface FreehireJob {
  public_slug?: string
  url?: string
  apply_url?: string
  title?: string
  company?: string
  location?: string
  description?: string
  posted_at?: string
  /** The board freehire took the job from ('greenhouse', 'linkedin', 'adzuna', …) and its id there. */
  source?: string
  external_id?: string
}

export async function searchFreehire(cfg: ScanConfig, f: Fetch = fetch): Promise<SourceResult> {
  const base = process.env.FREEHIRE_API_URL ?? 'https://freehire.me'
  const jobs: RawScanJob[] = []
  let okCount = 0
  let blocked = false
  let lastError = ''
  const limit = pLimit(4)

  await Promise.all(
    cfg.queries.map((q) =>
      limit(async () => {
        try {
          const params = new URLSearchParams({
            q,
            limit: '50',
            offset: '0',
            semantic_ratio: '0',
            include_description: 'true',
            description_format: 'text',
            posted_within_days: String(cfg.days),
            countries: 'DE',
          })
          params.append('countries', 'LU')
          const res = await f(`${base}/api/v1/agent/jobs/search?${params}`, {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          })
          if (!res.ok) {
            if (res.status === 403 || res.status === 429) blocked = true
            throw new HttpError(res.status)
          }
          const json = (await res.json()) as { data?: FreehireJob[] }
          okCount++
          for (const j of json.data ?? []) {
            if (!j.public_slug || !j.title) continue
            jobs.push({
              source: 'freehire',
              sourceId: j.public_slug,
              title: j.title,
              company: j.company ?? '',
              location: j.location ?? '',
              // the live API leaves `url` empty for aggregated jobs; apply_url redirects to the posting
              url: j.url || j.apply_url || '',
              postedAt: isoOrEmpty(j.posted_at),
              ...(j.description ? { description: j.description } : {}),
              ...(j.source && j.external_id ? { origin: { source: j.source, id: j.external_id } } : {}),
            })
          }
        } catch (e) {
          lastError = errMessage(e)
        }
      })
    )
  )
  return summarize('freehire', jobs, okCount, blocked, lastError)
}

/**
 * freehire dates Greenhouse jobs by their last update (sampled: 30-81 days late). For freehire jobs
 * that came from Greenhouse, read first_published from the Greenhouse API: drop jobs posted before
 * `cutoff`; if it cannot be read, keep the job as undated. Other freehire jobs are left as they are.
 */
export async function verifyFreehire<
  T extends { source: string; postedAt: string; origin?: { source: string; id: string } },
>(jobs: T[], f: Fetch, cutoff: number, onProgress?: (done: number, total: number) => void): Promise<T[]> {
  const isGh = (j: T) => j.source === 'freehire' && j.origin?.source === 'greenhouse' && j.origin.id.includes(':')
  const targets = jobs.filter(isGh)
  const limit = pLimit(4)
  const verdict = new Map<T, T | null>()
  let done = 0
  await Promise.all(
    targets.map((j) =>
      limit(async () => {
        const [board, id] = j.origin!.id.split(':')
        const first = await fetchGreenhouseFirstPublished(board, id, f)
        const t = first ? Date.parse(first) : NaN
        if (Number.isNaN(t)) verdict.set(j, { ...j, postedAt: '' })
        else if (t < cutoff) verdict.set(j, null)
        else verdict.set(j, { ...j, postedAt: new Date(t).toISOString() })
        onProgress?.(++done, targets.length)
      }),
    ),
  )
  return jobs.flatMap((j) => {
    if (!isGh(j)) return [j]
    const v = verdict.get(j)
    return v ? [v] : []
  })
}

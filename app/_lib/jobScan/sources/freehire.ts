import type { ScanConfig } from '../config'
import type { RawScanJob } from '../types'
import { pLimit } from '../limit'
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

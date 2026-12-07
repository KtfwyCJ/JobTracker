import { BROWSER_UA, parseLinkedInHTML } from '../../jobSearch'
import type { ScanConfig } from '../config'
import type { RawScanJob } from '../types'
import { pLimit } from '../limit'
import { errMessage, FETCH_TIMEOUT_MS, HttpError, summarize, type Fetch, type SourceResult } from './shared'

const SEARCH_URL = 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search'

export async function searchLinkedIn(cfg: ScanConfig, f: Fetch = fetch): Promise<SourceResult> {
  // Nationwide gets two pages, each preferred city and Luxembourg one: ~11 x (2 + 7 + 1) requests.
  const targets: Array<{ location: string; start: number }> = [
    { location: cfg.nationwideLocation, start: 0 },
    { location: cfg.nationwideLocation, start: 25 },
    ...cfg.preferredLocations.map((l) => ({ location: `${l}, Germany`, start: 0 })),
    { location: 'Luxembourg', start: 0 },
  ]
  const requests = cfg.queries.flatMap((q) => targets.map((t) => ({ q, ...t })))

  const byId = new Map<string, RawScanJob>()
  let okCount = 0
  let blocked = false
  let lastError = ''

  const run = async (r: { q: string; location: string; start: number }) => {
    if (blocked) return
    try {
      const params = new URLSearchParams({
        keywords: r.q,
        location: r.location,
        f_TPR: `r${cfg.since ? Math.max(60, Math.ceil((Date.now() - Date.parse(cfg.since)) / 1000)) : Math.round(cfg.days * 86400)}`,
        start: String(r.start),
      })
      const res = await f(`${SEARCH_URL}?${params}`, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (res.status === 429) {
        blocked = true
        throw new HttpError(429)
      }
      if (!res.ok) throw new HttpError(res.status)
      okCount++
      for (const p of parseLinkedInHTML(await res.text())) {
        const sourceId = p.id.match(/^li-(\d+)$/)?.[1]
        if (!sourceId || byId.has(sourceId)) continue
        byId.set(sourceId, {
          source: 'linkedin',
          sourceId,
          title: p.title,
          company: p.company,
          location: p.location,
          url: p.url,
          postedAt: p.postedAt,
        })
      }
    } catch (e) {
      lastError = errMessage(e)
    }
  }

  // First request runs alone so an immediate 429 stops everything else.
  if (requests.length) await run(requests[0])
  const limit = pLimit(4)
  await Promise.all(requests.slice(1).map((r) => limit(() => run(r))))

  const jobs = [...byId.values()]
  // Rate-limited part-way: keep what we got, but don't let it look like a full result.
  if (blocked && okCount > 0) {
    return { jobs, status: { source: 'linkedin', status: 'blocked', count: jobs.length, error: 'Some requests were rate-limited' } }
  }
  return summarize('linkedin', jobs, okCount, blocked, lastError)
}

import { BROWSER_UA, parseLinkedInHTML } from '../../jobSearch'
import type { ScanConfig } from '../config'
import { fetchLinkedInDetail } from '../jd'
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

/**
 * For LinkedIn candidates only, open each job page one at a time: drop reposts and keep the JD.
 * LinkedIn rate-limits hard, so requests are spaced out and verification stops at the first
 * 403/429; jobs not checked (or whose page could not be read) are kept and checked again at rank time.
 */
/** LinkedIn job id of a LinkedIn job, or of an aggregator job that came from LinkedIn. */
function linkedInId(j: { source: string; sourceId: string; origin?: { source: string; id: string } }): string | null {
  if (j.source === 'linkedin') return j.sourceId
  return j.origin?.source === 'linkedin' && j.origin.id ? j.origin.id : null
}

export async function verifyLinkedIn<
  T extends { source: string; sourceId: string; description?: string; origin?: { source: string; id: string } },
>(
  jobs: T[],
  f: Fetch,
  opts: { delayMs?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<T[]> {
  const delayMs = opts.delayMs ?? 400
  const total = jobs.filter((j) => linkedInId(j) !== null).length
  const out: T[] = []
  let blocked = false
  let done = 0
  for (const j of jobs) {
    const id = linkedInId(j)
    if (id === null || blocked) {
      out.push(j)
      continue
    }
    if (done > 0 && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
    const d = await fetchLinkedInDetail(id, f)
    opts.onProgress?.(++done, total)
    if (d.status === 'blocked') blocked = true
    if (d.status !== 'ok') out.push(j)
    else if (!d.reposted) out.push(d.text ? { ...j, description: d.text } : j)
  }
  return out
}

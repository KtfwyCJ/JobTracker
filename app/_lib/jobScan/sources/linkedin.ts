import { BROWSER_UA, parseLinkedInHTML } from '../../jobSearch'
import type { ScanConfig } from '../config'
import { fetchLinkedInDetail } from '../jd'
import type { RawScanJob } from '../types'
import { pLimit } from '../limit'
import { isTargetLocation } from '../targetLocation'
import { APIFY_MAX_PER_QUERY, APIFY_QUERY_COUNT, relativeAgo, runApifyActor, scanCutoff, usd } from './apify'
import { errMessage, FETCH_TIMEOUT_MS, HttpError, summarize, type Fetch, type SourceResult } from './shared'

const SEARCH_URL = 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search'

/**
 * LinkedIn: the free guest API first; if it is rate-limited and returned nothing, fall back to the
 * paid Apify actor (when APIFY_TOKEN is set).
 */
export async function searchLinkedIn(
  cfg: ScanConfig,
  f: Fetch = fetch,
  opts: { apifyToken?: string } = { apifyToken: process.env.APIFY_TOKEN },
): Promise<SourceResult> {
  const guest = await searchLinkedInGuest(cfg, f)
  if (guest.status.status !== 'blocked' || guest.jobs.length > 0 || !opts.apifyToken) return guest
  return searchLinkedInApify(cfg, f, opts.apifyToken)
}

const APIFY_ACTOR = 'curious_coder~linkedin-jobs-scraper'
// curious_coder/linkedin-jobs-scraper on the Apify free plan: $0.002 per result, $0.00005 per start.
const PRICE_ITEM = 0.002
const PRICE_START = 0.00005

interface ApifyLinkedInItem {
  id?: string | number
  title?: string
  companyName?: string
  location?: string
  link?: string
  postedAt?: string
  postedAtRelative?: string
  descriptionText?: string
}

async function searchLinkedInApify(cfg: ScanConfig, f: Fetch, token: string): Promise<SourceResult> {
  const now = new Date()
  const cutoff = scanCutoff(cfg, now.getTime())
  const windowHours = (now.getTime() - cutoff) / 3_600_000
  const datePosted = windowHours <= 24 ? 'past24Hours' : windowHours <= 24 * 7 ? 'pastWeek' : 'pastMonth'
  const jobs: RawScanJob[] = []
  const seen = new Set<string>()
  const limit = pLimit(2)
  let runs = 0
  let charged = 0
  let lastError = ''
  await Promise.all(
    cfg.queries.slice(0, APIFY_QUERY_COUNT).map((keywords) =>
      limit(async () => {
        const run = await runApifyActor(
          APIFY_ACTOR,
          { keywords, location: cfg.nationwideLocation, datePosted, limitPerSource: APIFY_MAX_PER_QUERY, scrapeCompany: false },
          token,
          f,
        )
        if (run.status === 'error') {
          lastError = run.error
          return
        }
        runs++
        charged += run.items.length
        for (const it of run.items as ApifyLinkedInItem[]) {
          const id = it.id === undefined ? '' : String(it.id)
          if (!id || !it.title || seen.has(id)) continue
          const postedAt =
            relativeAgo(it.postedAtRelative ?? '', now) ?? (it.postedAt && !Number.isNaN(Date.parse(it.postedAt)) ? new Date(it.postedAt).toISOString() : '')
          if (postedAt && Date.parse(postedAt) < cutoff) continue
          const location = it.location ?? ''
          if (!isTargetLocation(location)) continue
          seen.add(id)
          jobs.push({
            source: 'linkedin',
            sourceId: id,
            title: it.title,
            company: it.companyName ?? '',
            location,
            url: (it.link ?? '').split('?')[0],
            postedAt,
            ...(it.descriptionText ? { description: it.descriptionText } : {}),
          })
        }
      }),
    ),
  )
  if (runs === 0) {
    return { jobs, status: { source: 'linkedin', status: 'blocked', count: 0, error: `Rate-limited; Apify fallback failed: ${lastError}` } }
  }
  const cost = runs * PRICE_START + charged * PRICE_ITEM
  return {
    jobs,
    status: { source: 'linkedin', status: 'ok', count: jobs.length, note: `via Apify (free API rate-limited) · ${charged} results · ≈${usd(cost)}` },
  }
}

async function searchLinkedInGuest(cfg: ScanConfig, f: Fetch): Promise<SourceResult> {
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
export function linkedInId(j: { source: string; sourceId: string; origin?: { source: string; id: string } }): string | null {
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

/** A LinkedIn job's JD via the Apify actor bebity/linkedin-jobs-scraper (job URL input), ~$0.0015 per job. */
export async function fetchLinkedInJdViaApify(jobId: string, f: Fetch, token: string): Promise<string | null> {
  const run = await runApifyActor(
    'bebity~linkedin-jobs-scraper',
    { startUrls: [{ url: `https://www.linkedin.com/jobs/view/${jobId}/` }], maxRowsPerUrl: 1 },
    token,
    f,
  )
  if (run.status === 'error') return null
  const item = (run.items as { description?: string }[])[0]
  const text = item?.description?.trim() ?? ''
  return text.length >= 200 ? text : null
}

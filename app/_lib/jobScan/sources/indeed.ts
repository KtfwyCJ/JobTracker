import type { ScanConfig } from '../config'
import { isTargetLocation } from '../targetLocation'
import type { RawScanJob } from '../types'
import { pLimit } from '../limit'
import { APIFY_MAX_PER_QUERY, APIFY_QUERY_COUNT, runApifyActor, scanCutoff, usd } from './apify'
import type { Fetch, SourceResult } from './shared'

const ACTOR = 'curious_coder~indeed-scraper'
// curious_coder/indeed-scraper: $0.0001 per result and per run start.
const PRICE_ITEM = 0.0001
const PRICE_START = 0.0001

interface IndeedItem {
  id?: string
  title?: string
  companyDetails?: { name?: string }
  formattedLocation?: string
  pubDate?: number
  jobDescription?: string
  isRepost?: boolean
  expired?: boolean
  language?: string
}

const postedWithin = (days: number) => (days <= 1 ? '1' : days <= 3 ? '3' : days <= 7 ? '7' : '14')

/**
 * Indeed blocks direct requests (captcha), so it is read through an Apify actor. Reposted, expired
 * and German-language ads are dropped here, using the actor's own flags.
 */
export async function searchIndeed(
  cfg: ScanConfig,
  f: Fetch = fetch,
  opts: { apifyToken?: string } = { apifyToken: process.env.APIFY_TOKEN },
): Promise<SourceResult> {
  const token = opts.apifyToken
  if (!token) return { jobs: [], status: { source: 'indeed', status: 'error', count: 0, error: 'APIFY_TOKEN is not set' } }
  const cutoff = scanCutoff(cfg)
  const jobs: RawScanJob[] = []
  const seen = new Set<string>()
  const limit = pLimit(2)
  let runs = 0
  let charged = 0
  let lastError = ''
  await Promise.all(
    cfg.queries.slice(0, APIFY_QUERY_COUNT).map((query) =>
      limit(async () => {
        const run = await runApifyActor(
          ACTOR,
          { country: 'de', query, postedWithinDays: postedWithin(cfg.days), count: APIFY_MAX_PER_QUERY },
          token,
          f,
        )
        if (run.status === 'error') {
          lastError = run.error
          return
        }
        runs++
        charged += run.items.length
        for (const it of run.items as IndeedItem[]) {
          if (!it.id || !it.title || seen.has(it.id) || it.isRepost || it.expired || it.language === 'de') continue
          const posted = typeof it.pubDate === 'number' ? it.pubDate : NaN
          // pubDate is day-granular (midnight): drop only when that whole day is before the cutoff.
          if (!Number.isNaN(posted) && posted + 86_400_000 <= cutoff) continue
          const location = it.formattedLocation ? `${it.formattedLocation}, Germany` : 'Germany'
          if (!isTargetLocation(location)) continue
          seen.add(it.id)
          jobs.push({
            source: 'indeed',
            sourceId: it.id,
            title: it.title,
            company: it.companyDetails?.name ?? '',
            location,
            url: `https://de.indeed.com/viewjob?jk=${it.id}`,
            postedAt: Number.isNaN(posted) ? '' : new Date(posted).toISOString(),
            ...(it.jobDescription ? { description: it.jobDescription } : {}),
          })
        }
      }),
    ),
  )
  if (runs === 0) return { jobs, status: { source: 'indeed', status: 'error', count: 0, error: lastError || 'no response' } }
  const cost = runs * PRICE_START + charged * PRICE_ITEM
  return { jobs, status: { source: 'indeed', status: 'ok', count: jobs.length, note: `via Apify · ${charged} results · ≈${usd(cost)}` } }
}

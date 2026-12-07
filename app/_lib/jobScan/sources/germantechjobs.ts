import type { ScanConfig } from '../config'
import { fetchGermanTechJobsPage } from '../jd'
import { pLimit } from '../limit'
import { isTargetLocation } from '../targetLocation'
import type { RawScanJob } from '../types'
import { errMessage, FETCH_TIMEOUT_MS, HttpError, isoOrEmpty, summarize, type Fetch, type SourceResult } from './shared'

interface GtjJob {
  _id?: string
  jobUrl?: string
  name?: string
  company?: string
  isPaused?: boolean
  activeFrom?: string
  actualCity?: string
  cityCategory?: string
  postalCode?: string
  /** Language the listing is written in ('German' for ~97% of the feed). */
  language?: string
}

/**
 * The feed has no country field. German postcodes are exactly 5 digits; the Swiss/Austrian/
 * Polish entries in the feed have 4-digit or foreign-format codes (cityCategory is only the
 * nearest German hub, so it cannot be trusted). Anything else gets no country and is dropped.
 */
function germanLocation(j: GtjJob): string {
  if (!/^\d{5}$/.test((j.postalCode ?? '').trim())) return ''
  const city = (j.actualCity || j.cityCategory || '').trim()
  return city ? `${city}, Germany` : ''
}

export async function searchGermanTechJobs(cfg: ScanConfig, f: Fetch = fetch): Promise<SourceResult> {
  const jobs: RawScanJob[] = []
  const cutoff = Date.now() - cfg.days * 86400_000
  try {
    const res = await f('https://germantechjobs.de/api/jobsLight', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!res.ok) {
      return summarize('germantechjobs', jobs, 0, res.status === 403 || res.status === 429, new HttpError(res.status).message)
    }
    const rows = (await res.json()) as GtjJob[]
    for (const j of Array.isArray(rows) ? rows : []) {
      if (!j._id || !j.jobUrl || !j.name || j.isPaused === true) continue
      if (j.language === 'German') continue
      const posted = Date.parse(j.activeFrom ?? '')
      if (Number.isNaN(posted) || posted < cutoff) continue
      const location = germanLocation(j)
      if (!isTargetLocation(location)) continue
      jobs.push({
        source: 'germantechjobs',
        sourceId: j._id,
        title: j.name,
        company: j.company ?? '',
        location,
        url: `https://germantechjobs.de/jobs/${j.jobUrl}`,
        postedAt: isoOrEmpty(j.activeFrom),
      })
    }
    return summarize('germantechjobs', jobs, 1, false, '')
  } catch (e) {
    return summarize('germantechjobs', jobs, 0, false, errMessage(e))
  }
}

const VERIFY_CONCURRENCY = 4

/**
 * The feed's activeFrom is a periodic re-activation date, so old jobs look new. For GTJ jobs only,
 * open the job page: use its real createdAt as postedAt (dropping jobs created before `cutoff`),
 * drop jobs that have been taken down, and keep the JD for ranking. A page that cannot be read
 * keeps the job with an unknown date rather than trusting the refresh date.
 */
export async function verifyGermanTechJobs<T extends { source: string; url: string; postedAt: string; description?: string }>(
  jobs: T[],
  f: Fetch,
  cutoff: number,
  onProgress?: (done: number, total: number) => void,
): Promise<T[]> {
  const targets = jobs.filter((j) => j.source === 'germantechjobs')
  const limit = pLimit(VERIFY_CONCURRENCY)
  const verdict = new Map<T, T | null>()
  let done = 0
  await Promise.all(
    targets.map((j) =>
      limit(async () => {
        const page = await fetchGermanTechJobsPage(j.url, f)
        if (!page) verdict.set(j, { ...j, postedAt: '' })
        else if (page.offline) verdict.set(j, null)
        else if (page.createdAt && Date.parse(page.createdAt) < cutoff) verdict.set(j, null)
        else verdict.set(j, { ...j, postedAt: page.createdAt, ...(page.text ? { description: page.text } : {}) })
        onProgress?.(++done, targets.length)
      }),
    ),
  )
  return jobs.flatMap((j) => {
    if (j.source !== 'germantechjobs') return [j]
    const v = verdict.get(j)
    return v ? [v] : []
  })
}

import type { ScanConfig } from '../config'
import { fetchOriginalPostedDate } from '../jd'
import { pLimit } from '../limit'
import { isTargetLocation } from '../targetLocation'
import type { RawScanJob } from '../types'
import { errMessage, FETCH_TIMEOUT_MS, HttpError, isoOrEmpty, summarize, type Fetch, type SourceResult } from './shared'

interface ArbeitnowJob {
  slug?: string
  company_name?: string
  title?: string
  description?: string
  remote?: boolean
  url?: string
  location?: string
  created_at?: number
}

export async function searchArbeitnow(cfg: ScanConfig, f: Fetch = fetch): Promise<SourceResult> {
  const jobs: RawScanJob[] = []
  const cutoff = Date.now() / 1000 - cfg.days * 86400
  let okCount = 0
  let lastError = ''
  let blocked = false
  let pageSize = 0

  for (let page = 1; page <= 3; page++) {
    try {
      const res = await f(`https://www.arbeitnow.com/api/job-board-api?page=${page}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (!res.ok) {
        if (res.status === 403 || res.status === 429) blocked = true
        throw new HttpError(res.status)
      }
      const json = (await res.json()) as {
        data?: ArbeitnowJob[]
        links?: { next?: string | null }
        meta?: { per_page?: number }
      }
      okCount++
      const rows = json.data ?? []
      for (const j of rows) {
        if (!j.slug || !j.title || typeof j.created_at !== 'number' || j.created_at < cutoff) continue
        const location = j.location ?? ''
        if (!isTargetLocation(location)) continue
        jobs.push({
          source: 'arbeitnow',
          sourceId: j.slug,
          title: j.title,
          company: j.company_name ?? '',
          location,
          url: j.url ?? '',
          postedAt: isoOrEmpty(j.created_at * 1000),
          ...(j.description ? { description: j.description } : {}),
        })
      }
      pageSize = json.meta?.per_page ?? (pageSize || rows.length)
      if (!json.links?.next || rows.length < pageSize) break
    } catch (e) {
      lastError = errMessage(e)
      break
    }
  }
  return summarize('arbeitnow', jobs, okCount, blocked, lastError)
}

/**
 * Arbeitnow's created_at is when it picked a job up, often weeks after the employer posted it.
 * For Arbeitnow candidates only, read the real date from the employer's posting (via the apply
 * link): drop jobs posted before `cutoff`; a job whose date cannot be found is kept as undated.
 */
export async function verifyArbeitnow<T extends { source: string; url: string; postedAt: string }>(
  jobs: T[],
  f: Fetch,
  cutoff: number,
  onProgress?: (done: number, total: number) => void,
): Promise<T[]> {
  const targets = jobs.filter((j) => j.source === 'arbeitnow')
  const limit = pLimit(4)
  const verdict = new Map<T, T | null>()
  let done = 0
  await Promise.all(
    targets.map((j) =>
      limit(async () => {
        const posted = await fetchOriginalPostedDate(`${j.url.replace(/\/+$/, '')}/apply`, f)
        const t = posted ? Date.parse(posted) : NaN
        if (Number.isNaN(t)) verdict.set(j, { ...j, postedAt: '' })
        else if (t < cutoff) verdict.set(j, null)
        else verdict.set(j, { ...j, postedAt: new Date(t).toISOString() })
        onProgress?.(++done, targets.length)
      }),
    ),
  )
  return jobs.flatMap((j) => {
    if (j.source !== 'arbeitnow') return [j]
    const v = verdict.get(j)
    return v ? [v] : []
  })
}

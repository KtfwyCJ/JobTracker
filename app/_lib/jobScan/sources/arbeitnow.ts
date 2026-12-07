import { locationMatchesCountry } from '../../location'
import type { ScanConfig } from '../config'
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
        if (j.remote && !location.trim()) continue
        if (!locationMatchesCountry(location, 'Germany')) continue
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

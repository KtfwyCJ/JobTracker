import type { ScanConfig } from '../config'
import { htmlToText } from '../jd'
import { pLimit } from '../limit'
import { isTargetLocation } from '../targetLocation'
import type { RawScanJob } from '../types'
import { errMessage, FETCH_TIMEOUT_MS, HttpError, isoOrEmpty, summarize, type Fetch, type SourceResult } from './shared'

interface WorkableJob {
  id?: string
  title?: string
  description?: string
  requirementsSection?: string
  url?: string
  created?: string
  location?: { city?: string; countryName?: string }
  company?: { title?: string }
}

const LOCATIONS = ['Germany', 'Luxembourg']
const MAX_PAGES = 3

export async function searchWorkable(cfg: ScanConfig, f: Fetch = fetch): Promise<SourceResult> {
  const jobs: RawScanJob[] = []
  const seen = new Set<string>()
  const cutoff = Date.now() - cfg.days * 86400_000
  let okCount = 0
  let blocked = false
  let lastError = ''
  const limit = pLimit(4)

  const tasks = cfg.queries.flatMap((q) => LOCATIONS.map((loc) => ({ q, loc })))
  await Promise.all(
    tasks.map(({ q, loc }) =>
      limit(async () => {
        if (blocked) return // rate-limited: don't start queued requests
        let pageToken = ''
        for (let page = 0; page < MAX_PAGES; page++) {
          try {
            const params = new URLSearchParams({ query: q, location: loc })
            if (pageToken) params.set('pageToken', pageToken)
            const res = await f(`https://jobs.workable.com/api/v1/jobs?${params}`, {
              headers: { Accept: 'application/json' },
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            })
            if (!res.ok) {
              if (res.status === 403 || res.status === 429) blocked = true
              throw new HttpError(res.status)
            }
            const json = (await res.json()) as { jobs?: WorkableJob[]; nextPageToken?: string }
            okCount++
            for (const j of json.jobs ?? []) {
              if (!j.id || !j.title || seen.has(j.id)) continue
              const created = Date.parse(j.created ?? '')
              if (Number.isNaN(created) || created < cutoff) continue
              const location = [j.location?.city, j.location?.countryName].filter(Boolean).join(', ')
              if (!isTargetLocation(location)) continue
              seen.add(j.id)
              const description = htmlToText(`${j.description ?? ''}\n${j.requirementsSection ?? ''}`)
              jobs.push({
                source: 'workable',
                sourceId: j.id,
                title: j.title,
                company: j.company?.title ?? '',
                location,
                url: j.url ?? '',
                postedAt: isoOrEmpty(j.created),
                ...(description ? { description } : {}),
              })
            }
            if (!json.nextPageToken) break
            pageToken = json.nextPageToken
          } catch (e) {
            lastError = errMessage(e)
            break
          }
        }
      })
    )
  )
  return summarize('workable', jobs, okCount, blocked, lastError)
}

import type { ScanConfig } from '../config'
import type { RawScanJob } from '../types'
import { pLimit } from '../limit'
import { errMessage, FETCH_TIMEOUT_MS, HttpError, isoOrEmpty, summarize, type Fetch, type SourceResult } from './shared'

export const ARBEITSAGENTUR_BASE = 'https://rest.arbeitsagentur.de/jobboerse/jobsuche-service/pc/v4'
export const ARBEITSAGENTUR_HEADERS = { 'X-API-Key': 'jobboerse-jobsuche', Accept: 'application/json' }

interface AAItem {
  refnr?: string
  titel?: string
  arbeitgeber?: string
  arbeitsort?: { ort?: string }
  aktuelleVeroeffentlichungsdatum?: string
  externeUrl?: string
}

export async function searchArbeitsagentur(cfg: ScanConfig, f: Fetch = fetch): Promise<SourceResult> {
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
            was: q,
            veroeffentlichtseit: String(cfg.days),
            size: '100',
            page: '1',
            angebotsart: '1',
          })
          const res = await f(`${ARBEITSAGENTUR_BASE}/jobs?${params}`, {
            headers: ARBEITSAGENTUR_HEADERS,
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          })
          if (!res.ok) {
            if (res.status === 403 || res.status === 429) blocked = true
            throw new HttpError(res.status)
          }
          const json = (await res.json()) as { stellenangebote?: AAItem[] }
          okCount++
          for (const j of json.stellenangebote ?? []) {
            if (!j.refnr || !j.titel) continue
            jobs.push({
              source: 'arbeitsagentur',
              sourceId: j.refnr,
              title: j.titel,
              company: j.arbeitgeber ?? '',
              location: j.arbeitsort?.ort ?? '',
              url: j.externeUrl ?? `https://www.arbeitsagentur.de/jobsuche/jobdetail/${j.refnr}`,
              postedAt: isoOrEmpty(j.aktuelleVeroeffentlichungsdatum),
            })
          }
        } catch (e) {
          lastError = errMessage(e)
        }
      })
    )
  )
  return summarize('arbeitsagentur', jobs, okCount, blocked, lastError)
}

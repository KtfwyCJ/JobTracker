import { cachedCompanyAts } from '../../atsCache'
import { COMPANY_DIRECTORY, type CompanyDirectoryEntry } from '../../data/companies'
import type { JobPosting } from '../../jobSearch'
import { fetchAtsJobs, type AtsMapping } from '../../providers'
import type { ScanConfig } from '../config'
import { pLimit } from '../limit'
import { isTargetLocation } from '../targetLocation'
import type { RawScanJob } from '../types'
import { errMessage, summarize, type Fetch, type SourceResult } from './shared'

interface DirectoryDeps {
  entries?: CompanyDirectoryEntry[]
  mappingFor?: (entry: CompanyDirectoryEntry) => AtsMapping | null
  fetchAts?: typeof fetchAtsJobs
}

const CONCURRENCY = 4

/** Reads the ATS feeds of directory companies whose ATS is already cached (no detection, no network lookup). */
export async function searchDirectory(cfg: ScanConfig, _f: Fetch = fetch, deps: DirectoryDeps = {}): Promise<SourceResult> {
  const entries = deps.entries ?? COMPANY_DIRECTORY
  const mappingFor = deps.mappingFor ?? ((e: CompanyDirectoryEntry) => cachedCompanyAts(e.company))
  const fetchAts = deps.fetchAts ?? fetchAtsJobs
  const cutoff = Date.now() - cfg.days * 86400_000
  const limit = pLimit(CONCURRENCY)

  const jobs: RawScanJob[] = []
  let okCount = 0
  let lastError = ''

  await Promise.all(
    entries.map((entry) => {
      const mapping = mappingFor(entry)
      if (!mapping) return Promise.resolve()
      return limit(async () => {
        try {
          const postings: JobPosting[] = await fetchAts(mapping, entry.company)
          okCount++
          for (const p of postings) {
            if (p.postedAt) {
              const t = new Date(p.postedAt).getTime()
              if (!Number.isNaN(t) && t < cutoff) continue
            }
            if (!isTargetLocation(p.location)) continue
            jobs.push({
              source: 'directory',
              sourceId: p.id,
              title: p.title,
              company: p.company || entry.company,
              location: p.location,
              url: p.url,
              postedAt: p.postedAt || '',
            })
          }
        } catch (e) {
          lastError = `${entry.company}: ${errMessage(e)}`
        }
      })
    })
  )

  return summarize('directory', jobs, okCount, false, lastError)
}

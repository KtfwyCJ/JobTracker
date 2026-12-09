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
// The fetch param only keeps the SOURCES signature; ATS providers do their own requests.
export async function searchDirectory(cfg: ScanConfig, _f?: Fetch, deps: DirectoryDeps = {}): Promise<SourceResult> {
  const entries = deps.entries ?? COMPANY_DIRECTORY
  const mappingFor = deps.mappingFor ?? ((e: CompanyDirectoryEntry) => cachedCompanyAts(e.company))
  const fetchAts = deps.fetchAts ?? fetchAtsJobs
  const cutoff = Date.now() - cfg.days * 86400_000
  const limit = pLimit(CONCURRENCY)

  const jobs: RawScanJob[] = []
  let mapped = 0
  let failed = 0
  let lastError = ''

  await Promise.all(
    entries.map((entry) => {
      const mapping = mappingFor(entry)
      if (!mapping) return Promise.resolve()
      mapped++
      return limit(async () => {
        try {
          const postings: JobPosting[] = await fetchAts(mapping, entry.company, { strict: true })
          for (const p of postings) {
            if (p.postedAt) {
              const t = new Date(p.postedAt).getTime()
              if (!Number.isNaN(t) && t < cutoff) continue
            }
            if (!isTargetLocation(p.location, { strict: true })) continue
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
          failed++
          lastError = `${entry.company}: ${errMessage(e)}`
        }
      })
    })
  )

  if (mapped === 0) return summarize('directory', jobs, 0, false, 'no companies with a cached ATS mapping')
  const error = failed > 0 ? `${failed}/${mapped} companies failed (last: ${lastError})` : ''
  const result = summarize('directory', jobs, mapped - failed, false, error)
  // Companies on Workday, SuccessFactors or their own portal are not read: say how much is covered.
  const note = `${mapped} of ${entries.length} companies readable`
  return { ...result, status: { ...result.status, note, ...(error ? { error } : {}) } }
}

import type { JobPosting } from '../jobSearch'
import type { Provider } from './types'
import { assertOk, isoOrEmpty } from './shared'

const REGION_NAMES = new Intl.DisplayNames(['en'], { type: 'region' })

/** "de" → "Germany": a full name is unambiguous for location filters (a bare "lt" or "by" is not). */
function countryName(code: unknown): string {
  if (typeof code !== 'string' || !code) return ''
  try {
    return REGION_NAMES.of(code.toUpperCase()) ?? code
  } catch {
    return code
  }
}

const PAGE_SIZE = 100
// Large employers list hundreds of postings; 10 pages (1,000 postings) bounds the requests per company.
const MAX_PAGES = 10

async function fetchJobs(board: string, companyName: string): Promise<JobPosting[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const all: any[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetch(`https://api.smartrecruiters.com/v1/companies/${board}/postings?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`, {
      signal: AbortSignal.timeout(8000),
    })
    assertOk(res)
    const json = await res.json()
    const content = Array.isArray(json.content) ? json.content : []
    all.push(...content)
    const total = typeof json.totalFound === 'number' ? json.totalFound : 0
    if (content.length < PAGE_SIZE || all.length >= total) break
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return all.map((j: any): JobPosting => {
    const location = [j.location?.city, countryName(j.location?.country)].filter(Boolean).join(', ')
    return {
      id: `sr-${j.id}`,
      title: j.name ?? '',
      company: companyName,
      location,
      remote: !!j.location?.remote,
      jobTypes: [],
      tags: [],
      postedAt: isoOrEmpty(j.releasedDate),
      url: j.applyUrl ?? `https://jobs.smartrecruiters.com/${board}/${j.id}`,
      source: 'smartrecruiters',
    }
  })
}

const smartRecruitersProvider: Provider = {
  id: 'smartrecruiters',
  detectPattern: /careers\.smartrecruiters\.com\/([a-zA-Z0-9_-]+)/,
  fetchJobs,
}

export default smartRecruitersProvider

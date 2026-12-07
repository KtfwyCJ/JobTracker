import type { JobPosting } from '../jobSearch'
import type { Provider } from './types'
import { assertOk, isoOrEmpty } from './shared'

async function fetchJobs(board: string, companyName: string): Promise<JobPosting[]> {
  const res = await fetch(`https://api.smartrecruiters.com/v1/companies/${board}/postings`, {
    signal: AbortSignal.timeout(8000),
  })
  assertOk(res)
  const json = await res.json()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (Array.isArray(json.content) ? json.content : []).map((j: any): JobPosting => {
    const location = [j.location?.city, j.location?.country].filter(Boolean).join(', ')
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

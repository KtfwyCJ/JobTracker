import { BROWSER_UA, decodeEntities } from '../jobSearch'
import type { ScanJob } from './types'
import { ARBEITSAGENTUR_BASE, ARBEITSAGENTUR_HEADERS } from './sources/arbeitsagentur'
import { FETCH_TIMEOUT_MS, type Fetch } from './sources/shared'

const MIN_JD_CHARS = 200

export function htmlToText(html: string): string {
  const text = html
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<(ul|ol)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<\/(p|div|h[1-6]|ul|ol|li|tr|section)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  return decodeEntities(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{2,}(?=- )/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function findJobPosting(node: any): any | null {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = findJobPosting(n)
      if (hit) return hit
    }
    return null
  }
  const type = node['@type']
  if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) return node
  return findJobPosting(node['@graph'])
}

export function jsonLdDescription(html: string): string | null {
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  for (const m of html.matchAll(re)) {
    try {
      const posting = findJobPosting(JSON.parse(m[1]))
      const desc = posting?.description
      if (typeof desc !== 'string' || !desc.trim()) continue
      return htmlToText(/&lt;\w/.test(desc) ? decodeEntities(desc) : desc)
    } catch {
      /* try the next block */
    }
  }
  return null
}

const get = (f: Fetch, url: string, headers: Record<string, string> = {}) =>
  f(url, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/json', ...headers },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })

async function genericJd(url: string, f: Fetch): Promise<string | null> {
  if (!url) return null
  try {
    const res = await get(f, url)
    if (!res.ok) return null
    const body = await res.text()
    const text = jsonLdDescription(body) ?? htmlToText(body)
    return text.length >= MIN_JD_CHARS ? text : null
  } catch {
    return null
  }
}

async function linkedinJd(id: string, f: Fetch): Promise<string | null> {
  try {
    const res = await get(f, `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${id}`)
    if (!res.ok) return null
    const html = await res.text()
    const markup = html.match(/show-more-less-html__markup[^>]*>([\s\S]*?)<\/div>/)?.[1]
    if (!markup) return null
    const text = htmlToText(markup)
    return text.length >= MIN_JD_CHARS ? text : null
  } catch {
    return null
  }
}

async function arbeitsagenturJd(refnr: string, f: Fetch): Promise<string | null> {
  try {
    const id = Buffer.from(refnr).toString('base64')
    const res = await get(f, `${ARBEITSAGENTUR_BASE}/jobdetails/${id}`, ARBEITSAGENTUR_HEADERS)
    if (res.ok) {
      const json = (await res.json()) as { stellenangebotsBeschreibung?: string }
      const text = htmlToText(json.stellenangebotsBeschreibung ?? '')
      if (text.length >= MIN_JD_CHARS) return text
    }
  } catch {
    /* fall through to the generic fetch */
  }
  return null
}

export async function fetchJd(
  job: Pick<ScanJob, 'source' | 'sourceId' | 'url' | 'description'>,
  f: Fetch = fetch
): Promise<string | null> {
  if (job.source === 'linkedin') return linkedinJd(job.sourceId, f)
  if (job.source === 'arbeitsagentur') {
    return (await arbeitsagenturJd(job.sourceId, f)) ?? genericJd(job.url, f)
  }
  if (job.description) {
    if (job.source === 'freehire') return job.description
    const text = htmlToText(job.description)
    if (text.length >= MIN_JD_CHARS) return text
  }
  return genericJd(job.url, f)
}

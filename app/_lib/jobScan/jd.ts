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

/** True when LinkedIn's posted-time element says the job was reposted ("Reposted 3 days ago"). */
export function isLinkedInRepost(html: string): boolean {
  const posted = html.match(/posted-time-ago__text[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? ''
  return /\brepost/i.test(posted)
}

async function linkedinJd(id: string, f: Fetch): Promise<JdDetail> {
  try {
    const res = await get(f, `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${id}`)
    if (!res.ok) return { text: null, reposted: false }
    const html = await res.text()
    const reposted = isLinkedInRepost(html)
    const markup = html.match(/show-more-less-html__markup[^>]*>([\s\S]*?)<\/div>/)?.[1]
    if (!markup) return { text: null, reposted }
    const text = htmlToText(markup)
    return { text: text.length >= MIN_JD_CHARS ? text : null, reposted }
  } catch {
    return { text: null, reposted: false }
  }
}

/** GermanTechJobs pages are client-rendered; the job is embedded as `window.__detailedJob = {...}`. */
export function germanTechJobsDetail(html: string): string | null {
  const raw = html.match(/window\.__detailedJob\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/)?.[1]
  if (!raw) return null
  try {
    const d = JSON.parse(raw) as Record<string, unknown>
    const parts = ['description', 'responsibilitiesTextArea', 'requirementsMustTextArea']
      .map((k) => (typeof d[k] === 'string' ? htmlToText(d[k] as string) : ''))
      .filter(Boolean)
    const text = parts.join('\n\n')
    return text.length >= MIN_JD_CHARS ? text : null
  } catch {
    return null
  }
}

/** A taken-down GTJ job redirects to a category listing, whose __detailedJob is a string placeholder. */
const GTJ_PLACEHOLDER = /window\.__detailedJob\s*=\s*"/

async function germanTechJobsJd(url: string, f: Fetch): Promise<JdDetail> {
  const none: JdDetail = { text: null, reposted: false, offline: false }
  if (!url) return none
  try {
    const res = await get(f, url)
    if (!res.ok) return none
    const html = await res.text()
    if (GTJ_PLACEHOLDER.test(html)) return { ...none, offline: true }
    const embedded = germanTechJobsDetail(html)
    if (embedded !== null) return { ...none, text: embedded }
    const text = jsonLdDescription(html) ?? htmlToText(html)
    return { ...none, text: text.length >= MIN_JD_CHARS ? text : null }
  } catch {
    return none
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

export interface JdDetail {
  text: string | null
  /** LinkedIn only: the posting is marked "Reposted". */
  reposted: boolean
  /** GermanTechJobs only: the job page now redirects to a listing (taken down). */
  offline?: boolean
}

export async function fetchJdDetail(
  job: Pick<ScanJob, 'source' | 'sourceId' | 'url' | 'description'>,
  f: Fetch = fetch
): Promise<JdDetail> {
  if (job.source === 'linkedin') return linkedinJd(job.sourceId, f)
  const plain = (text: string | null): JdDetail => ({ text, reposted: false })
  if (job.source === 'arbeitsagentur') {
    return plain((await arbeitsagenturJd(job.sourceId, f)) ?? (await genericJd(job.url, f)))
  }
  if (job.source === 'germantechjobs') return germanTechJobsJd(job.url, f)
  if (job.description) {
    if (job.source === 'freehire') return plain(job.description)
    const text = htmlToText(job.description)
    if (text.length >= MIN_JD_CHARS) return plain(text)
  }
  return plain(await genericJd(job.url, f))
}

export async function fetchJd(
  job: Pick<ScanJob, 'source' | 'sourceId' | 'url' | 'description'>,
  f: Fetch = fetch
): Promise<string | null> {
  return (await fetchJdDetail(job, f)).text
}

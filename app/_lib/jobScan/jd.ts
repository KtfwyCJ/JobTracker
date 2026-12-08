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

/** `datePosted` of the first JobPosting JSON-LD block, or null. */
export function jsonLdDatePosted(html: string): string | null {
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  for (const m of html.matchAll(re)) {
    try {
      const posted = findJobPosting(JSON.parse(m[1]))?.datePosted
      if (typeof posted === 'string' && !Number.isNaN(Date.parse(posted))) return posted
    } catch {
      /* try the next block */
    }
  }
  return null
}

const GREENHOUSE_JOB = /^https?:\/\/(?:job-boards|boards)\.greenhouse\.io\/([^/?#]+)\/jobs\/(\d+)/

/** A Greenhouse job's real first-posted time from the public board API, or null. */
export async function fetchGreenhouseFirstPublished(board: string, id: string, f: Fetch): Promise<string | null> {
  try {
    const res = await get(f, `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(id)}`)
    if (!res.ok) return null
    const first = ((await res.json()) as { first_published?: unknown }).first_published
    return typeof first === 'string' && !Number.isNaN(Date.parse(first)) ? first : null
  } catch {
    return null
  }
}

/**
 * Aggregators (Arbeitnow) date a job by when they picked it up. Follow the job's apply link to
 * the employer's own posting and read the real first-posted date: the Greenhouse API's
 * first_published, else the target page's JSON-LD datePosted. Null when none can be found.
 */
export async function fetchOriginalPostedDate(applyUrl: string, f: Fetch): Promise<string | null> {
  try {
    const hop = await f(applyUrl, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    const location = hop.headers.get('location')
    const target = hop.status >= 300 && hop.status < 400 && location ? new URL(location, applyUrl).toString() : applyUrl
    const gh = target.match(GREENHOUSE_JOB)
    if (gh) return fetchGreenhouseFirstPublished(gh[1], gh[2], f)
    if (target === applyUrl && !(hop.status >= 200 && hop.status < 300)) return null
    const page = target === applyUrl ? hop : await get(f, target)
    if (!page.ok) return null
    return jsonLdDatePosted(await page.text())
  } catch {
    return null
  }
}

const get = (f: Fetch, url: string, headers: Record<string, string> = {}) =>
  f(url, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/json', ...headers },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })

/** A job page's JD (JSON-LD description, else visible text); 'blocked' on 403/429. */
export async function fetchPageJd(url: string, f: Fetch): Promise<{ status: 'ok' | 'blocked' | 'gone' | 'error'; text: string | null }> {
  if (!url) return { status: 'error', text: null }
  try {
    const res = await get(f, url)
    if (res.status === 403 || res.status === 429) return { status: 'blocked', text: null }
    if (res.status === 404 || res.status === 410) return { status: 'gone', text: null }
    if (!res.ok) return { status: 'error', text: null }
    const body = await res.text()
    const text = jsonLdDescription(body) ?? htmlToText(body)
    return { status: 'ok', text: text.length >= MIN_JD_CHARS ? text : null }
  } catch {
    return { status: 'error', text: null }
  }
}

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

export interface LinkedInDetail {
  status: 'ok' | 'blocked' | 'gone' | 'error'
  text: string | null
  reposted: boolean
}

/** LinkedIn's guest job page: JD text and the "Reposted" marker; 'blocked' on 403/429. */
export async function fetchLinkedInDetail(id: string, f: Fetch): Promise<LinkedInDetail> {
  try {
    const res = await get(f, `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${id}`)
    if (res.status === 403 || res.status === 429) return { status: 'blocked', text: null, reposted: false }
    if (res.status === 404 || res.status === 410) return { status: 'gone', text: null, reposted: false }
    if (!res.ok) return { status: 'error', text: null, reposted: false }
    const html = await res.text()
    const reposted = isLinkedInRepost(html)
    const markup = html.match(/show-more-less-html__markup[^>]*>([\s\S]*?)<\/div>/)?.[1]
    const text = markup ? htmlToText(markup) : ''
    return { status: 'ok', text: text.length >= MIN_JD_CHARS ? text : null, reposted }
  } catch {
    return { status: 'error', text: null, reposted: false }
  }
}

async function linkedinJd(job: Pick<ScanJob, 'sourceId' | 'description'>, f: Fetch): Promise<JdDetail> {
  // The scan already read the page (and checked for a repost) when it verified the posting.
  if (job.description && job.description.length >= MIN_JD_CHARS) return { text: job.description, reposted: false }
  const d = await fetchLinkedInDetail(job.sourceId, f)
  return { text: d.text, reposted: d.reposted, offline: d.status === 'gone', blocked: d.status === 'blocked' }
}

/** GermanTechJobs pages are client-rendered; the job is embedded as `window.__detailedJob = {...}`. */
export function germanTechJobsDetail(html: string): string | null {
  return germanTechJobsPage(html).text
}

/** A taken-down GTJ job redirects to a category listing, whose __detailedJob is a string placeholder. */
const GTJ_PLACEHOLDER = /window\.__detailedJob\s*=\s*"/

export interface GtjPage {
  text: string | null
  /** The job's real first-posted time (the feed's activeFrom is a periodic re-activation date). */
  createdAt: string
  offline: boolean
}

export function germanTechJobsPage(html: string): GtjPage {
  if (GTJ_PLACEHOLDER.test(html)) return { text: null, createdAt: '', offline: true }
  const raw = html.match(/window\.__detailedJob\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/)?.[1]
  if (!raw) return { text: null, createdAt: '', offline: false }
  try {
    const d = JSON.parse(raw) as Record<string, unknown>
    const text = ['description', 'responsibilitiesTextArea', 'requirementsMustTextArea']
      .map((k) => (typeof d[k] === 'string' ? htmlToText(d[k] as string) : ''))
      .filter(Boolean)
      .join('\n\n')
    const created = typeof d.createdAt === 'string' && !Number.isNaN(Date.parse(d.createdAt)) ? d.createdAt : ''
    return { text: text.length >= MIN_JD_CHARS ? text : null, createdAt: created, offline: false }
  } catch {
    return { text: null, createdAt: '', offline: false }
  }
}

/** Fetch a GTJ job page; null when the request itself failed. */
export async function fetchGermanTechJobsPage(url: string, f: Fetch): Promise<(GtjPage & { html: string }) | null> {
  if (!url) return null
  try {
    const res = await get(f, url)
    if (!res.ok) return null
    const html = await res.text()
    return { ...germanTechJobsPage(html), html }
  } catch {
    return null
  }
}

async function germanTechJobsJd(job: Pick<ScanJob, 'url' | 'description'>, f: Fetch): Promise<JdDetail> {
  const none: JdDetail = { text: null, reposted: false, offline: false }
  // The scan already read the JD from the job page when it verified the posting date.
  if (job.description && job.description.length >= MIN_JD_CHARS) return { ...none, text: job.description }
  const page = await fetchGermanTechJobsPage(job.url, f)
  if (!page) return none
  if (page.offline) return { ...none, offline: true }
  if (page.text) return { ...none, text: page.text }
  const text = jsonLdDescription(page.html) ?? htmlToText(page.html)
  return { ...none, text: text.length >= MIN_JD_CHARS ? text : null }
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
  /** The job has been taken down (404/410, or GermanTechJobs' listing redirect). */
  offline?: boolean
  /** LinkedIn rate-limited the detail request (429/403): the JD may be fetched another way. */
  blocked?: boolean
}

export async function fetchJdDetail(
  job: Pick<ScanJob, 'source' | 'sourceId' | 'url' | 'description'>,
  f: Fetch = fetch
): Promise<JdDetail> {
  if (job.source === 'linkedin') return linkedinJd(job, f)
  const plain = (text: string | null): JdDetail => ({ text, reposted: false })
  if (job.source === 'arbeitsagentur') {
    return plain((await arbeitsagenturJd(job.sourceId, f)) ?? (await genericJd(job.url, f)))
  }
  if (job.source === 'germantechjobs') return germanTechJobsJd(job, f)
  if (job.description) {
    if (job.source === 'freehire') return plain(job.description)
    const text = htmlToText(job.description)
    if (text.length >= MIN_JD_CHARS) return plain(text)
  }
  const page = await fetchPageJd(job.url, f)
  return { text: page.text, reposted: false, ...(page.status === 'gone' ? { offline: true } : {}) }
}

export async function fetchJd(
  job: Pick<ScanJob, 'source' | 'sourceId' | 'url' | 'description'>,
  f: Fetch = fetch
): Promise<string | null> {
  return (await fetchJdDetail(job, f)).text
}

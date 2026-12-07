import type { ScanConfig } from '../config'
import { fetchPageJd } from '../jd'
import { pLimit } from '../limit'
import type { RawScanJob } from '../types'
import { BROWSER_UA } from '../../jobSearch'
import { errMessage, FETCH_TIMEOUT_MS, HttpError, isoOrEmpty, summarize, type Fetch, type SourceResult } from './shared'

export interface StepStoneItem {
  id: number | string
  title?: string
  companyName?: string
  location?: string
  url?: string
  datePosted?: string
}

const PAGE_SIZE = 25
const MAX_PAGES = 4

/** Read the JSON array that starts at `start` (an index pointing at '['), honouring strings. */
function readArray(text: string, start: number): string | null {
  let depth = 0
  let inStr = false
  let esc = false
  for (let k = start; k < text.length; k++) {
    const c = text[k]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
    } else if (c === '"') inStr = true
    else if (c === '[') depth++
    else if (c === ']' && --depth === 0) return text.slice(start, k + 1)
  }
  return null
}

/** Result items embedded in a StepStone search page (window.__PRELOADED_STATE__ … "items":[…]). */
export function parseStepStoneItems(html: string): StepStoneItem[] {
  for (const m of html.matchAll(/"items"\s*:\s*\[/g)) {
    const raw = readArray(html, m.index! + m[0].length - 1)
    if (!raw) continue
    try {
      const arr = JSON.parse(raw) as unknown[]
      const items = arr.filter(
        (x): x is StepStoneItem => !!x && typeof x === 'object' && 'id' in x && 'datePosted' in x && 'title' in x,
      )
      if (items.length > 0) return items
    } catch {
      /* not the result list */
    }
  }
  return []
}

const slug = (q: string) =>
  q
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, '-')
    .replace(/^-+|-+$/g, '')

/** StepStone's own age filter: 24 hours or 7 days; longer windows are filtered locally. */
function ageParam(days: number): string | null {
  if (days <= 1) return 'age_1'
  if (days <= 7) return 'age_7'
  return null
}

export async function searchStepStone(cfg: ScanConfig, f: Fetch = fetch): Promise<SourceResult> {
  const jobs: RawScanJob[] = []
  const seen = new Set<string>()
  const cutoff = cfg.since ? Date.parse(cfg.since) : Date.now() - cfg.days * 86_400_000
  const age = ageParam(cfg.days)
  const limit = pLimit(2)
  let okCount = 0
  let blocked = false
  let lastError = ''

  const searchQuery = async (q: string) => {
    for (let page = 1; page <= MAX_PAGES && !blocked; page++) {
      const params = new URLSearchParams()
      if (age) params.set('ag', age)
      params.set('page', String(page))
      try {
        const res = await f(`https://www.stepstone.de/jobs/${slug(q)}?${params}`, {
          headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html', 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })
        if (res.status === 403 || res.status === 429) {
          blocked = true
          lastError = new HttpError(res.status).message
          return
        }
        if (!res.ok) {
          lastError = new HttpError(res.status).message
          return
        }
        const html = await res.text()
        if (!html.includes('__PRELOADED_STATE__')) {
          blocked = true
          lastError = 'no result data (bot check?)'
          return
        }
        okCount++
        const items = parseStepStoneItems(html)
        for (const it of items) {
          const id = String(it.id)
          const posted = Date.parse(it.datePosted ?? '')
          if (!it.title || seen.has(id) || (!Number.isNaN(posted) && posted < cutoff)) continue
          seen.add(id)
          jobs.push({
            source: 'stepstone',
            sourceId: id,
            title: it.title,
            company: it.companyName ?? '',
            location: it.location ? `${it.location}, Germany` : 'Germany',
            url: (it.url ?? '').split('?')[0],
            postedAt: isoOrEmpty(it.datePosted),
          })
        }
        if (items.length < PAGE_SIZE) return
      } catch (e) {
        lastError = errMessage(e)
        return
      }
    }
  }

  // The first query runs alone: a bot check there stops the whole source.
  const [first, ...rest] = cfg.queries
  if (first) await searchQuery(first)
  if (!blocked) await Promise.all(rest.map((q) => limit(() => searchQuery(q))))
  return summarize('stepstone', jobs, okCount, blocked, lastError)
}

/**
 * StepStone search results carry no JD. For StepStone candidates only, read each job page's JD
 * (JSON-LD) so the scan can drop German-language ads before paying for triage, and ranking needs
 * no second fetch. Stops at the first 403/429; unread jobs are kept unchanged.
 */
export async function verifyStepStone<T extends { source: string; url: string; description?: string }>(
  jobs: T[],
  f: Fetch,
  opts: { concurrency?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<T[]> {
  const targets = jobs.filter((j) => j.source === 'stepstone' && !j.description)
  const limit = pLimit(opts.concurrency ?? 3)
  const read = new Map<T, string>()
  let blocked = false
  let done = 0
  await Promise.all(
    targets.map((j) =>
      limit(async () => {
        if (blocked) return
        const page = await fetchPageJd(j.url, f)
        if (page.status === 'blocked') blocked = true
        else if (page.text) read.set(j, page.text)
        opts.onProgress?.(++done, targets.length)
      }),
    ),
  )
  return jobs.map((j) => {
    const text = read.get(j)
    return text ? { ...j, description: text } : j
  })
}

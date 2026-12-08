import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { runApifyActor, relativeAgo } from '../sources/apify'
import { searchLinkedIn } from '../sources/linkedin'
import { searchIndeed } from '../sources/indeed'
import { DEFAULT_CONFIG } from '../config'

const fx = (n: string) => fs.readFileSync(path.join(__dirname, '../__fixtures__', n), 'utf8')
const NOW = new Date('2026-12-08T13:00:00Z')
const cfg = { ...DEFAULT_CONFIG, days: 1 }
type Call = { url: string; body: Record<string, unknown> | null }

function fake(handler: (url: string, body: Record<string, unknown> | null) => Response) {
  const calls: Call[] = []
  const f = (async (u: string, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
    calls.push({ url: u, body })
    return handler(u, body)
  }) as unknown as typeof fetch
  return { f, calls }
}
const apifyUrl = (actor: string) => `https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items`

afterEach(() => vi.useRealTimers())

describe('relativeAgo', () => {
  it('turns "N units ago" into an ISO time', () => {
    expect(relativeAgo('3 hours ago', NOW)).toBe('2026-12-08T10:00:00.000Z')
    expect(relativeAgo('1 day ago', NOW)).toBe('2026-12-07T13:00:00.000Z')
    expect(relativeAgo('2 weeks ago', NOW)).toBe('2026-11-24T13:00:00.000Z')
    expect(relativeAgo('just now', NOW)).toBe('2026-12-08T13:00:00.000Z')
    expect(relativeAgo('', NOW)).toBeNull()
  })
})

describe('runApifyActor', () => {
  it('POSTs the input to run-sync-get-dataset-items with the token as a header', async () => {
    const { f, calls } = fake(() => new Response('[{"a":1}]', { status: 201 }))
    const r = await runApifyActor('x~y', { q: 1 }, 'tok', f)
    expect(r).toEqual({ status: 'ok', items: [{ a: 1 }] })
    expect(calls[0].url).toContain(apifyUrl('x~y'))
    expect(calls[0].body).toEqual({ q: 1 })
  })
  it('maps the monthly usage limit (402) and auth errors to readable errors', async () => {
    expect((await runApifyActor('x~y', {}, 't', fake(() => new Response('', { status: 402 })).f)).error).toMatch(/usage limit/i)
    expect((await runApifyActor('x~y', {}, 't', fake(() => new Response('', { status: 401 })).f)).error).toMatch(/token/i)
  })
})

describe('searchLinkedIn with the Apify fallback', () => {
  it('uses Apify only when the free guest API is rate-limited', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const { f, calls } = fake((u) =>
      u.startsWith('https://api.apify.com') ? new Response(fx('apify-linkedin.json'), { status: 201 }) : new Response('', { status: 429 }),
    )
    const r = await searchLinkedIn({ ...cfg, queries: ['AI Engineer', 'Software Engineer'] }, f, { apifyToken: 'tok' })
    const runs = calls.filter((c) => c.url.startsWith('https://api.apify.com'))
    expect(runs).toHaveLength(2) // one run per query
    expect(runs[0].url).toContain(apifyUrl('curious_coder~linkedin-jobs-scraper'))
    expect(runs[0].body).toMatchObject({ keywords: 'AI Engineer', location: 'Germany', datePosted: 'past24Hours', limitPerSource: 20, scrapeCompany: false })
    expect(r.status.status).toBe('ok')
    expect(r.status.note).toMatch(/Apify/)
    const j = r.jobs.find((x) => x.sourceId === '4499802242')!
    expect(j).toMatchObject({ source: 'linkedin', title: 'Senior Machine Learning Engineer', company: 'Just Eat Takeaway.com', location: 'Berlin, Berlin, Germany', postedAt: '2026-12-08T10:00:00.000Z' })
    expect(j.url).not.toContain('?')
    expect(j.description).toContain('Senior Machine Learning Engineer')
  })
  it('stays blocked without a token', async () => {
    const { f, calls } = fake(() => new Response('', { status: 429 }))
    const r = await searchLinkedIn(cfg, f, { apifyToken: undefined })
    expect(r.status.status).toBe('blocked')
    expect(calls.some((c) => c.url.startsWith('https://api.apify.com'))).toBe(false)
  })
})

describe('searchIndeed (via Apify)', () => {
  it('runs the actor per query for Germany and drops German, reposted and expired ads', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const rows = JSON.parse(fx('apify-indeed.json'))
    rows.push({ ...rows[0], id: 'rep', isRepost: true }, { ...rows[0], id: 'exp', expired: true })
    const { f, calls } = fake(() => new Response(JSON.stringify(rows), { status: 201 }))
    const r = await searchIndeed({ ...cfg, queries: ['AI Engineer'] }, f, { apifyToken: 'tok' })
    expect(calls[0].url).toContain(apifyUrl('curious_coder~indeed-scraper'))
    expect(calls[0].body).toMatchObject({ country: 'de', query: 'AI Engineer', postedWithinDays: '1', count: 20 })
    expect(r.jobs.map((j) => j.sourceId)).toEqual(['56713319b7515d0d'])
    expect(r.jobs[0]).toMatchObject({
      source: 'indeed',
      title: 'Data Scientist/AI Engineer',
      url: 'https://de.indeed.com/viewjob?jk=56713319b7515d0d',
      postedAt: new Date(1796623200000).toISOString(),
    })
    expect(r.status).toMatchObject({ source: 'indeed', status: 'ok', count: 1 })
    expect(r.status.note).toMatch(/Apify/)
  })
  it('reports a missing token instead of running', async () => {
    const { f, calls } = fake(() => new Response('[]'))
    const r = await searchIndeed(cfg, f, { apifyToken: undefined })
    expect(r.status).toMatchObject({ status: 'error', error: 'APIFY_TOKEN is not set' })
    expect(calls).toHaveLength(0)
  })
})

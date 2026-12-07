import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { DEFAULT_CONFIG } from '../config'
import { searchLinkedIn } from '../sources/linkedin'
import { searchFreehire } from '../sources/freehire'
import { searchArbeitsagentur } from '../sources/arbeitsagentur'
import { searchArbeitnow } from '../sources/arbeitnow'
import { SOURCES } from '../sources'

const fx = (name: string) => fs.readFileSync(path.join(__dirname, '..', '__fixtures__', name), 'utf-8')
const cfg = { ...DEFAULT_CONFIG, queries: ['AI Engineer'], preferredLocations: ['Berlin'] }

function fakeFetch(handler: (url: string) => Response | Promise<Response>) {
  const calls: string[] = []
  const f = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    return handler(url)
  }) as unknown as typeof fetch
  return { f, calls }
}
const text = (body: string, status = 200) => new Response(body, { status })

describe('searchLinkedIn', () => {
  it('maps cards, uses pages [0,25] nationwide and [0] per preferred location, dedupes ids', async () => {
    const { f, calls } = fakeFetch(() => text(fx('linkedin-search.html')))
    const r = await searchLinkedIn(cfg, f)
    expect(calls).toHaveLength(4)
    expect(calls.some((u) => u.includes('location=Germany') && u.includes('start=25'))).toBe(true)
    expect(calls.filter((u) => u.includes('location=Luxembourg&'))).toHaveLength(1)
    expect(calls.find((u) => u.includes('location=Luxembourg&'))).toContain('start=0')
    expect(calls.some((u) => u.includes('location=Berlin%2C+Germany') && u.includes('start=0'))).toBe(true)
    expect(calls[0]).toContain('f_TPR=r1209600')
    expect(r.status).toEqual({ source: 'linkedin', status: 'ok', count: 2 })
    expect(r.jobs).toHaveLength(2)
    expect(r.jobs[0]).toMatchObject({
      source: 'linkedin',
      sourceId: '4361562595',
      title: 'Machine Learning Engineer (all genders)',
      company: 'Avelios Medical',
      location: 'Munich, Bavaria, Germany',
    })
    expect(r.jobs[0].url).toContain('/jobs/view/')
    expect(r.jobs[0].postedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('stops after a 429 on the first request and reports blocked', async () => {
    const { f, calls } = fakeFetch(() => text('', 429))
    const r = await searchLinkedIn(cfg, f)
    expect(calls).toHaveLength(1)
    expect(r.jobs).toEqual([])
    expect(r.status.status).toBe('blocked')
  })

  it('a 429 after some successes reports blocked with the partial count', async () => {
    let n = 0
    const { f } = fakeFetch(() => (n++ === 0 ? text(fx('linkedin-search.html')) : text('', 429)))
    const r = await searchLinkedIn(cfg, f)
    expect(r.jobs).toHaveLength(2)
    expect(r.status).toEqual({ source: 'linkedin', status: 'blocked', count: 2, error: 'Some requests were rate-limited' })
  })

  it('reports error when requests fail without 429', async () => {
    const { f } = fakeFetch(() => {
      throw new Error('net down')
    })
    const r = await searchLinkedIn(cfg, f)
    expect(r.status.status).toBe('error')
    expect(r.status.error).toContain('net down')
  })
})

describe('searchFreehire', () => {
  it('maps jobs', async () => {
    const { f, calls } = fakeFetch(() => text(fx('freehire.json')))
    const r = await searchFreehire(cfg, f)
    expect(calls[0]).toContain('/api/v1/agent/jobs/search?')
    expect(new URL(calls[0]).searchParams.getAll('countries')).toEqual(['DE', 'LU'])
    expect(calls[0]).toContain('limit=50')
    expect(r.status).toEqual({ source: 'freehire', status: 'ok', count: 2 })
    expect(r.jobs[0]).toMatchObject({
      source: 'freehire',
      sourceId: 'ai-engineer-p95-mgfo2bsk',
      title: 'AI Engineer',
      company: 'P95',
      location: 'Remote, Germany',
      postedAt: '2026-12-06T21:31:19.000Z',
    })
    expect(r.jobs[0].description).toContain('AKEURA')
    // real API returns an empty `url`; fall back to the apply link
    expect(r.jobs[0].url).toContain('/api/v1/go/ai-engineer-p95-mgfo2bsk')
    expect(r.jobs[0].origin).toEqual({ source: 'greenhouse', id: 'p95:4012345' })
    expect(r.jobs[1].origin).toEqual({ source: 'adzuna', id: 'it-jobs:5989060408' })
  })

  it('reports error with the message when fetch rejects', async () => {
    const { f } = fakeFetch(() => {
      throw new Error('boom')
    })
    const r = await searchFreehire(cfg, f)
    expect(r.jobs).toEqual([])
    expect(r.status).toEqual({ source: 'freehire', status: 'error', count: 0, error: 'boom' })
  })
})

describe('searchArbeitsagentur', () => {
  it('maps jobs and sends the API key', async () => {
    let headers: unknown
    const f = (async (_u: unknown, init?: RequestInit) => {
      headers = init?.headers
      return text(fx('arbeitsagentur.json'))
    }) as unknown as typeof fetch
    const r = await searchArbeitsagentur(cfg, f)
    expect(JSON.stringify(headers)).toContain('jobboerse-jobsuche')
    expect(r.status).toEqual({ source: 'arbeitsagentur', status: 'ok', count: 2 })
    expect(r.jobs[0]).toEqual({
      source: 'arbeitsagentur',
      sourceId: '10001-1234567890-S',
      title: 'AI Engineer (m/w/d)',
      company: 'Beispiel Software GmbH',
      location: 'Karlsruhe',
      url: 'https://www.arbeitsagentur.de/jobsuche/jobdetail/10001-1234567890-S',
      postedAt: '2026-12-03T00:00:00.000Z',
    })
    expect(r.jobs[1].url).toBe('https://jobs.muster.example/frontend-engineer')
  })

  it('reports blocked on 403', async () => {
    const { f } = fakeFetch(() => text('', 403))
    const r = await searchArbeitsagentur(cfg, f)
    expect(r.status.status).toBe('blocked')
  })
})

describe('searchArbeitnow', () => {
  const base = JSON.parse(fx('arbeitnow.json')).data[0]
  const now = Math.floor(Date.now() / 1000)
  const items = [
    { ...base, slug: 'de-job', location: 'Fürth', remote: false, created_at: now - 86400 },
    { ...base, slug: 'us-job', location: 'New York, USA', remote: false, created_at: now - 86400 },
    { ...base, slug: 'old-job', location: 'Berlin', remote: false, created_at: now - 30 * 86400 },
  ]

  it('keeps Luxembourg, drops Zürich and bare Remote', async () => {
    const more = [
      { ...base, slug: 'lu-job', location: 'Luxembourg', remote: false, created_at: now - 86400 },
      { ...base, slug: 'ch-job', location: 'Zürich', remote: false, created_at: now - 86400 },
      { ...base, slug: 'remote-job', location: 'Remote', remote: true, created_at: now - 86400 },
    ]
    const { f } = fakeFetch(() => text(JSON.stringify({ data: [...items, ...more], links: { next: null } })))
    const r = await searchArbeitnow(cfg, f)
    expect(r.jobs.map((j) => j.sourceId)).toEqual(['de-job', 'lu-job'])
  })

  it('keeps recent German jobs only', async () => {
    const { f, calls } = fakeFetch(() => text(JSON.stringify({ data: items, links: { next: null } })))
    const r = await searchArbeitnow(cfg, f)
    expect(calls).toHaveLength(1)
    expect(r.jobs.map((j) => j.sourceId)).toEqual(['de-job'])
    expect(r.jobs[0]).toMatchObject({
      source: 'arbeitnow',
      title: base.title,
      company: base.company_name,
      location: 'Fürth',
      url: base.url,
    })
    expect(r.jobs[0].postedAt).toBe(new Date((now - 86400) * 1000).toISOString())
    expect(r.jobs[0].description).toContain('<p>')
    expect(r.status).toEqual({ source: 'arbeitnow', status: 'ok', count: 1 })
  })

  it('pages up to 3 while links.next is set and pages are full', async () => {
    const { f, calls } = fakeFetch(() =>
      text(JSON.stringify({ data: items, links: { next: 'https://x/next' } }))
    )
    // page size is taken from the first page: each page has the same count, so all 3 are fetched
    await searchArbeitnow(cfg, f)
    expect(calls).toHaveLength(3)
  })
})

describe('scan window (cfg.days)', () => {
  const day1 = { ...cfg, days: 1 }

  it('a since time becomes a seconds-precise LinkedIn f_TPR', async () => {
    const since = new Date(Date.now() - 5 * 3600 * 1000).toISOString()
    const li = fakeFetch(() => text(fx('linkedin-search.html')))
    await searchLinkedIn({ ...cfg, days: 1, since }, li.f)
    const secs = Number(new URL(li.calls[0]).searchParams.get('f_TPR')!.slice(1))
    expect(secs).toBeGreaterThanOrEqual(17990)
    expect(secs).toBeLessThanOrEqual(18010)
  })

  it('days=1 flows into the LinkedIn, freehire and BA URLs', async () => {
    const li = fakeFetch(() => text(fx('linkedin-search.html')))
    await searchLinkedIn(day1, li.f)
    expect(li.calls.every((u) => new URL(u).searchParams.get('f_TPR') === 'r86400')).toBe(true)

    const fh = fakeFetch(() => text(fx('freehire.json')))
    await searchFreehire(day1, fh.f)
    expect(new URL(fh.calls[0]).searchParams.get('posted_within_days')).toBe('1')

    const ba = fakeFetch(() => text(fx('arbeitsagentur.json')))
    await searchArbeitsagentur(day1, ba.f)
    expect(new URL(ba.calls[0]).searchParams.get('veroeffentlichtseit')).toBe('1')
  })

  it('days=1 drops older Arbeitnow jobs by created_at', async () => {
    const base = JSON.parse(fx('arbeitnow.json')).data[0]
    const now = Math.floor(Date.now() / 1000)
    const data = [
      { ...base, slug: 'fresh', location: 'Berlin', created_at: now - 3600 },
      { ...base, slug: 'two-days', location: 'Berlin', created_at: now - 2 * 86400 },
    ]
    const { f } = fakeFetch(() => text(JSON.stringify({ data, links: { next: null } })))
    expect((await searchArbeitnow(day1, f)).jobs.map((j) => j.sourceId)).toEqual(['fresh'])
  })
})

describe('SOURCES', () => {
  it('has all registered sources', () => {
    expect(Object.keys(SOURCES).sort()).toEqual(['arbeitnow', 'arbeitsagentur', 'directory', 'freehire', 'germantechjobs', 'linkedin', 'workable'])
  })
})

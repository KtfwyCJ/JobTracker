import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { DEFAULT_CONFIG } from '../config'
import { searchWorkable } from '../sources/workable'
import { searchGermanTechJobs } from '../sources/germantechjobs'
import { fetchJd } from '../jd'
import { SOURCES } from '../sources'

const fx = (name: string) => fs.readFileSync(path.join(__dirname, '..', '__fixtures__', name), 'utf-8')
const cfg = { ...DEFAULT_CONFIG, queries: ['software engineer'], days: 30 }
const text = (body: string, status = 200) => new Response(body, { status })

function fakeFetch(handler: (url: string) => Response | Promise<Response>) {
  const calls: string[] = []
  const f = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    return handler(url)
  }) as unknown as typeof fetch
  return { f, calls }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-07T12:00:00Z'))
})
afterEach(() => vi.useRealTimers())

describe('searchWorkable', () => {
  const page1 = () => fx('workable.json')
  const page2 = () => {
    const j = JSON.parse(fx('workable.json'))
    delete j.nextPageToken
    j.jobs = [{ ...j.jobs[0], id: 'other-id', title: 'Backend Engineer' }]
    return JSON.stringify(j)
  }

  it('maps fields exactly, follows pageToken, stops without nextPageToken, dedupes ids', async () => {
    const { f, calls } = fakeFetch((url) => text(url.includes('pageToken=') ? page2() : page1()))
    const r = await searchWorkable(cfg, f)
    expect(calls).toHaveLength(4) // 2 locations x 2 pages
    expect(calls.some((u) => u.includes('location=Luxembourg'))).toBe(true)
    expect(calls.filter((u) => u.includes('pageToken='))).toHaveLength(2)
    expect(r.status).toEqual({ source: 'workable', status: 'ok', count: 4 })
    const j = r.jobs.find((x) => x.sourceId === '157f0b82-e2b6-442e-9fe4-77bd8980805d')!
    expect(j.source).toBe('workable')
    expect(j.title).toBe('Software Engineer (Node.js/TypeScript)')
    expect(j.company).toBe('Usercentrics')
    expect(j.location).toBe('Munich, Germany')
    expect(j.url).toContain('https://jobs.workable.com/view/')
    expect(j.postedAt).toBe('2026-12-07T09:57:24.987Z')
    expect(j.description).toContain('Usercentrics is a global leader')
    expect(j.description).toContain('looking for')
    expect(j.description).not.toContain('<p>')
    expect(r.jobs.filter((x) => x.sourceId === '157f0b82-e2b6-442e-9fe4-77bd8980805d')).toHaveLength(1)
  })

  it('drops postings older than cfg.days and non-target locations', async () => {
    const j = JSON.parse(fx('workable.json'))
    delete j.nextPageToken
    j.jobs[1].location = { city: 'Zurich', countryName: 'Switzerland' }
    const { f } = fakeFetch(() => text(JSON.stringify(j)))
    const r = await searchWorkable({ ...cfg, days: 14 }, f)
    expect(r.jobs.map((x) => x.title)).toEqual(['Software Engineer (Node.js/TypeScript)'])
    const r30 = await searchWorkable({ ...cfg, days: 30 }, f)
    expect(r30.jobs.map((x) => x.title)).toEqual(['Software Engineer (Node.js/TypeScript)', 'Software Engineer, Web Development'])
  })

  it('429 -> blocked with one call per worker', async () => {
    const { f, calls } = fakeFetch(() => text('', 429))
    const r = await searchWorkable({ ...cfg, queries: ['x'] }, f)
    expect(r.status.status).toBe('blocked')
    expect(calls).toHaveLength(2) // one per location, no paging after failure
    expect(r.jobs).toEqual([])
  })

  it('429 -> queued tasks are skipped once blocked', async () => {
    const { f, calls } = fakeFetch(() => text('', 429))
    const r = await searchWorkable({ ...cfg, queries: ['a', 'b', 'c', 'd', 'e'] }, f) // 10 tasks
    expect(r.status.status).toBe('blocked')
    expect(calls.length).toBeLessThanOrEqual(4) // only the tasks already in flight under pLimit(4)
  })
})

describe('searchGermanTechJobs', () => {
  const english = () => JSON.stringify(JSON.parse(fx('germantechjobs.json')).map((r: Record<string, unknown>) => ({ ...r, language: 'English' })))

  it('drops jobs whose listing language is German', async () => {
    const { f } = fakeFetch(() => text(fx('germantechjobs.json')))
    const r = await searchGermanTechJobs(cfg, f)
    // the fixture's two German-language rows go; the English one is Swiss (postcode) and goes too
    expect(r.jobs).toEqual([])
    const rows = JSON.parse(fx('germantechjobs.json'))
    rows[0].language = 'English'
    const g = fakeFetch(() => text(JSON.stringify(rows)))
    expect((await searchGermanTechJobs(cfg, g.f)).jobs.map((j) => j.sourceId)).toEqual(['6b131d8b96d7ff2cb362c175'])
  })

  it('maps fields exactly, one GET, rejects Swiss postal codes', async () => {
    const { f, calls } = fakeFetch(() => text(english()))
    const r = await searchGermanTechJobs(cfg, f)
    expect(calls).toEqual(['https://germantechjobs.de/api/jobsLight'])
    expect(r.status).toEqual({ source: 'germantechjobs', status: 'ok', count: 2 })
    expect(r.jobs[0]).toEqual({
      source: 'germantechjobs',
      sourceId: '6b131d8b96d7ff2cb362c175',
      title: 'Mitarbeiter:in IT Support (m/w/d)',
      company: 'GZF Gesundheitszentrum Fricktal',
      location: 'Rheinfelden, Germany',
      url: 'https://germantechjobs.de/jobs/GZF-Gesundheitszentrum-Fricktal-Mitarbeiterin-IT-Support-mwd',
      postedAt: '2026-12-03T23:00:00.000Z',
    })
    expect(r.jobs.some((x) => x.location.includes('St. Gallen'))).toBe(false)
  })

  it('drops paused and jobs older than cfg.days', async () => {
    const rows = JSON.parse(english())
    rows[0].isPaused = true
    rows[1].activeFrom = '2026-11-01T00:00:00.000+01:00'
    const { f } = fakeFetch(() => text(JSON.stringify(rows)))
    expect((await searchGermanTechJobs({ ...cfg, days: 14 }, f)).jobs).toEqual([])
    rows[0].isPaused = false
    expect((await searchGermanTechJobs({ ...cfg, days: 14 }, f)).jobs).toHaveLength(1)
  })

  it('403 -> blocked', async () => {
    const { f, calls } = fakeFetch(() => text('', 403))
    const r = await searchGermanTechJobs(cfg, f)
    expect(r.status.status).toBe('blocked')
    expect(calls).toHaveLength(1)
  })
})

describe('registration and JD', () => {
  it('Workable and GermanTechJobs are no longer scanned', () => {
    expect(SOURCES.workable).toBeUndefined()
    expect(SOURCES.germantechjobs).toBeUndefined()
  })

  it('Workable description is used directly (>=200 chars), GTJ goes through the URL fetch', async () => {
    const long = `<p>${'x'.repeat(250)}</p>`
    expect(await fetchJd({ source: 'workable', sourceId: 'a', url: 'u', description: long })).toBe('x'.repeat(250))
    const { f, calls } = fakeFetch(() => text(`<html><body><p>${'y'.repeat(300)}</p></body></html>`))
    const jd = await fetchJd({ source: 'germantechjobs', sourceId: 'a', url: 'https://germantechjobs.de/jobs/a' }, f)
    expect(jd).toContain('y'.repeat(300))
    expect(calls).toEqual(['https://germantechjobs.de/jobs/a'])
  })
})

import { describe, it, expect } from 'vitest'
import { DEFAULT_CONFIG } from '../config'
import { searchDirectory } from '../sources/directory'
import { SOURCES } from '../sources'
import type { CompanyDirectoryEntry } from '../../data/companies'
import type { JobPosting } from '../../jobSearch'

const cfg = { ...DEFAULT_CONFIG, days: 7 }
const entry = (company: string) => ({ company }) as CompanyDirectoryEntry
const mapping = { platform: 'greenhouse', board: 'x' } as const
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString()
const posting = (id: string, over: Partial<JobPosting> = {}): JobPosting =>
  ({ id, title: `Role ${id}`, company: 'Gamma', location: 'Berlin, Germany', remote: false, jobTypes: [], tags: [], postedAt: daysAgo(1), url: `https://x/${id}`, source: 'greenhouse', ...over }) as JobPosting
const noFetch = (async () => {
  throw new Error('network disabled')
}) as unknown as typeof fetch

describe('searchDirectory', () => {
  it('skips unmapped, tolerates a failing company, drops too-old postings', async () => {
    const fetched: string[] = []
    const r = await searchDirectory(cfg, noFetch, {
      entries: [entry('Alpha'), entry('Beta'), entry('Gamma')],
      mappingFor: (e) => (e.company === 'Alpha' ? null : mapping),
      fetchAts: async (_m, name) => {
        fetched.push(name)
        if (name === 'Beta') throw new Error('boom')
        return [posting('1'), posting('2', { postedAt: daysAgo(30) }), posting('3', { postedAt: '' }), posting('4', { location: 'Paris, France' })]
      },
    })
    expect(fetched.sort()).toEqual(['Beta', 'Gamma'])
    expect(r.status).toMatchObject({ source: 'directory', status: 'ok', count: 2, error: expect.stringMatching(/^1\/2 companies failed/) })
    expect(r.jobs.map((j) => j.sourceId).sort()).toEqual(['1', '3'])
    expect(r.jobs[0]).toMatchObject({ source: 'directory', company: 'Gamma', url: expect.any(String) })
  })

  it('drops places it cannot place in Germany (worldwide boards)', async () => {
    const r = await searchDirectory(cfg, noFetch, {
      entries: [entry('Gamma')],
      mappingFor: () => mapping,
      fetchAts: async () => [posting('1'), posting('2', { location: 'Utah' }), posting('3', { location: 'Hybrid' })],
    })
    expect(r.jobs.map((j) => j.sourceId)).toEqual(['1'])
  })

  it('says how many directory companies have a readable job board', async () => {
    const r = await searchDirectory(cfg, noFetch, {
      entries: [entry('Alpha'), entry('Beta'), entry('Gamma')],
      mappingFor: (e) => (e.company === 'Alpha' ? null : mapping),
      fetchAts: async () => [posting('1')],
    })
    expect(r.status.note).toBe('2 of 3 companies readable')
  })

  it('reports error with N/M summary when every mapped company fails', async () => {
    const r = await searchDirectory(cfg, noFetch, {
      entries: [entry('A'), entry('B'), entry('C')],
      mappingFor: (e) => (e.company === 'C' ? null : mapping),
      fetchAts: async () => {
        throw new Error('down')
      },
    })
    expect(r.jobs).toEqual([])
    expect(r.status.status).toBe('error')
    expect(r.status.error).toMatch(/^2\/2 companies failed/)
    expect(r.status.error).toContain('down')
  })

  it('stays ok but reports N/M failed when only some companies fail', async () => {
    const r = await searchDirectory(cfg, noFetch, {
      entries: [entry('A'), entry('B'), entry('C')],
      mappingFor: () => mapping,
      fetchAts: async (_m, name) => {
        if (name === 'A') throw new Error('HTTP 503')
        return [posting(name)]
      },
    })
    expect(r.status.status).toBe('ok')
    expect(r.status.count).toBe(2)
    expect(r.status.error).toMatch(/^1\/3 companies failed/)
  })

  it('fetches ATS feeds in strict mode so failures are visible', async () => {
    const opts: unknown[] = []
    await searchDirectory(cfg, noFetch, {
      entries: [entry('A')],
      mappingFor: () => mapping,
      fetchAts: async (_m, _n, o) => {
        opts.push(o)
        return []
      },
    })
    expect(opts).toEqual([{ strict: true }])
  })

  it('skips companies without a mapping and never touches the passed-in fetch', async () => {
    let calls = 0
    const f = (async () => {
      calls++
      throw new Error('no')
    }) as unknown as typeof fetch
    let atsCalls = 0
    const r = await searchDirectory(cfg, f, {
      entries: [entry('A')],
      mappingFor: () => null,
      fetchAts: async () => {
        atsCalls++
        return []
      },
    })
    expect(calls).toBe(0)
    expect(atsCalls).toBe(0)
    expect(r.status.status).toBe('error')
    expect(r.status.error).toBe('no companies with a cached ATS mapping')
  })

  it('is registered in SOURCES', () => {
    expect(SOURCES.directory).toBe(searchDirectory)
  })
})

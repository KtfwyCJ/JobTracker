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
    expect(r.status).toEqual({ source: 'directory', status: 'ok', count: 2 })
    expect(r.jobs.map((j) => j.sourceId).sort()).toEqual(['1', '3'])
    expect(r.jobs[0]).toMatchObject({ source: 'directory', company: 'Gamma', url: expect.any(String) })
  })

  it('reports error when every company fails', async () => {
    const r = await searchDirectory(cfg, noFetch, {
      entries: [entry('A'), entry('B')],
      mappingFor: () => mapping,
      fetchAts: async () => {
        throw new Error('down')
      },
    })
    expect(r.jobs).toEqual([])
    expect(r.status.status).toBe('error')
  })

  it('never calls fetch with the default cache-only lookup path', async () => {
    let calls = 0
    const f = (async () => {
      calls++
      throw new Error('no')
    }) as unknown as typeof fetch
    await searchDirectory(cfg, f, { entries: [entry('A')], mappingFor: () => null })
    expect(calls).toBe(0)
  })

  it('is registered in SOURCES', () => {
    expect(SOURCES.directory).toBe(searchDirectory)
  })
})

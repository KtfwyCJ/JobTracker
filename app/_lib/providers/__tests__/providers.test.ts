import { describe, it, expect, vi, afterEach } from 'vitest'
import { fetchAtsJobs, type AtsMapping } from '..'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const text = (body: string, status = 200) => new Response(body, { status })

function stubFetch(handler: () => Response | Promise<Response>) {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: unknown) => {
    calls.push(String(input))
    return handler()
  })
  return calls
}

afterEach(() => vi.unstubAllGlobals())

const m = (platform: AtsMapping['platform']): AtsMapping => ({ platform, board: 'acme' })

describe('provider postedAt', () => {
  it('greenhouse prefers first_published, falls back to updated_at, else empty', async () => {
    stubFetch(() =>
      json({
        jobs: [
          { id: 1, title: 'A', first_published: '2026-11-16T12:05:24-05:00', updated_at: '2026-11-21T00:51:02-05:00' },
          { id: 2, title: 'B', updated_at: '2026-11-21T00:51:02-05:00' },
          { id: 3, title: 'C' },
        ],
      })
    )
    const jobs = await fetchAtsJobs(m('greenhouse'), 'Acme')
    expect(jobs.map((j) => j.postedAt)).toEqual(['2026-11-16T17:05:24.000Z', '2026-11-21T05:51:02.000Z', ''])
  })

  it('ashby: missing publishedAt -> empty', async () => {
    stubFetch(() => json({ jobs: [{ id: 'a', title: 'A', publishedAt: '2026-12-01T00:00:00Z' }, { id: 'b', title: 'B' }] }))
    const jobs = await fetchAtsJobs(m('ashby'), 'Acme')
    expect(jobs.map((j) => j.postedAt)).toEqual(['2026-12-01T00:00:00.000Z', ''])
  })

  it('lever: missing createdAt -> empty', async () => {
    stubFetch(() => json([{ id: 'a', text: 'A', createdAt: 1764547200000 }, { id: 'b', text: 'B' }]))
    const jobs = await fetchAtsJobs(m('lever'), 'Acme')
    expect(jobs.map((j) => j.postedAt)).toEqual(['2025-12-01T00:00:00.000Z', ''])
  })

  it('smartrecruiters: missing releasedDate -> empty', async () => {
    stubFetch(() => json({ content: [{ id: 'a', name: 'A', releasedDate: '2026-12-01T00:00:00.000Z' }, { id: 'b', name: 'B' }] }))
    const jobs = await fetchAtsJobs(m('smartrecruiters'), 'Acme')
    expect(jobs.map((j) => j.postedAt)).toEqual(['2026-12-01T00:00:00.000Z', ''])
  })

  it('personio: missing or invalid createdAt -> empty', async () => {
    stubFetch(() =>
      text(
        '<workzag-jobs>' +
          '<position><id>1</id><name>A</name><createdAt>2026-12-01T00:00:00+00:00</createdAt></position>' +
          '<position><id>2</id><name>B</name></position>' +
          '<position><id>3</id><name>C</name><createdAt>garbage</createdAt></position>' +
          '</workzag-jobs>'
      )
    )
    const jobs = await fetchAtsJobs(m('personio'), 'Acme')
    expect(jobs.map((j) => j.postedAt)).toEqual(['2026-12-01T00:00:00.000Z', '', ''])
  })

  it('pinpoint: public feed has no date -> empty', async () => {
    stubFetch(() => json({ data: [{ id: 1, title: 'A', url: 'https://acme.pinpointhq.com/postings/1' }] }))
    const jobs = await fetchAtsJobs(m('pinpoint'), 'Acme')
    expect(jobs).toHaveLength(1)
    expect(jobs[0].postedAt).toBe('')
  })
})

describe('smartrecruiters paging', () => {
  it('follows offset pages until totalFound is reached', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (input: unknown) => {
      const url = new URL(String(input))
      calls.push(url.search)
      const offset = Number(url.searchParams.get('offset'))
      const count = offset === 0 ? 100 : 30
      return json({ totalFound: 130, content: Array.from({ length: count }, (_, i) => ({ id: `${offset + i}`, name: 'R' })) })
    })
    const jobs = await fetchAtsJobs(m('smartrecruiters'), 'Acme')
    expect(jobs).toHaveLength(130)
    expect(calls).toEqual(['?limit=100&offset=0', '?limit=100&offset=100'])
  })

  it('spells out the country code', async () => {
    stubFetch(() => json({ totalFound: 2, content: [{ id: 'a', name: 'A', location: { city: 'Hanover', country: 'de' } }, { id: 'b', name: 'B', location: { city: 'Kaunas', country: 'lt' } }] }))
    const jobs = await fetchAtsJobs(m('smartrecruiters'), 'Acme')
    expect(jobs.map((j) => j.location)).toEqual(['Hanover, Germany', 'Kaunas, Lithuania'])
  })

  it('stops at the page cap', async () => {
    let n = 0
    vi.stubGlobal('fetch', async () => {
      n++
      return json({ totalFound: 100_000, content: Array.from({ length: 100 }, (_, i) => ({ id: `${n}-${i}`, name: 'R' })) })
    })
    await fetchAtsJobs(m('smartrecruiters'), 'Acme')
    expect(n).toBe(10)
  })
})

describe('fetchAtsJobs strictness', () => {
  const platforms: AtsMapping['platform'][] = ['greenhouse', 'ashby', 'lever', 'smartrecruiters', 'personio', 'pinpoint']

  it.each(platforms)('%s: lenient (default) returns [] on non-OK and on network error', async (p) => {
    stubFetch(() => text('nope', 500))
    await expect(fetchAtsJobs(m(p), 'Acme')).resolves.toEqual([])
    stubFetch(() => {
      throw new TypeError('fetch failed')
    })
    await expect(fetchAtsJobs(m(p), 'Acme')).resolves.toEqual([])
  })

  it.each(platforms)('%s: strict throws on non-OK and on network error', async (p) => {
    stubFetch(() => text('nope', 503))
    await expect(fetchAtsJobs(m(p), 'Acme', { strict: true })).rejects.toThrow('HTTP 503')
    stubFetch(() => {
      throw new TypeError('fetch failed')
    })
    await expect(fetchAtsJobs(m(p), 'Acme', { strict: true })).rejects.toThrow('fetch failed')
  })

  it('strict still returns postings on success', async () => {
    stubFetch(() => json({ jobs: [{ id: 1, title: 'A' }] }))
    const jobs = await fetchAtsJobs(m('greenhouse'), 'Acme', { strict: true })
    expect(jobs.map((j) => j.id)).toEqual(['gh-1'])
  })
})

import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { searchStepStone, parseStepStoneItems } from '../sources/stepstone'
import { DEFAULT_CONFIG } from '../config'

const fx = fs.readFileSync(path.join(__dirname, '../__fixtures__/stepstone-search.html'), 'utf8')
const cfg = { ...DEFAULT_CONFIG, queries: ['AI Engineer'], days: 7 }

function fake(handler: (u: string) => Response) {
  const calls: string[] = []
  const f = (async (u: string) => {
    calls.push(u)
    return handler(u)
  }) as unknown as typeof fetch
  return { f, calls }
}

afterEach(() => vi.useRealTimers())

describe('parseStepStoneItems', () => {
  it('reads the embedded result items', () => {
    const items = parseStepStoneItems(fx)
    expect(items.map((i) => i.id)).toEqual([14841099, 14705016])
  })
  it('returns [] for a page without results', () => {
    expect(parseStepStoneItems('<html>captcha</html>')).toEqual([])
  })
})

describe('searchStepStone', () => {
  it('maps fields, searches Germany-wide with the 7-day filter', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-07T15:00:00Z'))
    const { f, calls } = fake(() => new Response(fx))
    const r = await searchStepStone(cfg, f)
    expect(calls[0]).toBe('https://www.stepstone.de/jobs/ai-engineer?ag=age_7&page=1')
    expect(calls).toHaveLength(1) // fewer than 25 items → no next page
    expect(r.status).toEqual({ source: 'stepstone', status: 'ok', count: 2 })
    expect(r.jobs[0]).toEqual({
      source: 'stepstone',
      sourceId: '14841099',
      title: 'Senior Applied AI Engineer (m/w/d)',
      company: 'Rhein-Main-Verkehrsverbund Servicegesellschaft mbH',
      location: 'Frankfurt am Main, Germany',
      url: 'https://www.stepstone.de/stellenangebote--Senior-Applied-AI-Engineer-m-w-d-Frankfurt-am-Main-Rhein-Main-Verkehrsverbund-Servicegesellschaft-mbH--14841099-inline.html',
      postedAt: '2026-12-03T09:03:09.567Z',
    })
  })

  it('uses the 24h filter for 1 day and drops jobs posted before the cutoff', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-03T20:00:00Z'))
    const { f, calls } = fake(() => new Response(fx))
    const r = await searchStepStone({ ...cfg, days: 1 }, f)
    expect(calls[0]).toContain('ag=age_1')
    expect(r.jobs.map((j) => j.sourceId)).toEqual(['14841099']) // the 12-02 job is older than 24h
  })

  it('applies an exact since cutoff', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-07T15:00:00Z'))
    const { f } = fake(() => new Response(fx))
    const r = await searchStepStone({ ...cfg, days: 7, since: '2026-12-03T00:00:00.000Z' }, f)
    expect(r.jobs.map((j) => j.sourceId)).toEqual(['14841099'])
  })

  it('pages while a page is full (25 items), at most 4 pages', async () => {
    const one = parseStepStoneItems(fx)[0]
    const full = (page: number) =>
      `<script>window.__PRELOADED_STATE__["x"] = ${JSON.stringify({ items: Array.from({ length: 25 }, (_, i) => ({ ...one, id: page * 100 + i, datePosted: new Date().toISOString() })) })};</script>`
    const { f, calls } = fake((u) => new Response(full(Number(new URL(u).searchParams.get('page')))))
    const r = await searchStepStone(cfg, f)
    expect(calls).toHaveLength(4)
    expect(r.jobs).toHaveLength(100)
  })

  it('403 or a page without results counts as blocked and stops the source', async () => {
    const { f, calls } = fake(() => new Response('<html>Access Denied</html>', { status: 403 }))
    const r = await searchStepStone({ ...cfg, queries: ['AI Engineer', 'Frontend Engineer'] }, f)
    expect(r.status.status).toBe('blocked')
    expect(calls).toHaveLength(1)
  })
})

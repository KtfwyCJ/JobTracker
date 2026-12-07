import { describe, it, expect } from 'vitest'
import { verifyFreehire } from '../sources/freehire'
import { verifyLinkedIn } from '../sources/linkedin'
import { mergeDuplicates } from '../normalize'

type J = { key: string; source: string; sourceId: string; url: string; postedAt: string; description?: string; origin?: { source: string; id: string } }
const fh = (key: string, origin: J['origin']): J => ({ key, source: 'freehire', sourceId: key, url: `https://fh/${key}`, postedAt: '2026-12-04T00:00:00.000Z', origin })

function fake(routes: Record<string, Response | Error>) {
  const calls: string[] = []
  const f = (async (u: string) => {
    calls.push(u)
    const r = routes[u]
    if (r instanceof Error) throw r
    return r ?? new Response('', { status: 404 })
  }) as unknown as typeof fetch
  return { f, calls }
}
const gh = (first: string) => new Response(JSON.stringify({ first_published: first }))

describe('verifyFreehire', () => {
  const cutoff = Date.parse('2026-12-01T00:00:00.000Z')
  it('re-dates Greenhouse-origin jobs by first_published and drops old ones; leaves others alone', async () => {
    const { f, calls } = fake({
      'https://boards-api.greenhouse.io/v1/boards/flix/jobs/1': gh('2026-10-20T04:21:34-04:00'),
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs/2': gh('2026-12-02T10:00:00Z'),
      'https://boards-api.greenhouse.io/v1/boards/down/jobs/3': new Error('timeout'),
    })
    const out = await verifyFreehire(
      [fh('old', { source: 'greenhouse', id: 'flix:1' }), fh('new', { source: 'greenhouse', id: 'acme:2' }),
       fh('down', { source: 'greenhouse', id: 'down:3' }), fh('sr', { source: 'smartrecruiters', id: 'x:9' }), fh('none', undefined)],
      f, cutoff,
    )
    expect(out.map((j) => j.key)).toEqual(['new', 'down', 'sr', 'none'])
    expect(out[0].postedAt).toBe('2026-12-02T10:00:00.000Z')
    expect(out[1].postedAt).toBe('') // unreadable → freehire's Greenhouse date is not trusted
    expect(calls).toHaveLength(3)
  })
})

describe('verifyLinkedIn on freehire jobs that came from LinkedIn', () => {
  it('checks the original LinkedIn id and drops reposts', async () => {
    const page = (p: string) => `<span class="posted-time-ago__text"> ${p} </span><div class="show-more-less-html__markup">${'x '.repeat(150)}</div>`
    const { f, calls } = fake({
      'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/444': new Response(page('Reposted 4 days ago')),
      'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/555': new Response(page('2 days ago')),
    })
    const out = await verifyLinkedIn([fh('a', { source: 'linkedin', id: '444' }), fh('b', { source: 'linkedin', id: '555' })], f, { delayMs: 0 })
    expect(out.map((j) => j.key)).toEqual(['b'])
    expect(calls).toHaveLength(2)
  })
})

describe('mergeDuplicates', () => {
  it('keeps the origin of the first raw job', () => {
    const [m] = mergeDuplicates([
      { source: 'freehire', sourceId: 's', title: 'AI Engineer', company: 'Acme', location: 'Berlin, Germany', url: 'u', postedAt: '', origin: { source: 'greenhouse', id: 'acme:1' } },
    ])
    expect(m.origin).toEqual({ source: 'greenhouse', id: 'acme:1' })
  })
})

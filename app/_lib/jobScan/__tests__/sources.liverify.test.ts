import { describe, it, expect } from 'vitest'
import { verifyLinkedIn } from '../sources/linkedin'

const page = (posted: string, body = 'x '.repeat(150)) =>
  `<span class="posted-time-ago__text"> ${posted} </span><div class="show-more-less-html__markup">${body}</div>`
const job = (id: string, over: Record<string, unknown> = {}) => ({
  key: id, source: 'linkedin' as const, sourceId: id, url: `https://li/${id}`, postedAt: '', description: undefined as string | undefined, ...over,
})

function fake(responses: Record<string, Response | Error>) {
  const calls: string[] = []
  const f = (async (u: string) => {
    calls.push(u)
    const id = u.split('/').pop()!
    const r = responses[id]
    if (r instanceof Error) throw r
    return r ?? new Response('', { status: 404 })
  }) as unknown as typeof fetch
  return { f, calls }
}

describe('verifyLinkedIn', () => {
  it('drops reposts, keeps normal jobs with their JD, leaves other sources alone', async () => {
    const { f, calls } = fake({ '1': new Response(page('Reposted 3 days ago')), '2': new Response(page('2 days ago')) })
    const out = await verifyLinkedIn([job('1'), job('2'), job('3', { source: 'freehire' })], f, { delayMs: 0 })
    expect(out.map((j) => j.sourceId)).toEqual(['2', '3'])
    expect(out[0].description).toContain('x x')
    expect(calls.every((u) => u.includes('/jobs-guest/jobs/api/jobPosting/'))).toBe(true)
    expect(calls).toHaveLength(2)
  })

  it('stops verifying after a 429 and keeps the rest unverified', async () => {
    const { f, calls } = fake({ '1': new Response('', { status: 429 }), '2': new Response(page('Reposted 1 day ago')) })
    const out = await verifyLinkedIn([job('1'), job('2')], f, { delayMs: 0 })
    expect(calls).toHaveLength(1)
    expect(out.map((j) => j.sourceId)).toEqual(['1', '2'])
    expect(out.every((j) => j.description === undefined)).toBe(true)
  })

  it('keeps a job whose page could not be read', async () => {
    const { f } = fake({ '1': new Error('timeout') })
    const out = await verifyLinkedIn([job('1')], f, { delayMs: 0 })
    expect(out.map((j) => j.sourceId)).toEqual(['1'])
  })
})

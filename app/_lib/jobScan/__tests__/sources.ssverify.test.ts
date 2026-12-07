import { describe, it, expect } from 'vitest'
import { verifyStepStone } from '../sources/stepstone'

const ld = (description: string) =>
  `<html><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'X', description })}</script></html>`
const job = (id: string, over: Record<string, unknown> = {}) => ({
  key: id, source: 'stepstone' as const, sourceId: id, url: `https://ss/${id}`, postedAt: '', description: undefined as string | undefined, ...over,
})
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

describe('verifyStepStone', () => {
  it('stores the JD read from the job page; leaves other sources alone', async () => {
    const { f, calls } = fake({ 'https://ss/1': new Response(ld('<p>' + 'We build things. '.repeat(30) + '</p>')) })
    const out = await verifyStepStone([job('1'), job('2', { source: 'linkedin' })], f)
    expect(out).toHaveLength(2)
    expect(out[0].description).toContain('We build things.')
    expect(calls).toEqual(['https://ss/1'])
  })

  it('stops reading pages after a 403/429 and keeps the rest unchanged', async () => {
    const { f, calls } = fake({ 'https://ss/1': new Response('', { status: 403 }), 'https://ss/2': new Response(ld('x '.repeat(200))) })
    const out = await verifyStepStone([job('1'), job('2'), job('3')], f, { concurrency: 1 })
    expect(calls).toEqual(['https://ss/1'])
    expect(out.map((j) => j.sourceId)).toEqual(['1', '2', '3'])
    expect(out.every((j) => j.description === undefined)).toBe(true)
  })

  it('keeps a job whose page could not be read', async () => {
    const { f } = fake({ 'https://ss/1': new Error('timeout') })
    const out = await verifyStepStone([job('1')], f)
    expect(out).toHaveLength(1)
    expect(out[0].description).toBeUndefined()
  })
})

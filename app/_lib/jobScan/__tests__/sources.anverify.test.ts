import { describe, it, expect } from 'vitest'
import { jsonLdDatePosted, fetchOriginalPostedDate } from '../jd'
import { verifyArbeitnow } from '../sources/arbeitnow'

const ld = (datePosted: string) =>
  `<html><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'X', datePosted })}</script></html>`

type Route = Response | (() => Response) | Error
function fake(routes: Record<string, Route>) {
  const calls: { url: string; redirect?: string }[] = []
  const f = (async (u: string, init?: RequestInit) => {
    calls.push({ url: u, redirect: init?.redirect })
    const r = routes[u]
    if (r instanceof Error) throw r
    if (typeof r === 'function') return r()
    return r ?? new Response('', { status: 404 })
  }) as unknown as typeof fetch
  return { f, calls }
}
const redirect = (to: string) => () => new Response(null, { status: 302, headers: { location: to } })

describe('jsonLdDatePosted', () => {
  it('reads datePosted from a JobPosting JSON-LD block', () => {
    expect(jsonLdDatePosted(ld('2026-09-17'))).toBe('2026-09-17')
    expect(jsonLdDatePosted('<html></html>')).toBeNull()
  })
})

describe('fetchOriginalPostedDate', () => {
  it('follows the apply redirect and reads the target page JSON-LD', async () => {
    const { f, calls } = fake({
      'https://an/job/apply': redirect('https://careers.acme.com/jobs/1'),
      'https://careers.acme.com/jobs/1': () => new Response(ld('2026-04-30')),
    })
    expect(await fetchOriginalPostedDate('https://an/job/apply', f)).toBe('2026-04-30')
    expect(calls[0].redirect).toBe('manual')
  })
  it('uses the Greenhouse API (first_published) for Greenhouse job boards', async () => {
    const { f } = fake({
      'https://an/gh/apply': redirect('https://job-boards.greenhouse.io/axon/jobs/7779874003?utm_source=arbeitnow.com'),
      'https://boards-api.greenhouse.io/v1/boards/axon/jobs/7779874003': () =>
        new Response(JSON.stringify({ first_published: '2026-06-22T09:04:51-04:00' })),
    })
    expect(await fetchOriginalPostedDate('https://an/gh/apply', f)).toBe('2026-06-22T09:04:51-04:00')
  })
  it('returns null when no date can be found', async () => {
    const { f } = fake({ 'https://an/x/apply': redirect('https://careers.x.com/1'), 'https://careers.x.com/1': () => new Response('<html/>') })
    expect(await fetchOriginalPostedDate('https://an/x/apply', f)).toBeNull()
    expect(await fetchOriginalPostedDate('https://an/err/apply', fake({ 'https://an/err/apply': new Error('down') }).f)).toBeNull()
  })
})

describe('verifyArbeitnow', () => {
  const cutoff = Date.parse('2026-12-04T00:00:00.000Z')
  const job = (slug: string, over: Record<string, unknown> = {}) => ({
    key: slug, source: 'arbeitnow' as const, url: `https://an/${slug}`, postedAt: '2026-12-07T18:55:00.000Z', ...over,
  })
  it('uses the original date, drops jobs posted before the cutoff, keeps unknown dates as undated', async () => {
    const { f, calls } = fake({
      'https://an/old/apply': redirect('https://c/old'),
      'https://c/old': () => new Response(ld('2026-07-24')),
      'https://an/new/apply': redirect('https://c/new'),
      'https://c/new': () => new Response(ld('2026-12-06T08:00:00Z')),
      'https://an/unknown/apply': redirect('https://c/unknown'),
      'https://c/unknown': () => new Response('<html/>'),
    })
    const out = await verifyArbeitnow([job('old'), job('new'), job('unknown'), job('li', { source: 'linkedin' })], f, cutoff)
    expect(out.map((j) => j.url)).toEqual(['https://an/new', 'https://an/unknown', 'https://an/li'])
    expect(out[0].postedAt).toBe('2026-12-06T08:00:00.000Z')
    expect(out[1].postedAt).toBe('')
    expect(calls.some((c) => c.url.includes('/li'))).toBe(false)
  })
})

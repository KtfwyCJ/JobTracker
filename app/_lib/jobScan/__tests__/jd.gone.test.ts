import { describe, it, expect } from 'vitest'
import { fetchJdDetail } from '../jd'
import { fetchLinkedInJdViaApify } from '../sources/linkedin'

const f = (status: number, body = '') => (async () => new Response(body, { status })) as unknown as typeof fetch

describe('taken-down jobs and rate limits at rank time', () => {
  it('a 404 or 410 job page means the job is offline (any source)', async () => {
    for (const status of [404, 410]) {
      expect(await fetchJdDetail({ source: 'directory', sourceId: 'x', url: 'https://c/job' }, f(status))).toMatchObject({ text: null, offline: true })
      expect(await fetchJdDetail({ source: 'stepstone', sourceId: 'x', url: 'https://ss/job' }, f(status))).toMatchObject({ offline: true })
      expect(await fetchJdDetail({ source: 'linkedin', sourceId: '1', url: 'https://li/1' }, f(status))).toMatchObject({ offline: true })
    }
  })
  it('a server error is a plain failure, not offline', async () => {
    const d = await fetchJdDetail({ source: 'directory', sourceId: 'x', url: 'https://c/job' }, f(500))
    expect(d.text).toBeNull()
    expect(d.offline).toBeFalsy()
  })
  it('a LinkedIn 429 is reported as blocked', async () => {
    expect(await fetchJdDetail({ source: 'linkedin', sourceId: '1', url: 'https://li/1' }, f(429))).toMatchObject({ text: null, blocked: true })
  })
})

describe('fetchLinkedInJdViaApify', () => {
  it('runs the bebity actor on the job URL and returns its description', async () => {
    const calls: { url: string; body: unknown }[] = []
    const fake = (async (u: string, init?: RequestInit) => {
      calls.push({ url: u, body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify([{ id: '4499802242', description: 'x '.repeat(200) }]), { status: 201 })
    }) as unknown as typeof fetch
    const jd = await fetchLinkedInJdViaApify('4499802242', fake, 'tok')
    expect(jd).toContain('x x')
    expect(calls[0].url).toContain('https://api.apify.com/v2/acts/bebity~linkedin-jobs-scraper/run-sync-get-dataset-items')
    expect(calls[0].body).toEqual({ startUrls: [{ url: 'https://www.linkedin.com/jobs/view/4499802242/' }], maxRowsPerUrl: 1 })
  })
  it('returns null when Apify fails or returns no description', async () => {
    expect(await fetchLinkedInJdViaApify('1', f(402), 'tok')).toBeNull()
    expect(await fetchLinkedInJdViaApify('1', (async () => new Response('[]', { status: 201 })) as unknown as typeof fetch, 'tok')).toBeNull()
  })
})

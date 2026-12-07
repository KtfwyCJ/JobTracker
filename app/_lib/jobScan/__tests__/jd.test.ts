import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { htmlToText, jsonLdDescription, fetchJd, fetchJdDetail, isLinkedInRepost } from '../jd'

const fx = (name: string) => fs.readFileSync(path.join(__dirname, '..', '__fixtures__', name), 'utf-8')
const long = 'Lorem ipsum dolor sit amet. '.repeat(20)

function fakeFetch(handler: (url: string) => Response) {
  const calls: string[] = []
  const f = (async (input: unknown) => {
    calls.push(String(input))
    return handler(String(input))
  }) as unknown as typeof fetch
  return { f, calls }
}

describe('htmlToText', () => {
  it('converts paragraphs and lists', () => {
    expect(htmlToText('<p>a</p><ul><li>b</li></ul>')).toBe('a\n- b')
  })
  it('drops scripts and decodes entities', () => {
    expect(htmlToText('<script>x()</script><p>R&amp;D<br>team</p>')).toBe('R&D\nteam')
  })
})

describe('jsonLdDescription', () => {
  it('extracts the JobPosting description', () => {
    const html = `<script type="application/ld+json">{"@context":"x","@type":"Organization"}</script>
      <script type="application/ld+json">{"@type":"JobPosting","description":"<p>Build things</p>"}</script>`
    expect(jsonLdDescription(html)).toBe('Build things')
  })
  it('handles @graph and returns null when absent', () => {
    const g = `<script type="application/ld+json">{"@graph":[{"@type":"JobPosting","description":"hi"}]}</script>`
    expect(jsonLdDescription(g)).toBe('hi')
    expect(jsonLdDescription('<p>none</p>')).toBeNull()
  })
})

describe('fetchJd', () => {
  it('returns a freehire description without fetching', async () => {
    const { f, calls } = fakeFetch(() => new Response('', { status: 500 }))
    const jd = await fetchJd({ source: 'freehire', sourceId: 's', url: 'https://x', description: 'the jd' }, f)
    expect(jd).toBe('the jd')
    expect(calls).toHaveLength(0)
  })

  it('uses the arbeitnow description when it is long enough after htmlToText', async () => {
    const { f, calls } = fakeFetch(() => new Response('', { status: 500 }))
    const jd = await fetchJd(
      { source: 'arbeitnow', sourceId: 's', url: 'https://x', description: `<p>${long}</p>` },
      f
    )
    expect(jd).toBe(long.trim())
    expect(calls).toHaveLength(0)
  })

  it('fetches the linkedin jobPosting endpoint and extracts the markup', async () => {
    const { f, calls } = fakeFetch(() => new Response(fx('linkedin-jd.html')))
    const jd = await fetchJd({ source: 'linkedin', sourceId: '4361562595', url: 'https://x' }, f)
    expect(calls[0]).toBe('https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/4361562595')
    expect(jd).toContain('Avelios')
    expect(jd).not.toContain('<')
  })

  it('tries arbeitsagentur jobdetails then falls back to the generic url fetch', async () => {
    const refnr = '10001-1234567890-S'
    const { f, calls } = fakeFetch((u) =>
      u.includes('/jobdetails/') ? new Response('', { status: 404 }) : new Response(`<html><body><p>${long}</p></body></html>`)
    )
    const jd = await fetchJd({ source: 'arbeitsagentur', sourceId: refnr, url: 'https://jobs.example/1' }, f)
    expect(calls[0]).toContain(`/jobdetails/${Buffer.from(refnr).toString('base64')}`)
    expect(calls[1]).toBe('https://jobs.example/1')
    expect(jd).toBe(long.trim())
  })

  it('uses stellenangebotsBeschreibung from arbeitsagentur jobdetails', async () => {
    const { f, calls } = fakeFetch(() =>
      new Response(JSON.stringify({ stellenangebotsBeschreibung: long }))
    )
    const jd = await fetchJd({ source: 'arbeitsagentur', sourceId: 'r', url: 'https://jobs.example/1' }, f)
    expect(calls).toHaveLength(1)
    expect(jd).toBe(long.trim())
  })

  it('generic fetch prefers JSON-LD and returns null when short, non-200 or throwing', async () => {
    const ld = `<script type="application/ld+json">{"@type":"JobPosting","description":"${long}"}</script>`
    const ok = fakeFetch(() => new Response(`<html>${ld}<body>other</body></html>`))
    expect(await fetchJd({ source: 'arbeitnow', sourceId: 's', url: 'https://x' }, ok.f)).toBe(long.trim())
    const short = fakeFetch(() => new Response('<p>tiny</p>'))
    expect(await fetchJd({ source: 'arbeitnow', sourceId: 's', url: 'https://x' }, short.f)).toBeNull()
    const bad = fakeFetch(() => new Response('', { status: 404 }))
    expect(await fetchJd({ source: 'arbeitnow', sourceId: 's', url: 'https://x' }, bad.f)).toBeNull()
    const boom = (async () => {
      throw new Error('timeout')
    }) as unknown as typeof fetch
    expect(await fetchJd({ source: 'arbeitnow', sourceId: 's', url: 'https://x' }, boom)).toBeNull()
  })
})

const postedSpan = (text: string) =>
  `<span class="posted-time-ago__text topcard__flavor--metadata">\n        ${text}\n      </span>`

describe('isLinkedInRepost', () => {
  it('detects the Reposted marker in the posted-time element', () => {
    expect(isLinkedInRepost(postedSpan('Reposted 3 days ago'))).toBe(true)
    expect(isLinkedInRepost(postedSpan('reposted 1 week ago'))).toBe(true)
  })
  it('is false for a normal posting date or a missing element', () => {
    expect(isLinkedInRepost(postedSpan('2 days ago'))).toBe(false)
    expect(isLinkedInRepost('<p>We repost our values daily</p>')).toBe(false)
    expect(isLinkedInRepost('')).toBe(false)
  })
})

describe('fetchJdDetail', () => {
  it('flags a reposted linkedin job and still returns its JD', async () => {
    const { f } = fakeFetch(() => new Response(postedSpan('Reposted 3 days ago') + fx('linkedin-jd.html')))
    const d = await fetchJdDetail({ source: 'linkedin', sourceId: '1', url: 'https://x' }, f)
    expect(d.reposted).toBe(true)
    expect(d.text).toContain('Avelios')
  })
  it('does not flag a normal linkedin job', async () => {
    const { f } = fakeFetch(() => new Response(postedSpan('2 days ago') + fx('linkedin-jd.html')))
    const d = await fetchJdDetail({ source: 'linkedin', sourceId: '1', url: 'https://x' }, f)
    expect(d.reposted).toBe(false)
    expect(d.text).toContain('Avelios')
  })
  it('never flags non-linkedin sources', async () => {
    const { f } = fakeFetch(() => new Response('', { status: 500 }))
    const d = await fetchJdDetail({ source: 'freehire', sourceId: 's', url: 'https://x', description: 'the jd' }, f)
    expect(d).toEqual({ text: 'the jd', reposted: false })
  })
})

describe('germantechjobs JD', () => {
  it('reads the JD from the embedded window.__detailedJob JSON', async () => {
    const { f, calls } = fakeFetch(() => new Response(fx('germantechjobs-job.html')))
    const jd = await fetchJd(
      { source: 'germantechjobs', sourceId: 'x', url: 'https://germantechjobs.de/jobs/Femna-Health-AI-Engineer-mwd' },
      f
    )
    expect(calls).toEqual(['https://germantechjobs.de/jobs/Femna-Health-AI-Engineer-mwd'])
    expect(jd).toContain('Wir sind FEMNA')
    expect(jd).toContain('Mehrjährige Erfahrung als AI Engineer')
    expect(jd).not.toContain('enable JavaScript')
    expect(jd).not.toContain('<')
  })
  it('returns null when the page has no embedded job and no readable text', async () => {
    const { f } = fakeFetch(() => new Response('<html><body>You need to enable JavaScript</body></html>'))
    expect(await fetchJd({ source: 'germantechjobs', sourceId: 'x', url: 'https://germantechjobs.de/jobs/y' }, f)).toBeNull()
  })
})

describe('germantechjobs offline job', () => {
  it('flags a job page that was redirected to a category listing', async () => {
    const listing = '<html><body><div id="root"></div><script>window.__detailedJob = "JOB_PLACEHOLDER"</script></body></html>'
    const { f } = fakeFetch(() => new Response(listing))
    const d = await fetchJdDetail({ source: 'germantechjobs', sourceId: 'x', url: 'https://germantechjobs.de/jobs/Gone-Job' }, f)
    expect(d).toEqual({ text: null, reposted: false, offline: true })
  })
  it('does not flag a live job page', async () => {
    const { f } = fakeFetch(() => new Response(fx('germantechjobs-job.html')))
    const d = await fetchJdDetail({ source: 'germantechjobs', sourceId: 'x', url: 'https://germantechjobs.de/jobs/Femna' }, f)
    expect(d.offline).toBe(false)
    expect(d.text).toContain('Wir sind FEMNA')
  })
})

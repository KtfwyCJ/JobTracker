import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { verifyGermanTechJobs } from '../sources/germantechjobs'
import { germanTechJobsPage } from '../jd'

const fixture = fs.readFileSync(path.join(__dirname, '../__fixtures__/germantechjobs-job.html'), 'utf8')
/** The real fixture page, with its createdAt swapped. */
const pageCreated = (iso: string) => fixture.replace('2026-09-09T12:06:25.268Z', iso)
const OFFLINE = '<script>window.__detailedJob = "JOB_PLACEHOLDER"</script>'
const job = (url: string, over: Record<string, unknown> = {}) => ({
  key: url, source: 'germantechjobs' as const, url, postedAt: '2026-12-07T20:30:48.257Z', description: undefined as string | undefined, ...over,
})

describe('germanTechJobsPage', () => {
  it('reads createdAt and the JD from a live job page', () => {
    const p = germanTechJobsPage(fixture)
    expect(p.offline).toBe(false)
    expect(p.createdAt).toBe('2026-09-09T12:06:25.268Z')
    expect(p.text).toContain('Wir sind FEMNA')
  })
  it('flags the listing placeholder as offline', () => {
    expect(germanTechJobsPage(OFFLINE)).toEqual({ text: null, createdAt: '', offline: true })
  })
})

describe('verifyGermanTechJobs', () => {
  const cutoff = Date.parse('2026-12-04T00:00:00.000Z')
  const pages: Record<string, string | Error> = {
    'https://gtj/old': pageCreated('2026-10-01T09:00:00.000Z'),
    'https://gtj/new': pageCreated('2026-12-05T09:00:00.000Z'),
    'https://gtj/gone': OFFLINE,
    'https://gtj/down': new Error('timeout'),
  }
  const calls: string[] = []
  const f = (async (u: string) => {
    calls.push(u)
    const p = pages[u]
    if (p instanceof Error) throw p
    return new Response(p)
  }) as unknown as typeof fetch

  it('uses the real first-posted date, drops old and offline jobs, leaves other sources alone', async () => {
    calls.length = 0
    const out = await verifyGermanTechJobs(
      [job('https://gtj/old'), job('https://gtj/new'), job('https://gtj/gone'), job('https://gtj/down'), job('https://li/x', { source: 'linkedin' })],
      f,
      cutoff,
    )
    expect(out.map((j) => j.url)).toEqual(['https://gtj/new', 'https://gtj/down', 'https://li/x'])
    const fresh = out.find((j) => j.url === 'https://gtj/new')!
    expect(fresh.postedAt).toBe('2026-12-05T09:00:00.000Z')
    expect(fresh.description).toContain('Wir sind FEMNA')
    // could not verify → kept, but the refresh date is not trusted
    expect(out.find((j) => j.url === 'https://gtj/down')!.postedAt).toBe('')
    expect(calls).not.toContain('https://li/x')
  })
})

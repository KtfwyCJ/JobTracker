import { describe, it, expect } from 'vitest'
import { formatScanTime, sourceLabel, groupJobs, pushStatusText, locationText, rankMarkers } from '../../../_components/explore/jobScanView'
import type { ScanJob } from '../types'

const job = (over: Partial<ScanJob>): ScanJob => ({
  key: 'k', title: 't', company: 'c', locations: [], url: '', source: 'linkedin', sourceId: '1',
  postedAt: '', fit: 'High', selected: true, preferred: false, ...over,
})
const rank = (total: number, excluded = false) => ({ total, excluded }) as unknown as NonNullable<ScanJob['rank']>

describe('jobScanView', () => {
  it('formats local time as MM-DD HH:mm', () => {
    const d = new Date(2026, 11, 7, 9, 5)
    expect(formatScanTime(d.toISOString())).toBe('12-07 09:05')
    expect(formatScanTime(null)).toBe('')
    expect(formatScanTime('garbage')).toBe('')
  })

  it('maps source labels', () => {
    expect(sourceLabel('linkedin')).toBe('LinkedIn')
    expect(sourceLabel('freehire')).toBe('freehire')
    expect(sourceLabel('arbeitsagentur')).toBe('BA')
    expect(sourceLabel('arbeitnow')).toBe('Arbeitnow')
  })

  it('formats locations', () => {
    expect(locationText([])).toBe('')
    expect(locationText(['Berlin'])).toBe('Berlin')
    expect(locationText(['Berlin', 'Munich', 'Hamburg'])).toBe('Berlin (+2)')
  })

  it('groups jobs and sorts ranked by total desc', () => {
    const g = groupJobs([
      job({ key: 'a' }),
      job({ key: 'b', rank: rank(60) }),
      job({ key: 'c', rank: rank(80) }),
      job({ key: 'd', rank: rank(10, true) }),
      job({ key: 'e', rankError: 'boom' }),
    ])
    expect(g.unranked.map((j) => j.key)).toEqual(['a'])
    expect(g.ranked.map((j) => j.key)).toEqual(['c', 'b'])
    expect(g.excluded.map((j) => j.key)).toEqual(['d'])
    expect(g.errored.map((j) => j.key)).toEqual(['e'])
  })

  it('push status text', () => {
    expect(pushStatusText(null)).toBe('未推送')
    const d = new Date(2026, 11, 7, 14, 30)
    expect(pushStatusText(d.toISOString())).toBe('已推送 ✓ 12-07 14:30')
  })

  it('📍 marks preferred location only, not a location FLAG', () => {
    const base = { flagged: false, urgent: false, location: { verdict: 'FLAG', note: 'x' } }
    const r = base as unknown as NonNullable<ScanJob['rank']>
    expect(rankMarkers(job({ rank: r, preferred: true }))).toEqual(['📍'])
    expect(rankMarkers(job({ rank: r, preferred: false }))).toEqual([])
  })
})

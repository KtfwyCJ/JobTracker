import { describe, it, expect } from 'vitest'
import {
  formatScanTime, sourceLabel, groupJobs, pushStatusText, locationText, rankMarkers,
  formatPosted, filterByAge, sourceBadge, rankAllNeedsConfirm, interruptedNotice, showPushConfirm, SCAN_WINDOWS, tickSummary, toLocalInputValue, localInputToIso, displayReason } from '../../../_components/explore/jobScanView'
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
    expect(pushStatusText(null)).toBe('Not pushed')
    const d = new Date(2026, 11, 7, 14, 30)
    expect(pushStatusText(d.toISOString())).toBe('Pushed ✓ 12-07 14:30')
  })

  it('📍 marks preferred location only, not a location FLAG', () => {
    const base = { flagged: false, urgent: false, location: { verdict: 'FLAG', note: 'x' } }
    const r = base as unknown as NonNullable<ScanJob['rank']>
    expect(rankMarkers(job({ rank: r, preferred: true }))).toEqual(['📍'])
    expect(rankMarkers(job({ rank: r, preferred: false }))).toEqual([])
  })

  it('formatPosted: Today / Nd ago / MM-DD / Date unknown', () => {
    const now = new Date(2026, 11, 7, 9, 0)
    expect(formatPosted(new Date(2026, 11, 7, 0, 5).toISOString(), now)).toBe('Today')
    expect(formatPosted(new Date(2026, 11, 7, 23, 0).toISOString(), now)).toBe('Today')
    expect(formatPosted(new Date(2026, 11, 6, 23, 59).toISOString(), now)).toBe('1d ago')
    expect(formatPosted(new Date(2026, 10, 30, 12, 0).toISOString(), now)).toBe('7d ago')
    expect(formatPosted(new Date(2026, 10, 29, 12, 0).toISOString(), now)).toBe('11-29')
    expect(formatPosted(new Date(2025, 0, 3).toISOString(), now)).toBe('01-03')
    expect(formatPosted('', now)).toBe('Date unknown')
    expect(formatPosted('garbage', now)).toBe('Date unknown')
  })

  it('sourceBadge warns on an ok source that returned 0', () => {
    expect(sourceBadge({ source: 'linkedin', status: 'ok', count: 12 })).toEqual({ text: 'LinkedIn 12 ✓', tone: 'ok', title: undefined })
    expect(sourceBadge({ source: 'freehire', status: 'ok', count: 0 })).toEqual({ text: 'freehire 0 ⚠', tone: 'warn', title: 'This source returned 0 jobs' })
    expect(sourceBadge({ source: 'linkedin', status: 'blocked', count: 5, error: 'Some requests were rate-limited' })).toEqual({ text: 'LinkedIn 5 blocked', tone: 'warn', title: 'Some requests were rate-limited' })
    expect(sourceBadge({ source: 'arbeitnow', status: 'blocked', count: 0, error: 'HTTP 429' })).toEqual({ text: 'Arbeitnow blocked', tone: 'warn', title: 'HTTP 429' })
    expect(sourceBadge({ source: 'arbeitsagentur', status: 'error', count: 0, error: 'boom' })).toEqual({ text: 'BA error', tone: 'error', title: 'boom' })
  })

  it('Rank all asks for confirmation above 30 calls', () => {
    expect(rankAllNeedsConfirm(30)).toBe(false)
    expect(rankAllNeedsConfirm(31)).toBe(true)
  })

  it('interruptedNotice depends on which phase died', () => {
    expect(interruptedNotice('ranking')).toEqual({ message: 'The last ranking was interrupted', action: 'resume' })
    expect(interruptedNotice('scanning')).toEqual({ message: 'The last scan was interrupted. Please scan again.', action: null })
    expect(interruptedNotice('pushing')).toEqual({ message: 'The last push may or may not have gone out. Check your inbox.', action: 'markPushed' })
    expect(interruptedNotice(undefined)).toEqual({ message: 'The last task was interrupted', action: null })
  })

  it('push confirm only when ranked with something to push', () => {
    expect(showPushConfirm('ranked', 3)).toBe(true)
    expect(showPushConfirm('ranked', 0)).toBe(false)
    expect(showPushConfirm('pushed', 3)).toBe(false)
  })

  it('scan windows', () => {
    expect(SCAN_WINDOWS).toEqual([
      { days: 1, label: '24 hours' },
      { days: 3, label: '3 days' },
      { days: 7, label: '7 days' },
      { days: 14, label: '14 days' },
    ])
  })
  describe('filterByAge', () => {
    const now = new Date('2026-12-07T12:00:00Z')
    const ago = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString()
    const jobs = [
      job({ key: 'a', postedAt: ago(2) }),
      job({ key: 'b', postedAt: ago(48) }),
      job({ key: 'c', postedAt: ago(24 * 6) }),
      job({ key: 'd', postedAt: ago(24 * 10) }),
      job({ key: 'e', postedAt: '' }),
      job({ key: 'f', postedAt: 'garbage' }),
    ]
    const keys = (r: { visible: ScanJob[] }) => r.visible.map((j) => j.key)

    it('null keeps everything, undated included', () => {
      const r = filterByAge(jobs, null, now)
      expect(keys(r)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
      expect(r.hiddenUndated).toBe(0)
    })
    it('keeps jobs within 1/3/7 days and counts undated and invalid dates', () => {
      expect(keys(filterByAge(jobs, 1, now))).toEqual(['a'])
      expect(keys(filterByAge(jobs, 3, now))).toEqual(['a', 'b'])
      const r = filterByAge(jobs, 7, now)
      expect(keys(r)).toEqual(['a', 'b', 'c'])
      expect(r.hiddenUndated).toBe(2)
    })
    it('boundary is inclusive and future dates count as within', () => {
      const edge = job({ key: 'edge', postedAt: ago(24) })
      const over = job({ key: 'over', postedAt: new Date(now.getTime() - 24 * 3600_000 - 1).toISOString() })
      const future = job({ key: 'fut', postedAt: ago(-5) })
      expect(keys(filterByAge([edge, over, future], 1, now))).toEqual(['edge', 'fut'])
    })
  })
})

describe('tickSummary', () => {
  it('counter shows visible ticks over visible rows; Rank keys still include hidden ticks', () => {
    const a = job({ key: 'a' }), b = job({ key: 'b' }), c = job({ key: 'c' })
    const s = tickSummary([a, b, c], [a, b], new Set(['a', 'c', 'gone']))
    expect(s.tickedKeys).toEqual(['a', 'c'])
    expect(s.visibleTicked).toBe(1)
    expect(s.hiddenTicked).toBe(1)
    expect(s.counter).toBe('Selected 1 / 2')
  })
})

describe('datetime-local helpers', () => {
  it('round-trips a local date/time through ISO', () => {
    const local = '2026-12-07T12:00'
    const iso = localInputToIso(local)!
    expect(new Date(iso).getHours()).toBe(12)
    expect(new Date(iso).getDate()).toBe(7)
    expect(toLocalInputValue(iso)).toBe(local)
  })
  it('rejects empty or invalid input', () => {
    expect(localInputToIso('')).toBeNull()
    expect(localInputToIso('not a date')).toBeNull()
    expect(toLocalInputValue('')).toBe('')
  })
})

describe('displayReason', () => {
  it('translates reasons stored by older (Chinese) versions', () => {
    expect(displayReason('JD 获取失败')).toBe('Could not fetch the JD')
    expect(displayReason('岗位已下线')).toBe('Job is no longer online')
    expect(displayReason('LinkedIn 重新发布（Reposted）')).toBe('Reposted on LinkedIn')
    expect(displayReason('语言 FAIL: fließend Deutsch；地点 FAIL: Paris')).toBe('Language FAIL: fließend Deutsch; Location FAIL: Paris')
    expect(displayReason('身份 FAIL: citizens only')).toBe('Eligibility FAIL: citizens only')
  })
  it('leaves English text and null alone', () => {
    expect(displayReason('Language FAIL: C1')).toBe('Language FAIL: C1')
    expect(displayReason(null)).toBe('')
  })
})

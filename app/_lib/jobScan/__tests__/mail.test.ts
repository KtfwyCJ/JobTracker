import { describe, it, expect } from 'vitest'
import { buildEmail, gradeEmoji, missingMailEnv } from '../mail'
import type { Grade, RankResult, ScanJob } from '../types'

function rank(over: Partial<RankResult> = {}): RankResult {
  return {
    eligibility: { verdict: 'PASS', quote: '' },
    language: { verdict: 'PASS', quote: '' },
    location: { verdict: 'PASS', note: '' },
    technical: 80,
    experience: 80,
    career: 80,
    strengths: ['Python 经验'],
    gaps: ['缺少 Kubernetes'],
    deadline: null,
    total: 80,
    grade: 'Good Fit',
    excluded: false,
    excludedReason: null,
    flagged: false,
    urgent: false,
    ...over,
  }
}

function job(title: string, over: Partial<ScanJob> = {}, r: Partial<RankResult> | null = {}): ScanJob {
  return {
    key: title,
    title,
    company: 'Acme',
    locations: ['Berlin'],
    url: `https://example.com/${encodeURIComponent(title)}`,
    source: 'linkedin',
    sourceId: title,
    postedAt: '2026-12-01',
    fit: 'High',
    selected: true,
    preferred: false,
    ...(r ? { rank: rank(r) } : {}),
    ...over,
  }
}

const many = (n: number, grade: Grade, total: number) =>
  Array.from({ length: n }, (_, i) => job(`${grade}-${i}`, {}, { grade, total }))

describe('missingMailEnv', () => {
  it('lists all three names when empty', () => {
    expect(missingMailEnv({} as NodeJS.ProcessEnv)).toEqual(['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'JOB_SCAN_MAIL_TO'])
  })
  it('returns empty when all set', () => {
    expect(missingMailEnv({ GMAIL_USER: 'a', GMAIL_APP_PASSWORD: 'b', JOB_SCAN_MAIL_TO: 'c' } as unknown as NodeJS.ProcessEnv)).toEqual([])
  })
})

describe('buildEmail', () => {
  it('subject counts only non-excluded Strong and Good', () => {
    const jobs = [
      ...many(3, 'Strong Fit', 90),
      ...many(5, 'Good Fit', 75),
      ...many(2, 'Moderate Fit', 60),
      job('ex', {}, { grade: 'Strong Fit', total: 95, excluded: true, excludedReason: '语言不符' }),
    ]
    expect(buildEmail(jobs, '2026-12-07', false).subject).toBe('岗位推送 2026-12-07 · 3 Strong / 5 Good')
  })

  it('shows zeros', () => {
    expect(buildEmail([], '2026-12-07', false).subject).toBe('岗位推送 2026-12-07 · 0 Strong / 0 Good')
  })

  it('orders by sortRanked and shows details', () => {
    const jobs = [
      job('Low', {}, { total: 50, grade: 'Weak Fit' }),
      job('High', { preferred: true }, { total: 92, grade: 'Strong Fit', urgent: true }),
    ]
    const { text, html } = buildEmail(jobs, '2026-12-07', false)
    expect(text.indexOf('High')).toBeLessThan(text.indexOf('Low'))
    for (const s of ['92', 'Strong Fit', '🔥', '📍', 'Acme', 'Berlin', 'https://example.com/High', 'Python 经验', '缺少 Kubernetes']) {
      expect(text).toContain(s)
      expect(html).toContain(s)
    }
  })

  it('shows flag marker with quote', () => {
    const j = job('F', {}, { flagged: true, language: { verdict: 'FLAG', quote: 'fluent German preferred' } })
    const { text } = buildEmail([j], '2026-12-07', false)
    expect(text).toContain('⚠ 语言: "fluent German preferred"')
  })

  it('lists excluded under 已排除 and omits unranked', () => {
    const jobs = [
      job('Gone', {}, { excluded: true, excludedReason: '需要德语 C1' }),
      job('NoRank', {}, null),
      job('Err', { rankError: 'boom' }, { total: 99 }),
    ]
    const { text } = buildEmail(jobs, '2026-12-07', false)
    expect(text).toContain('已排除')
    expect(text).toContain('Gone · Acme — 需要德语 C1')
    expect(text).not.toContain('NoRank')
    expect(text).not.toContain('Err')
  })

  it('adds career goals warning only when missing', () => {
    const w = '职业目标未填写，职业方向分数参考性低'
    expect(buildEmail([], 'd', true).text).toContain(w)
    expect(buildEmail([], 'd', true).html).toContain(w)
    expect(buildEmail([], 'd', false).text).not.toContain(w)
  })

  it('escapes html', () => {
    const j = job('<script>alert(1)</script>', { url: 'https://x.com/?a=1&b="2"' }, {})
    const { html } = buildEmail([j], 'd', false)
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('href="https://x.com/?a=1&amp;b=&quot;2&quot;"')
  })
})

describe('buildEmail summary table', () => {
  const jobs = [
    job('Low', { company: 'Beta GmbH' }, { total: 50, grade: 'Weak Fit' }),
    job('High', { company: 'Alpha AG' }, { total: 92, grade: 'Strong Fit' }),
    job('Gone', {}, { excluded: true, excludedReason: '需要德语 C1' }),
  ]

  it('opens the html with a job / company / link table in ranked order, before the details', () => {
    const { html } = buildEmail(jobs, '2026-12-07', false)
    const table = html.slice(html.indexOf('<table'), html.indexOf('</table>'))
    expect(html.indexOf('<table')).toBeGreaterThan(-1)
    for (const h of ['分数', '匹配', '岗位', '公司', '链接']) expect(table).toContain(h)
    expect(table).toMatch(/>92<\/td>/)
    expect(table).toMatch(/>50<\/td>/)
    expect(table).toContain('✅ Strong Fit')
    expect(table).toContain('🟠 Weak Fit')
    expect(table.indexOf('High')).toBeLessThan(table.indexOf('Low'))
    expect(table).toContain('Alpha AG')
    expect(table).toContain('href="https://example.com/High"')
    expect(table).not.toContain('Gone')
    // table comes before the first detail block
    expect(html.indexOf('</table>')).toBeLessThan(html.indexOf('优势'))
  })

  it('puts a numbered summary at the top of the text version', () => {
    const { text } = buildEmail(jobs, '2026-12-07', false)
    const lines = text.split('\n')
    const first = lines.findIndex((l) => l.startsWith('1. '))
    expect(lines[first]).toBe('1. 92 ✅ Strong Fit · High — Alpha AG — https://example.com/High')
    expect(lines[first + 1]).toBe('2. 50 🟠 Weak Fit · Low — Beta GmbH — https://example.com/Low')
    expect(first).toBeLessThan(lines.findIndex((l) => l.startsWith('[92]')))
  })

  it('escapes table cells', () => {
    const { html } = buildEmail([job('<b>x</b>', { company: 'A&B' }, { total: 80 })], '2026-12-07', false)
    const table = html.slice(html.indexOf('<table'), html.indexOf('</table>'))
    expect(table).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(table).toContain('A&amp;B')
  })

  it('has no table when there are no results', () => {
    const { html } = buildEmail([jobs[2]], '2026-12-07', false)
    expect(html).not.toContain('<table')
  })
})

describe('gradeEmoji', () => {
  it('maps every grade to its emoji', () => {
    expect(gradeEmoji('Strong Fit')).toBe('✅')
    expect(gradeEmoji('Good Fit')).toBe('👍')
    expect(gradeEmoji('Moderate Fit')).toBe('🟡')
    expect(gradeEmoji('Weak Fit')).toBe('🟠')
    expect(gradeEmoji('Poor Fit')).toBe('❌')
  })
})

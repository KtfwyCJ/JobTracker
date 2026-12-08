import { describe, it, expect } from 'vitest'
import { weightedTotal, gradeFor, finalizeRank, sortRanked, rankJob, RANK_SCHEMA } from '../rank'
import { LlmError, type CallModel } from '../../resume/llm'
import type { RankResult, ScanJob } from '../types'

const NOW = new Date(2026, 11, 7, 12, 0, 0)

const raw = (over: Record<string, unknown> = {}) => ({
  eligibility: { verdict: 'PASS', quote: '' },
  language: { verdict: 'PASS', quote: '' },
  location: { verdict: 'PASS', note: '' },
  technical: 85,
  experience: 75,
  career: 80,
  strengths: ['a'],
  gaps: ['b'],
  deadline: null,
  ...over,
})

describe('weightedTotal / gradeFor', () => {
  it('applies 35/30/35 weights and rounds', () => {
    expect(weightedTotal({ technical: 85, experience: 75, career: 80 })).toBe(80)
  })
  it('maps grade boundaries', () => {
    const g = (n: number) => gradeFor(n)
    expect([75, 74, 60, 59, 45, 44, 30, 29].map(g)).toEqual([
      'Strong Fit', 'Good Fit', 'Good Fit', 'Moderate Fit', 'Moderate Fit', 'Weak Fit', 'Weak Fit', 'Poor Fit',
    ])
  })
})

describe('finalizeRank', () => {
  it('excludes on language FAIL with quote', () => {
    const r = finalizeRank(raw({ language: { verdict: 'FAIL', quote: 'fließend Deutsch' } }), NOW)
    expect(r.excluded).toBe(true)
    expect(r.excludedReason).toBe('Language FAIL: fließend Deutsch')
  })
  it('excludes on eligibility FAIL', () => {
    const r = finalizeRank(raw({ eligibility: { verdict: 'FAIL', quote: 'EU citizens only' } }), NOW)
    expect(r.excluded).toBe(true)
    expect(r.excludedReason).toContain('Eligibility')
  })
  it('excludes on location FAIL and joins several reasons', () => {
    const r = finalizeRank(
      raw({ location: { verdict: 'FAIL', note: 'on-site Paris' }, language: { verdict: 'FAIL', quote: 'C1' } }),
      NOW,
    )
    expect(r.excludedReason).toBe('Language FAIL: C1; Location FAIL: on-site Paris')
  })
  it('UNVERIFIED eligibility alone is neither excluded nor flagged', () => {
    const r = finalizeRank(raw({ eligibility: { verdict: 'UNVERIFIED', quote: '' } }), NOW)
    expect(r.excluded).toBe(false)
    expect(r.flagged).toBe(false)
    expect(r.excludedReason).toBeNull()
  })
  it('any FLAG sets flagged', () => {
    expect(finalizeRank(raw({ location: { verdict: 'FLAG', note: 'hybrid' } }), NOW).flagged).toBe(true)
  })
  it('computes urgent from deadline', () => {
    expect(finalizeRank(raw({ deadline: '2026-12-12' }), NOW).urgent).toBe(true)
    expect(finalizeRank(raw({ deadline: '2026-12-14' }), NOW).urgent).toBe(true)
    expect(finalizeRank(raw({ deadline: '2026-12-15' }), NOW).urgent).toBe(false)
    expect(finalizeRank(raw({ deadline: '2026-12-06' }), NOW).urgent).toBe(false)
    expect(finalizeRank(raw({ deadline: null }), NOW).urgent).toBe(false)
  })
  it('treats an unparseable deadline as null', () => {
    const r = finalizeRank(raw({ deadline: 'soon' }), NOW)
    expect(r.deadline).toBeNull()
    expect(r.urgent).toBe(false)
  })
  it('fills total and grade', () => {
    const r = finalizeRank(raw(), NOW)
    expect(r.total).toBe(80)
    expect(r.grade).toBe('Strong Fit')
  })
  it('rejects malformed model output', () => {
    const bad = [
      raw({ technical: 140 }),
      raw({ career: undefined }),
      raw({ strengths: 'x' }),
      raw({ strengths: ['a', 'b', 'c', 'd'] }),
      raw({ gaps: [] }),
      raw({ language: { verdict: 'MAYBE', quote: '' } }),
      null,
    ]
    for (const b of bad) expect(() => finalizeRank(b, NOW)).toThrow(LlmError)
  })
})

const rr = (total: number, o: Partial<RankResult> = {}): RankResult => ({
  ...finalizeRank(raw(), NOW),
  total,
  ...o,
})
const job = (key: string, o: Partial<ScanJob> = {}): ScanJob => ({
  key, title: key, company: 'c', locations: [], url: '', source: 'linkedin', sourceId: key,
  postedAt: '', fit: 'High', selected: true, preferred: false, ...o,
})

describe('sortRanked', () => {
  it('orders ranked by total, then urgent, then preferred; unranked/error next; excluded last', () => {
    const jobs = [
      job('excl', { rank: rr(99, { excluded: true }) }),
      job('unranked'),
      job('err', { rankError: 'boom' }),
      job('low', { rank: rr(50) }),
      job('tiePref', { rank: rr(70), preferred: true }),
      job('tieUrgent', { rank: rr(70, { urgent: true }) }),
      job('tiePlain', { rank: rr(70) }),
      job('high', { rank: rr(90) }),
    ]
    const out = sortRanked(jobs).map(j => j.key)
    expect(out).toEqual(['high', 'tieUrgent', 'tiePref', 'tiePlain', 'low', 'unranked', 'err', 'excl'])
    expect(jobs[0].key).toBe('excl')
  })
})

describe('rankJob', () => {
  it('builds prompts and finalizes the result', async () => {
    let seen: { system: string; user: string } | null = null
    const call: CallModel = async args => {
      seen = args
      return raw()
    }
    const j = job('x', { title: 'Backend Dev', company: 'Acme', locations: ['Berlin', 'Munich'] })
    const r = await rankJob(j, 'J'.repeat(13000), 'PROFILE_TEXT', call)
    expect(r.total).toBe(80)
    expect(seen!.system).toContain('PROFILE_TEXT')
    expect(seen!.system).toContain(
      'German required as a job condition above A2 (e.g. "fließend Deutsch", "German C1", "sehr gute Deutschkenntnisse") → language FAIL. "German is a plus / nice to have" → PASS.',
    )
    expect(seen!.system).toContain(
      'location: PASS / FLAG / FAIL. Germany (incl. Remote-DE) or Luxembourg → PASS; any other country → FAIL; frequent international travel required → FLAG.',
    )
    expect(seen!.system).not.toContain('partly remote')
    expect(seen!.system).toContain('German §16b residence permit')
    expect(seen!.system).toContain('Luxembourg postings that do not address work authorization → UNVERIFIED')
    expect(seen!.user).toContain('Backend Dev')
    expect(seen!.user).toContain('Acme')
    expect(seen!.user).toContain('Berlin')
    expect(seen!.user).toContain('Munich')
    expect(seen!.user).toContain('J'.repeat(12000))
    expect(seen!.user).not.toContain('J'.repeat(12001))
  })
})

describe('rankJob now', () => {
  it('judges urgency against the injected clock, not the wall clock', async () => {
    const call: CallModel = async () => raw({ deadline: '2030-01-05' })
    const j = { key: 'x', title: 't', company: 'c', locations: [], url: '', source: 'linkedin', sourceId: '1', postedAt: '', fit: 'High', selected: true, preferred: false } as ScanJob
    expect((await rankJob(j, 'jd', 'p', call, new Date(2030, 0, 1))).urgent).toBe(true)
    expect((await rankJob(j, 'jd', 'p', call, new Date(2029, 0, 1))).urgent).toBe(false)
  })
})

describe('RANK_SCHEMA', () => {
  it('avoids constraint keywords unsupported by structured output', () => {
    const banned = ['minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength', 'pattern']
    const walk = (n: unknown, path: string) => {
      if (Array.isArray(n)) return n.forEach((v, i) => walk(v, `${path}[${i}]`))
      if (n && typeof n === 'object') {
        for (const [k, v] of Object.entries(n)) {
          if (k !== 'properties') expect(banned, `${path}.${k}`).not.toContain(k)
          walk(v, `${path}.${k}`)
        }
      }
    }
    walk(RANK_SCHEMA, 'schema')
  })
})

describe('rankJob model options', () => {
  it('passes the model and effort through to the call', async () => {
    let seen: { model?: string; effort?: string } = {}
    const call = (async (args: { model?: string; effort: string }) => {
      seen = args
      return {
        eligibility: { verdict: 'PASS', quote: '' }, language: { verdict: 'PASS', quote: '' }, location: { verdict: 'PASS', note: '' },
        technical: 80, experience: 80, career: 80, strengths: ['s'], gaps: ['g'], deadline: null,
      }
    }) as never
    await rankJob({ title: 'T', company: 'C', locations: [] } as never, 'jd', 'p', call, new Date(), undefined, { model: 'claude-haiku-5-5', effort: 'medium' })
    expect(seen).toMatchObject({ model: 'claude-haiku-5-5', effort: 'medium' })
  })
})

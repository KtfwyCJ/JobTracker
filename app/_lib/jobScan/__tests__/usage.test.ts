import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addUsage, costOf, readUsage, usageSummary } from '../usage'
import { triageTitles } from '../triage'
import { rankJob } from '../rank'
import type { CallModel, TokenUsage } from '../../resume/llm'
import type { ScanJob } from '../types'

let root: string
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const u = (over: Partial<TokenUsage> = {}): TokenUsage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...over })

describe('costOf (Claude Opus 5.5 prices)', () => {
  it('prices input, output, cache reads and 5-minute cache writes', () => {
    expect(costOf(u({ input: 1_000_000 }))).toBeCloseTo(4)
    expect(costOf(u({ output: 1_000_000 }))).toBeCloseTo(20)
    expect(costOf(u({ cacheRead: 1_000_000 }))).toBeCloseTo(0.2)
    expect(costOf(u({ cacheWrite: 1_000_000 }))).toBeCloseTo(5)
    expect(costOf(u({ input: 2000, output: 1500, cacheRead: 3000 }))).toBeCloseTo(0.008 + 0.03 + 0.0006)
  })
})

describe('usage ledger', () => {
  const DEC = new Date(2026, 11, 8, 10)
  it('accumulates calls, tokens and cost per kind and month', () => {
    addUsage(root, 'rank', u({ input: 1000, output: 1000 }), DEC)
    addUsage(root, 'rank', u({ input: 1000, output: 1000, cacheRead: 3000 }), DEC)
    addUsage(root, 'triage', u({ input: 500, output: 200 }), DEC)
    const s = usageSummary(readUsage(root), DEC)
    expect(s.month).toBe('2026-12')
    expect(s.rank.calls).toBe(2)
    expect(s.rank.cost).toBeCloseTo(costOf(u({ input: 2000, output: 2000, cacheRead: 3000 })))
    expect(s.rank.avg).toBeCloseTo(s.rank.cost / 2)
    expect(s.triage.calls).toBe(1)
    expect(s.total).toBeCloseTo(s.rank.cost + s.triage.cost)
    expect(s.cacheHitRate).toBeCloseTo(3000 / (2500 + 3000))
  })
  it('keeps months apart and starts empty', () => {
    expect(usageSummary(readUsage(root), DEC).total).toBe(0)
    addUsage(root, 'rank', u({ output: 1000 }), new Date(2026, 10, 30))
    expect(usageSummary(readUsage(root), DEC).total).toBe(0)
  })
})

describe('triage and rank cache the system prompt and report usage', () => {
  it('triage', async () => {
    const seen: { cacheSystem?: boolean }[] = []
    const call: CallModel = async (args) => {
      seen.push(args)
      args.onUsage?.(u({ input: 10, output: 5 }))
      return { results: [{ index: 1, fit: 'High' }] }
    }
    const got: TokenUsage[] = []
    await triageTitles([{ key: 'k', title: 'AI Engineer', company: 'A' }], 'profile', call, undefined, (x) => got.push(x))
    expect(seen[0].cacheSystem).toBe(true)
    expect(got).toEqual([u({ input: 10, output: 5 })])
  })
  it('rank', async () => {
    let cache: boolean | undefined
    const call: CallModel = async (args) => {
      cache = args.cacheSystem
      args.onUsage?.(u({ cacheRead: 3000, output: 800 }))
      return {
        eligibility: { verdict: 'PASS', quote: '' }, language: { verdict: 'PASS', quote: '' }, location: { verdict: 'PASS', note: '' },
        technical: 80, experience: 80, career: 80, strengths: ['s'], gaps: ['g'], deadline: null,
      }
    }
    const got: TokenUsage[] = []
    const job = { title: 'AI Engineer', company: 'A', locations: ['Berlin'] } as unknown as ScanJob
    await rankJob(job, 'jd '.repeat(100), 'profile', call, new Date(), (x) => got.push(x))
    expect(cache).toBe(true)
    expect(got[0].cacheRead).toBe(3000)
  })
})

describe('per-model pricing and the two-stage summary', () => {
  const DEC = new Date(2026, 11, 8, 10)
  it('prices Haiku screening and Opus ranking separately; avg is per screened job', () => {
    addUsage(root, 'screen', u({ input: 1_000_000 }), DEC, 'claude-haiku-5-5')
    addUsage(root, 'screen', u({ input: 1_000_000 }), DEC, 'claude-haiku-5-5')
    addUsage(root, 'rank', u({ output: 1_000_000 }), DEC, 'claude-opus-5-5')
    const s = usageSummary(readUsage(root), DEC)
    expect(s.screen.cost).toBeCloseTo(0.2) // 2 x $0.10
    expect(s.rank.cost).toBeCloseTo(20)
    expect(s.rank.jobs).toBe(2)
    expect(s.rank.avg).toBeCloseTo(20.2 / 2)
    expect(s.total).toBeCloseTo(20.2)
  })
})

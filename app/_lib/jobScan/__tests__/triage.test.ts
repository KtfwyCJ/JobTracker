import { describe, it, expect } from 'vitest'
import { triageTitles } from '../triage'
import type { CallModel } from '../../resume/llm'

const mk = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ key: `k${i}`, title: `Title ${i}`, company: `Co ${i}` }))

const allHigh: CallModel = async ({ user }) => {
  const n = user.split('\n').filter(l => /^\d+\. /.test(l)).length
  return { results: Array.from({ length: n }, (_, i) => ({ index: i + 1, fit: 'High' })) }
}

describe('triageTitles', () => {
  it('batches 230 items into 3 calls and returns every key', async () => {
    let calls = 0
    const call: CallModel = async args => {
      calls++
      return allHigh(args)
    }
    const out = await triageTitles(mk(230), 'PROFILE', call)
    expect(calls).toBe(3)
    expect(out.size).toBe(230)
    expect(out.get('k229')).toBe('High')
  })

  it('reports onBatch(done, total) after each sequential batch, including failed ones', async () => {
    const seen: Array<[number, number]> = []
    let inFlight = 0
    const call: CallModel = async args => {
      inFlight++
      expect(inFlight).toBe(1)
      await new Promise(r => setTimeout(r, 1))
      inFlight--
      if (seen.length === 1) throw new Error('boom')
      return allHigh(args)
    }
    await triageTitles(mk(230), 'PROFILE', call, (done, total) => seen.push([done, total]))
    expect(seen).toEqual([[1, 3], [2, 3], [3, 3]])
  })

  it('maps missing, invalid, duplicate and out-of-range entries', async () => {
    const call: CallModel = async () => ({
      results: [
        { index: 1, fit: 'Low' },
        { index: 1, fit: 'High' },
        { index: 2, fit: 'Bogus' },
        { index: 9, fit: 'High' },
      ],
    })
    const out = await triageTitles(mk(3), 'P', call)
    expect(out.get('k0')).toBe('Low')
    expect(out.get('k1')).toBe('?')
    expect(out.get('k2')).toBe('?')
    expect(out.size).toBe(3)
  })

  it('marks a failed batch as ? while others still classify', async () => {
    let n = 0
    const call: CallModel = async args => {
      if (n++ === 1) throw new Error('boom')
      return allHigh(args)
    }
    const out = await triageTitles(mk(230), 'P', call)
    expect(out.get('k0')).toBe('High')
    expect(out.get('k100')).toBe('?')
    expect(out.get('k199')).toBe('?')
    expect(out.get('k200')).toBe('High')
  })

  it('collapses whitespace and newlines in title/company so numbering stays one line per job', async () => {
    let user = ''
    const call: CallModel = async (args) => {
      user = args.user
      return allHigh(args)
    }
    const items = [
      { key: 'a', title: 'Senior\n  Frontend   Engineer\n', company: ' Acme\r\nGmbH ' },
      { key: 'b', title: 'AI Engineer', company: 'Beta' },
    ]
    const out = await triageTitles(items, 'p', call)
    expect(user.split('\n')).toEqual(['1. Senior Frontend Engineer — Acme GmbH', '2. AI Engineer — Beta'])
    expect([...out.values()]).toEqual(['High', 'High'])
  })

  it('puts definitions and profile in the system prompt', async () => {
    let system = ''
    let schema: unknown
    const call: CallModel = async args => {
      system = args.system
      schema = args.schema
      return { results: [] }
    }
    await triageTitles(mk(1), 'MY PROFILE TEXT', call)
    expect(system).toContain('MY PROFILE TEXT')
    expect(system).toMatch(/High[^\n]*core of the role[^\n]*primary skills/)
    expect(system).toMatch(/Medium[^\n]*adjacent/)
    expect(system).toMatch(/Low[^\n]*lack/)
    expect(system).toMatch(/German/)
    expect(JSON.stringify(schema)).toContain('"High","Medium","Low"')
  })
})

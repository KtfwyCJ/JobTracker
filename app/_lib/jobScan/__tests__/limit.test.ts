import { describe, it, expect } from 'vitest'
import { pLimit } from '../limit'

describe('pLimit', () => {
  it('never runs more than n tasks at once and preserves results', async () => {
    const limit = pLimit(2)
    let active = 0
    let peak = 0
    const task = (v: number) => async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 5))
      active--
      return v
    }
    const out = await Promise.all([1, 2, 3, 4, 5].map((v) => limit(task(v))))
    expect(out).toEqual([1, 2, 3, 4, 5])
    expect(peak).toBe(2)
  })

  it('keeps going after a task rejects', async () => {
    const limit = pLimit(1)
    const a = limit(async () => {
      throw new Error('boom')
    })
    const b = limit(async () => 'ok')
    await expect(a).rejects.toThrow('boom')
    await expect(b).resolves.toBe('ok')
  })
})

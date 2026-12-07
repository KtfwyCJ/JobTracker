import { describe, it, expect } from 'vitest'
import { passesPublishedAfter } from '../postedFilter'

const min = Date.parse('2026-12-01T00:00:00')

describe('passesPublishedAfter (Watchlist date filter)', () => {
  it('no min date: everything passes, dated or not', () => {
    expect(passesPublishedAfter('', null, false)).toBe(true)
    expect(passesPublishedAfter('', null, true)).toBe(true)
  })

  it('dated postings are compared against the min date', () => {
    expect(passesPublishedAfter('2026-12-02T00:00:00Z', min, false)).toBe(true)
    expect(passesPublishedAfter('2026-11-20T00:00:00Z', min, true)).toBe(false)
  })

  it('undated board postings hide; undated company-ATS postings stay (ATS feeds may lack dates)', () => {
    expect(passesPublishedAfter('', min, false)).toBe(false)
    expect(passesPublishedAfter('', min, true)).toBe(true)
  })
})

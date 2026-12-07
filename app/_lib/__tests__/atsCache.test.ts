import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cachedCompanyAts } from '../atsCache'

let root = ''
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
})

function setup(cache: unknown, overrides?: unknown) {
  root = mkdtempSync(join(tmpdir(), 'ats-cache-'))
  writeFileSync(join(root, 'company-ats-cache.json'), JSON.stringify(cache))
  if (overrides !== undefined) writeFileSync(join(root, 'company-providers.json'), JSON.stringify(overrides))
  return root
}

describe('cachedCompanyAts', () => {
  it('overrides win over the detection cache', () => {
    const r = setup(
      { Acme: { platform: 'lever', board: 'acme-old' }, Beta: { platform: 'ashby', board: 'beta' } },
      { Acme: { platform: 'greenhouse', board: 'acme' } }
    )
    expect(cachedCompanyAts('Acme', r)).toEqual({ platform: 'greenhouse', board: 'acme' })
    expect(cachedCompanyAts('Beta', r)).toEqual({ platform: 'ashby', board: 'beta' })
  })

  it('missing company, cached null, or missing files -> null', () => {
    const r = setup({ Nope: null })
    expect(cachedCompanyAts('Nope', r)).toBeNull()
    expect(cachedCompanyAts('Unknown', r)).toBeNull()
    expect(cachedCompanyAts('Acme', join(r, 'does-not-exist'))).toBeNull()
  })
})

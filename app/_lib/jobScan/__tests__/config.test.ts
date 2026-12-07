import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { DEFAULT_CONFIG, loadScanConfig, loadProfilePrompt, parseScanDays } from '../config'

let root: string
let dir: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-config-'))
  dir = path.join(root, 'evidence', 'job-profile')
  fs.mkdirSync(dir, { recursive: true })
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('loadScanConfig', () => {
  it('returns defaults when the file is absent', () => {
    expect(loadScanConfig(root)).toEqual(DEFAULT_CONFIG)
  })

  it('merges partial JSON over defaults', () => {
    fs.writeFileSync(path.join(dir, 'scan-config.json'), JSON.stringify({ days: 7, queries: ['Foo'] }))
    const cfg = loadScanConfig(root)
    expect(cfg.days).toBe(7)
    expect(cfg.queries).toEqual(['Foo'])
    expect(cfg.nationwideLocation).toBe(DEFAULT_CONFIG.nationwideLocation)
    expect(cfg.directionWords).toEqual(DEFAULT_CONFIG.directionWords)
  })

  it('falls back to defaults on invalid JSON', () => {
    fs.writeFileSync(path.join(dir, 'scan-config.json'), '{not json')
    expect(loadScanConfig(root)).toEqual(DEFAULT_CONFIG)
  })
})

describe('loadProfilePrompt', () => {
  it('flags missing career goals when files are absent', () => {
    const r = loadProfilePrompt(root)
    expect(r.careerGoalsMissing).toBe(true)
    expect(r.text).toBe('')
  })

  it('flags placeholder-only career goals', () => {
    fs.writeFileSync(
      path.join(dir, 'job-evaluation.md'),
      '# Eval\n\n**Career goals:**\n\n## Career goals\n- [YOUR_CAREER_GOAL_1]\n- [YOUR_CAREER_GOAL_2]\n\n## Thresholds\n- x\n',
    )
    expect(loadProfilePrompt(root).careerGoalsMissing).toBe(true)
  })

  it('accepts real career goals and concatenates both files', () => {
    fs.writeFileSync(path.join(dir, 'candidate-profile.md'), 'Name: Test')
    fs.writeFileSync(
      path.join(dir, 'job-evaluation.md'),
      '# Eval\n\n## Career goals\n- AI Engineer\n- Software Engineer\n\n## Thresholds\n- x\n',
    )
    const r = loadProfilePrompt(root)
    expect(r.careerGoalsMissing).toBe(false)
    expect(r.text).toContain('# Candidate profile')
    expect(r.text).toContain('Name: Test')
    expect(r.text).toContain('# Job evaluation framework')
    expect(r.text.indexOf('Candidate profile')).toBeLessThan(r.text.indexOf('Job evaluation framework'))
  })
})

describe('parseScanDays', () => {
  it('accepts 1/3/7/14, defaults a missing value to 14, rejects anything else', () => {
    for (const d of [1, 3, 7, 14]) expect(parseScanDays({ days: d })).toBe(d)
    expect(parseScanDays({})).toBe(14)
    expect(parseScanDays(undefined)).toBe(14)
    expect(parseScanDays(null)).toBe(14)
    for (const bad of [0, 2, 30, '7', 7.5, -1, null]) expect(parseScanDays({ days: bad })).toBeNull()
  })
})

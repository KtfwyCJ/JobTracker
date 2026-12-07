import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  LOG_HEADER, parseLog, renderLog, readLog, writeLog, loggedKeys, upsertRows, formatLocations,
  type LogRow,
} from '../log'
import { dedupeKey } from '../normalize'

const row = (over: Partial<LogRow> = {}): LogRow => ({
  date: '2026-12-07', title: 'Backend Dev', company: 'Acme GmbH', location: 'Berlin (+1)',
  url: 'https://example.com/job/1', source: 'linkedin', fit: 'High', score: 82, grade: 'Strong Fit',
  pushedAt: '2026-12-07', ...over,
})

describe('log', () => {
  it('renders then parses back to equal rows', () => {
    const rows = [row(), row({ title: 'Other', score: null, grade: null, pushedAt: null })]
    expect(parseLog(renderLog(rows))).toEqual(rows)
  })

  it('starts with title heading and header', () => {
    const md = renderLog([])
    expect(md.startsWith('# 岗位扫描记录\n\n' + LOG_HEADER)).toBe(true)
  })

  it('round-trips pipes and backslashes; newline becomes a space', () => {
    const r = row({ company: 'A|B GmbH', title: 'Dev\nOps', location: 'C:\\x\\|y' })
    const md = renderLog([r])
    expect(md).toContain('A\\|B GmbH')
    const [back] = parseLog(md)
    expect(back.company).toBe('A|B GmbH')
    expect(back.title).toBe('Dev Ops')
    expect(back.location).toBe('C:\\x\\|y')
  })

  it('renders link cell and parses back to the url', () => {
    const md = renderLog([row()])
    expect(md).toContain('[link](https://example.com/job/1)')
    expect(parseLog(md)[0].url).toBe('https://example.com/job/1')
  })

  it('renders null score as an empty cell', () => {
    const md = renderLog([row({ score: null })])
    expect(md).toMatch(/\| High \|\s+\| Strong Fit \|/)
    expect(parseLog(md)[0].score).toBeNull()
  })

  it('ignores lines outside the table', () => {
    const md = '# 标题\n\nsome text | with | pipes\n\n' + renderLog([row()]) + '\ntrailing note\n'
    expect(parseLog(md)).toEqual([row()])
  })

  it('loggedKeys uses dedupeKey', () => {
    const keys = loggedKeys([row()])
    expect(keys.has(dedupeKey('Acme', 'Backend Dev (m/w/d)'))).toBe(true)
    expect(keys.size).toBe(1)
  })

  it('upsertRows replaces in place and appends new', () => {
    const a = row({ title: 'A' })
    const b = row({ title: 'B' })
    const out = upsertRows([a, b], [row({ title: 'A', score: 10 }), row({ title: 'C' })])
    expect(out.map((r) => r.title)).toEqual(['A', 'B', 'C'])
    expect(out[0].score).toBe(10)
  })

  it('formatLocations', () => {
    expect(formatLocations([])).toBe('')
    expect(formatLocations(['Berlin'])).toBe('Berlin')
    expect(formatLocations(['Berlin', 'Munich', 'Ulm'])).toBe('Berlin (+2)')
  })

  it('readLog returns [] when missing; writeLog creates dir and round-trips', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jobscan-'))
    expect(readLog(root)).toEqual([])
    writeLog([row()], root)
    expect(readLog(root)).toEqual([row()])
    expect(fs.readdirSync(path.join(root, 'job-scan'))).toEqual(['job-scan-log.md'])
    fs.rmSync(root, { recursive: true })
  })
})

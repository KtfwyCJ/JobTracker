import fs from 'node:fs'
import path from 'node:path'
import { dedupeKey } from './normalize'

export interface LogRow {
  date: string
  title: string
  company: string
  location: string
  url: string
  source: string
  fit: string
  score: number | null
  grade: string | null
  pushedAt: string | null
}

export const LOG_HEADER =
  '| 扫描日期 | 岗位 | 公司 | 地址 | 链接 | 来源 | 初筛 | 分数 | 等级 | 已推送 |'
const SEPARATOR = '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
const COLUMNS = 10

const escapeCell = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')

/** Split a table line on unescaped pipes and reverse the escapes. */
function splitRow(line: string): string[] {
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '\\' && i + 1 < line.length) {
      cur += line[i + 1]
      i++
    } else if (ch === '|') {
      cells.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  cells.push(cur)
  return cells.slice(1, -1).map((c) => c.trim())
}

export function formatLocations(locations: string[]): string {
  if (locations.length === 0) return ''
  return locations.length === 1 ? locations[0] : `${locations[0]} (+${locations.length - 1})`
}

export function parseLog(md: string): LogRow[] {
  const rows: LogRow[] = []
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith('|') || !line.endsWith('|')) continue
    const c = splitRow(line)
    if (c.length !== COLUMNS) continue
    if (c[0] === '扫描日期' || /^:?-+:?$/.test(c[0])) continue
    const link = /^\[link\]\((.*)\)$/.exec(c[4])
    rows.push({
      date: c[0],
      title: c[1],
      company: c[2],
      location: c[3],
      url: link ? link[1] : c[4],
      source: c[5],
      fit: c[6],
      score: c[7] === '' ? null : Number(c[7]),
      grade: c[8] === '' ? null : c[8],
      pushedAt: c[9] === '' ? null : c[9],
    })
  }
  return rows
}

export function renderLog(rows: LogRow[]): string {
  const lines = rows.map((r) => {
    const cells = [
      r.date, r.title, r.company, r.location,
      r.url ? `[link](${r.url})` : '',
      r.source, r.fit,
      r.score === null ? '' : String(r.score),
      r.grade ?? '', r.pushedAt ?? '',
    ].map(escapeCell)
    return `| ${cells.join(' | ')} |`
  })
  return `# 岗位扫描记录\n\n${[LOG_HEADER, SEPARATOR, ...lines].join('\n')}\n`
}

const logPath = (root: string) => path.join(root, 'job-scan', 'job-scan-log.md')

export function readLog(root: string = process.cwd()): LogRow[] {
  const file = logPath(root)
  if (!fs.existsSync(file)) return []
  return parseLog(fs.readFileSync(file, 'utf8'))
}

export function writeLog(rows: LogRow[], root: string = process.cwd()): void {
  const file = logPath(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, renderLog(rows), 'utf8')
  fs.renameSync(tmp, file)
}

export function loggedKeys(rows: LogRow[]): Set<string> {
  return new Set(rows.map((r) => dedupeKey(r.company, r.title)))
}

export function upsertRows(rows: LogRow[], updates: LogRow[]): LogRow[] {
  const out = [...rows]
  const index = new Map(out.map((r, i) => [dedupeKey(r.company, r.title), i]))
  for (const u of updates) {
    const k = dedupeKey(u.company, u.title)
    const i = index.get(k)
    if (i === undefined) {
      index.set(k, out.length)
      out.push(u)
    } else {
      out[i] = u
    }
  }
  return out
}

import fs from 'fs'
import path from 'path'

export interface ScanConfig {
  queries: string[]
  nationwideLocation: string
  preferredLocations: string[]
  directionWords: string[]
  days: number
  /** Per-run only: exact ISO cutoff ("posted after"); sources still get whole `days`. */
  since?: string
}

export const DEFAULT_CONFIG: ScanConfig = {
  queries: [
    'AI Engineer',
    'Software Engineer',
    'Full Stack Engineer',
    'Platform Engineer',
    'Frontend Engineer',
    'ML Engineer',
    'Applied AI Engineer',
    'Agent Engineer',
    'Developer Productivity Engineer',
    'React Developer',
    'TypeScript Developer',
  ],
  nationwideLocation: 'Germany',
  preferredLocations: ['Berlin', 'München', 'Stuttgart', 'Karlsruhe', 'Mannheim', 'Heidelberg', 'Freiburg'],
  directionWords: ['software', 'frontend', 'front-end', 'front end', 'full stack', 'full-stack', 'fullstack', 'platform', 'ai', 'ml', 'machine learning', 'agent', 'react', 'typescript', 'llm', 'developer productivity'],
  days: 14,
}

export const SCAN_DAYS = [1, 3, 7, 14] as const
export const DEFAULT_SCAN_DAYS = 14

/** Scan window from a request body: missing → 14, anything outside SCAN_DAYS → null (invalid). */
export function parseScanDays(body: unknown): number | null {
  const days = (body as { days?: unknown } | null | undefined)?.days
  if (days === undefined) return DEFAULT_SCAN_DAYS
  return (SCAN_DAYS as readonly unknown[]).includes(days) ? (days as number) : null
}

export const MAX_SINCE_DAYS = 30
const DAY_MS = 86_400_000

export type ScanWindow = { days: number; since: string | null } | { error: string }

/** Request body → scan window: { days: 1|3|7|14 } (default 14) or { since: ISO time within the last 30 days }. */
export function parseScanWindow(body: unknown, now: Date): ScanWindow {
  const b = (body ?? {}) as { days?: unknown; since?: unknown }
  if (b.since !== undefined) {
    const t = typeof b.since === 'string' ? Date.parse(b.since) : NaN
    if (Number.isNaN(t)) return { error: 'since must be a valid date/time' }
    if (t > now.getTime() + 60_000) return { error: 'since must not be in the future' }
    if (now.getTime() - t > MAX_SINCE_DAYS * DAY_MS) return { error: `since must be within the last ${MAX_SINCE_DAYS} days` }
    return { days: Math.max(1, Math.ceil((now.getTime() - t) / DAY_MS)), since: new Date(t).toISOString() }
  }
  const days = parseScanDays(body)
  return days === null ? { error: 'days must be 1, 3, 7 or 14' } : { days, since: null }
}

const PROFILE_DIR = path.join('evidence', 'job-profile')

function readIfExists(file: string): string {
  try {
    return fs.readFileSync(file, 'utf-8')
  } catch {
    return ''
  }
}

export function loadScanConfig(root: string = process.cwd()): ScanConfig {
  const raw = readIfExists(path.join(root, PROFILE_DIR, 'scan-config.json'))
  if (!raw) return { ...DEFAULT_CONFIG }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_CONFIG }
    return { ...DEFAULT_CONFIG, ...parsed }
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

function careerGoalsAreMissing(evaluation: string): boolean {
  const lines = evaluation.split('\n')
  const start = lines.findIndex((l) => /^#{2,4}\s+career goals\s*$/i.test(l.trim()))
  if (start === -1) return true
  const bullets: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break
    const m = line.match(/^\s*[-*]\s+(.*)$/)
    if (m) bullets.push(m[1].trim())
  }
  return !bullets.some((b) => b !== '' && !b.includes('['))
}

export function loadProfilePrompt(root: string = process.cwd()): { text: string; careerGoalsMissing: boolean } {
  const profile = readIfExists(path.join(root, PROFILE_DIR, 'candidate-profile.md'))
  const evaluation = readIfExists(path.join(root, PROFILE_DIR, 'job-evaluation.md'))
  const parts: string[] = []
  if (profile) parts.push(`# Candidate profile\n\n${profile.trim()}`)
  if (evaluation) parts.push(`# Job evaluation framework\n\n${evaluation.trim()}`)
  return { text: parts.join('\n\n'), careerGoalsMissing: careerGoalsAreMissing(evaluation) }
}

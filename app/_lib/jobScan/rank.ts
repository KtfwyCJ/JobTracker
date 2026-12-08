import { anthropicCall, LlmError, type CallModel, type TokenUsage } from '../resume/llm'
import type { Grade, RankResult, ScanJob } from './types'

const JD_LIMIT = 12000
const URGENT_DAYS = 7
const DAY_MS = 86400000

const GATE = ['PASS', 'FLAG', 'FAIL']
const ELIGIBILITY = ['PASS', 'FAIL', 'UNVERIFIED']

const score = { type: 'number', description: 'Integer 0-100' }
const list = { type: 'array', description: '1-3 items', items: { type: 'string' } }

export const RANK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['eligibility', 'language', 'location', 'technical', 'experience', 'career', 'strengths', 'gaps', 'deadline'],
  properties: {
    eligibility: {
      type: 'object',
      additionalProperties: false,
      required: ['verdict', 'quote'],
      properties: { verdict: { type: 'string', enum: ELIGIBILITY }, quote: { type: 'string' } },
    },
    language: {
      type: 'object',
      additionalProperties: false,
      required: ['verdict', 'quote'],
      properties: { verdict: { type: 'string', enum: GATE }, quote: { type: 'string' } },
    },
    location: {
      type: 'object',
      additionalProperties: false,
      required: ['verdict', 'note'],
      properties: { verdict: { type: 'string', enum: GATE }, note: { type: 'string' } },
    },
    technical: score,
    experience: score,
    career: score,
    strengths: list,
    gaps: list,
    deadline: { type: ['string', 'null'], description: 'Application deadline as YYYY-MM-DD, or null' },
  },
}

function systemPrompt(profile: string): string {
  return `You assess how well a job fits a candidate, from the job description (JD) and the candidate profile below.

Gates (quote the JD where possible):
- eligibility: PASS / FAIL / UNVERIFIED. FAIL if the JD requires work authorization or citizenship the candidate lacks; UNVERIFIED if the JD does not say. The candidate holds a German §16b residence permit, which does not automatically cover work in Luxembourg: Luxembourg postings that do not address work authorization → UNVERIFIED (never FAIL on silence).
- language: PASS / FLAG / FAIL. German required as a job condition above A2 (e.g. "fließend Deutsch", "German C1", "sehr gute Deutschkenntnisse") → language FAIL. "German is a plus / nice to have" → PASS. FLAG for ambiguous cases.
- location: PASS / FLAG / FAIL. Germany (incl. Remote-DE) or Luxembourg → PASS; any other country → FAIL; frequent international travel required → FLAG.

Scores, each 0-100:
- technical: overlap between the required tech stack and the candidate's skills.
- experience: seniority and years of experience against the candidate's background.
- career: how well the role advances the candidate's career direction.

Also return 1-3 strengths, 1-3 gaps, and the application deadline as YYYY-MM-DD (null if none). Do not compute a total or grade.

${profile}`
}

export function weightedTotal(s: { technical: number; experience: number; career: number }): number {
  return Math.round(s.technical * 0.35 + s.experience * 0.3 + s.career * 0.35)
}

export function gradeFor(total: number): Grade {
  if (total >= 75) return 'Strong Fit'
  if (total >= 60) return 'Good Fit'
  if (total >= 45) return 'Moderate Fit'
  if (total >= 30) return 'Weak Fit'
  return 'Poor Fit'
}

function obj(v: unknown, name: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new LlmError(`rank: ${name} is not an object`)
  return v as Record<string, unknown>
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function verdict<T extends string>(v: unknown, allowed: readonly T[], name: string): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) throw new LlmError(`rank: bad ${name} verdict`)
  return v as T
}

function num(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) throw new LlmError(`rank: bad ${name} score`)
  return v
}

function strings(v: unknown, name: string): string[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > 3 || v.some(s => typeof s !== 'string' || !s.trim())) {
    throw new LlmError(`rank: ${name} must be 1-3 non-empty strings`)
  }
  return v as string[]
}

function parseDate(v: unknown): Date | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim())
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(y, mo - 1, d)
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null
  return date
}

export const REPOST_REASON = 'Reposted on LinkedIn'
export const OFFLINE_REASON = 'Job is no longer online'

/** Exclusion result decided without a model call (no scores). */
function skippedRank(reason: string, flag: { reposted?: true; offline?: true }): RankResult {
  return {
    eligibility: { verdict: 'UNVERIFIED', quote: '' },
    language: { verdict: 'PASS', quote: '' },
    location: { verdict: 'PASS', note: '' },
    technical: 0,
    experience: 0,
    career: 0,
    strengths: [],
    gaps: [],
    deadline: null,
    total: 0,
    grade: 'Poor Fit',
    excluded: true,
    excludedReason: reason,
    flagged: false,
    urgent: false,
    ...flag,
  }
}

/** Exclusion result for a reposted LinkedIn job. */
export function repostRank(): RankResult {
  return skippedRank(REPOST_REASON, { reposted: true })
}

/** Exclusion result for a job whose page has been taken down. */
export function offlineRank(): RankResult {
  return skippedRank(OFFLINE_REASON, { offline: true })
}

export function finalizeRank(raw: unknown, now: Date = new Date()): RankResult {
  const o = obj(raw, 'output')
  const el = obj(o.eligibility, 'eligibility')
  const lang = obj(o.language, 'language')
  const loc = obj(o.location, 'location')
  const eligibility = { verdict: verdict(el.verdict, ELIGIBILITY as ['PASS', 'FAIL', 'UNVERIFIED'], 'eligibility'), quote: str(el.quote) }
  const language = { verdict: verdict(lang.verdict, GATE as ['PASS', 'FLAG', 'FAIL'], 'language'), quote: str(lang.quote) }
  const location = { verdict: verdict(loc.verdict, GATE as ['PASS', 'FLAG', 'FAIL'], 'location'), note: str(loc.note) }
  const technical = num(o.technical, 'technical')
  const experience = num(o.experience, 'experience')
  const career = num(o.career, 'career')
  const strengths = strings(o.strengths, 'strengths')
  const gaps = strings(o.gaps, 'gaps')

  const dl = parseDate(o.deadline)
  const deadline = dl ? (o.deadline as string).trim() : null
  let urgent = false
  if (dl) {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const days = Math.round((dl.getTime() - today.getTime()) / DAY_MS)
    urgent = days >= 0 && days <= URGENT_DAYS
  }

  const reasons: string[] = []
  if (eligibility.verdict === 'FAIL') reasons.push(`Eligibility FAIL: ${eligibility.quote}`)
  if (language.verdict === 'FAIL') reasons.push(`Language FAIL: ${language.quote}`)
  if (location.verdict === 'FAIL') reasons.push(`Location FAIL: ${location.note}`)

  const total = weightedTotal({ technical, experience, career })
  return {
    eligibility,
    language,
    location,
    technical,
    experience,
    career,
    strengths,
    gaps,
    deadline,
    total,
    grade: gradeFor(total),
    excluded: reasons.length > 0,
    excludedReason: reasons.length > 0 ? reasons.join('; ') : null,
    flagged: language.verdict === 'FLAG' || location.verdict === 'FLAG',
    urgent,
  }
}

function bucket(j: ScanJob): number {
  if (!j.rank || j.rankError) return 1
  return j.rank.excluded ? 2 : 0
}

export function sortRanked(jobs: ScanJob[]): ScanJob[] {
  return [...jobs].sort((a, b) => {
    const ba = bucket(a)
    const bb = bucket(b)
    if (ba !== bb) return ba - bb
    if (ba === 1) return 0
    const ra = a.rank!
    const rb = b.rank!
    if (ra.total !== rb.total) return rb.total - ra.total
    if (ba === 2) return 0
    if (ra.urgent !== rb.urgent) return ra.urgent ? -1 : 1
    if (a.preferred !== b.preferred) return a.preferred ? -1 : 1
    return 0
  })
}

export async function rankJob(
  job: ScanJob,
  jd: string,
  profile: string,
  call: CallModel = anthropicCall,
  now: Date = new Date(),
  onUsage?: (usage: TokenUsage) => void,
  opts: { model?: string; effort?: 'low' | 'medium' } = {},
): Promise<RankResult> {
  const user = `Title: ${job.title}
Company: ${job.company}
Locations: ${job.locations.join('; ')}

Job description:
${jd.slice(0, JD_LIMIT)}`
  return finalizeRank(await call({ system: systemPrompt(profile), user, schema: RANK_SCHEMA, effort: opts.effort ?? 'medium', cacheSystem: true, onUsage, model: opts.model }), now)
}

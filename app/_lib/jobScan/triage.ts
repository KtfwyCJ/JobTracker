import { anthropicCall, type CallModel, type TokenUsage } from '../resume/llm'
import type { Fit } from './types'

export const TRIAGE_BATCH_SIZE = 100
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
const FITS = ['High', 'Medium', 'Low']

const TRIAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['results'],
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['index', 'fit'],
        properties: {
          index: { type: 'integer' },
          fit: { type: 'string', enum: FITS },
        },
      },
    },
  },
}

function systemPrompt(profile: string): string {
  return `You triage job titles for a candidate. For each numbered line ("i. title — company") label the fit:
- High: the core of the role is the candidate's primary skills.
- Medium: the role is adjacent to the candidate's primary skills.
- Low: the role is mostly skills the candidate lacks.
A title that is clearly German-language, or that requires a language other than English or Chinese, is Low.
Judge from the title and company only. Return one result per line, with "index" being the line number within this batch (starting at 1).

${profile}`
}

function parseBatch(out: unknown, size: number): Array<Fit> {
  const fits: Fit[] = Array(size).fill('?')
  const seen = new Set<number>()
  const results = (out as { results?: unknown } | null)?.results
  if (!Array.isArray(results)) return fits
  for (const r of results) {
    const index = (r as { index?: unknown })?.index
    const fit = (r as { fit?: unknown })?.fit
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 1 || index > size) continue
    if (seen.has(index)) continue
    seen.add(index)
    if (typeof fit === 'string' && FITS.includes(fit)) fits[index - 1] = fit as Fit
  }
  return fits
}

export async function triageTitles(
  items: { key: string; title: string; company: string }[],
  profile: string,
  call: CallModel = anthropicCall,
  onBatch?: (done: number, total: number) => void,
  onUsage?: (usage: TokenUsage) => void,
): Promise<Map<string, Fit>> {
  const out = new Map<string, Fit>()
  const system = systemPrompt(profile)
  const total = Math.ceil(items.length / TRIAGE_BATCH_SIZE)
  for (let i = 0; i < items.length; i += TRIAGE_BATCH_SIZE) {
    const batch = items.slice(i, i + TRIAGE_BATCH_SIZE)
    const user = batch.map((it, j) => `${j + 1}. ${oneLine(it.title)} — ${oneLine(it.company)}`).join('\n')
    let fits: Fit[]
    try {
      fits = parseBatch(await call({ system, user, schema: TRIAGE_SCHEMA, effort: 'low', cacheSystem: true, onUsage }), batch.length)
    } catch {
      fits = Array(batch.length).fill('?')
    }
    batch.forEach((it, j) => out.set(it.key, fits[j]))
    onBatch?.(i / TRIAGE_BATCH_SIZE + 1, total)
  }
  return out
}

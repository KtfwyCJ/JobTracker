import type { RawScanJob, ScanSource, SourceStatusEntry } from '../types'

export type Fetch = typeof fetch
export interface SourceResult {
  jobs: RawScanJob[]
  status: SourceStatusEntry
}

export class HttpError extends Error {
  constructor(public httpStatus: number) {
    super(`HTTP ${httpStatus}`)
  }
}

export function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function isoOrEmpty(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return ''
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}

/** Combine per-request outcomes into one source status. */
export function summarize(
  source: ScanSource,
  jobs: RawScanJob[],
  okCount: number,
  blocked: boolean,
  lastError: string
): SourceResult {
  if (okCount > 0) return { jobs, status: { source, status: 'ok', count: jobs.length } }
  if (blocked) return { jobs, status: { source, status: 'blocked', count: 0, error: lastError || undefined } }
  return { jobs, status: { source, status: 'error', count: 0, error: lastError || 'no response' } }
}

export const FETCH_TIMEOUT_MS = 10_000

/** Throws so strict callers (the job scan) can tell a failed fetch from an empty board. */
export function assertOk(res: Response): void {
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

/** ISO timestamp, or '' when the feed has no (valid) date — never fabricate "now". */
export function isoOrEmpty(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return ''
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}

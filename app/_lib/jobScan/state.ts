import fs from 'node:fs'
import path from 'node:path'
import type { ScanState } from './types'

export const EMPTY_STATE: ScanState = {
  batchId: null,
  scannedAt: null,
  phase: 'idle',
  progress: null,
  sources: [],
  jobs: [],
  pushedAt: null,
  error: null,
  scanDays: 14,
  scanSince: null,
}

const statePath = (root: string) => path.join(root, 'job-scan', 'state.json')

export function readState(root: string = process.cwd()): ScanState {
  const file = statePath(root)
  if (!fs.existsSync(file)) return structuredClone(EMPTY_STATE)
  return { ...structuredClone(EMPTY_STATE), ...JSON.parse(fs.readFileSync(file, 'utf8')) }
}

export function writeState(s: ScanState, root: string = process.cwd()): void {
  const file = statePath(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(s), 'utf8')
  fs.renameSync(tmp, file)
}

/** The client never shows JDs; drop them from API responses to keep the payload small. */
export function stripDescriptions<T extends ScanState>(s: T): T {
  return {
    ...s,
    jobs: s.jobs.map((j) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { description, ...rest } = j
      return rest
    }),
  }
}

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
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

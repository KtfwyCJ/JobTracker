import { missingMailEnv } from '../../../_lib/jobScan/mail'
import { BusyError, RefusedError, currentState, isRunning, push } from '../../../_lib/jobScan/runner'

export async function POST() {
  if (isRunning()) return Response.json({ error: 'Another task is already running' }, { status: 409 })
  const missing = missingMailEnv()
  if (missing.length > 0) return Response.json({ error: `Missing mail settings: ${missing.join(', ')}` }, { status: 400 })
  let state: ReturnType<typeof currentState>
  try {
    state = currentState()
  } catch (e) {
    return Response.json({ error: `State file is corrupt: ${e instanceof Error ? e.message : String(e)}` }, { status: 500 })
  }
  // Per-job push tracking (in push()) decides what is new; a batch pushed before may be pushed again.
  if (state.phase !== 'ranked') {
    return Response.json({ error: 'No ranked results to push' }, { status: 400 })
  }
  try {
    // A warning means the mail went out but bookkeeping failed: still a success (200).
    return Response.json(await push())
  } catch (e) {
    if (e instanceof BusyError) return Response.json({ error: e.message }, { status: 409 })
    if (e instanceof RefusedError) return Response.json({ error: e.message }, { status: 400 })
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 })
  }
}

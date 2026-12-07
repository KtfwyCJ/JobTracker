import { after } from 'next/server'
import { BusyError, canRankPhase, currentState, isRunning, rankRefusal, startRank } from '../../../_lib/jobScan/runner'

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const b = (body ?? {}) as { all?: unknown; keys?: unknown }
  let target: string[] | 'all'
  if (b.all === true) target = 'all'
  else if (Array.isArray(b.keys) && b.keys.length > 0 && b.keys.every((k) => typeof k === 'string')) target = b.keys
  else return Response.json({ error: 'Expected { all: true } or a non-empty { keys: string[] }' }, { status: 400 })

  if (isRunning()) return Response.json({ error: 'Another task is already running' }, { status: 409 })
  let state: ReturnType<typeof currentState>
  try {
    state = currentState()
  } catch (e) {
    return Response.json({ error: `State file is corrupt: ${e instanceof Error ? e.message : String(e)}` }, { status: 500 })
  }
  // A dead scan/push must not be ranked over (old batch / unknown send outcome).
  const interrupted = state.interruptedFrom ? rankRefusal(state.interruptedFrom) : null
  if (interrupted) return Response.json({ error: interrupted }, { status: 400 })
  if (!canRankPhase(state.phase)) {
    return Response.json({ error: 'No scan results to rank' }, { status: 400 })
  }
  try {
    const p = startRank(target)
    after(() => p)
  } catch (e) {
    if (e instanceof BusyError) return Response.json({ error: e.message }, { status: 409 })
    throw e
  }
  return Response.json({ ok: true }, { status: 202 })
}

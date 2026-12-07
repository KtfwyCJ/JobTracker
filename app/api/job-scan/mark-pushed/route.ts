import { BusyError, RefusedError, isRunning, markPushed } from '../../../_lib/jobScan/runner'

/** Confirm that a push interrupted after sending did arrive: record it without re-sending. */
export async function POST() {
  if (isRunning()) return Response.json({ error: 'Another task is already running' }, { status: 409 })
  try {
    return Response.json(markPushed())
  } catch (e) {
    if (e instanceof BusyError) return Response.json({ error: e.message }, { status: 409 })
    if (e instanceof RefusedError) return Response.json({ error: e.message }, { status: 400 })
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

import { after } from 'next/server'
import { BusyError, startScan } from '../../../_lib/jobScan/runner'

export async function POST() {
  try {
    const p = startScan()
    after(() => p)
  } catch (e) {
    if (e instanceof BusyError) return Response.json({ error: e.message }, { status: 409 })
    throw e
  }
  return Response.json({ ok: true }, { status: 202 })
}

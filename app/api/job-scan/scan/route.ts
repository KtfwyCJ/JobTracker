import { after } from 'next/server'
import { parseScanWindow } from '../../../_lib/jobScan/config'
import { BusyError, startScan } from '../../../_lib/jobScan/runner'

export async function POST(request: Request) {
  // Body { days: 1 | 3 | 7 | 14 } or { since: ISO }; an empty body means the default window (14).
  let body: unknown
  try {
    const text = await request.text()
    body = text.trim() ? JSON.parse(text) : {}
  } catch {
    return Response.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const win = parseScanWindow(body, new Date())
  if ('error' in win) return Response.json({ error: win.error }, { status: 400 })
  try {
    const p = startScan(win.since ? { days: win.days, since: win.since } : { days: win.days })
    after(() => p)
  } catch (e) {
    if (e instanceof BusyError) return Response.json({ error: e.message }, { status: 409 })
    throw e
  }
  return Response.json({ ok: true }, { status: 202 })
}

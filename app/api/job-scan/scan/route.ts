import { after } from 'next/server'
import { parseScanDays } from '../../../_lib/jobScan/config'
import { BusyError, startScan } from '../../../_lib/jobScan/runner'

export async function POST(request: Request) {
  // Body { days: 1 | 3 | 7 | 14 }; an empty body means the default window (14).
  let body: unknown
  try {
    const text = await request.text()
    body = text.trim() ? JSON.parse(text) : {}
  } catch {
    return Response.json({ error: '请求体无效' }, { status: 400 })
  }
  const days = parseScanDays(body)
  if (days === null) return Response.json({ error: 'days 必须是 1、3、7 或 14' }, { status: 400 })
  try {
    const p = startScan({ days })
    after(() => p)
  } catch (e) {
    if (e instanceof BusyError) return Response.json({ error: e.message }, { status: 409 })
    throw e
  }
  return Response.json({ ok: true }, { status: 202 })
}

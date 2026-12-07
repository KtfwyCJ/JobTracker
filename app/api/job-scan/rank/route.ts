import { after } from 'next/server'
import { BusyError, currentState, isRunning, rankRefusal, startRank } from '../../../_lib/jobScan/runner'

const RANKABLE = ['scanned', 'ranked', 'interrupted']

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: '请求体无效' }, { status: 400 })
  }
  const b = (body ?? {}) as { all?: unknown; keys?: unknown }
  let target: string[] | 'all'
  if (b.all === true) target = 'all'
  else if (Array.isArray(b.keys) && b.keys.length > 0 && b.keys.every((k) => typeof k === 'string')) target = b.keys
  else return Response.json({ error: '需要 { all: true } 或非空的 { keys: string[] }' }, { status: 400 })

  if (isRunning()) return Response.json({ error: '已有任务在运行' }, { status: 409 })
  let state: ReturnType<typeof currentState>
  try {
    state = currentState()
  } catch (e) {
    return Response.json({ error: `状态文件损坏: ${e instanceof Error ? e.message : String(e)}` }, { status: 500 })
  }
  // A dead scan/push must not be ranked over (old batch / unknown send outcome).
  const interrupted = state.interruptedFrom ? rankRefusal(state.interruptedFrom) : null
  if (interrupted) return Response.json({ error: interrupted }, { status: 400 })
  if (!RANKABLE.includes(state.phase)) {
    return Response.json({ error: '当前没有可排序的扫描结果' }, { status: 400 })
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

import { missingMailEnv } from '../../../_lib/jobScan/mail'
import { BusyError, currentState, isRunning, push } from '../../../_lib/jobScan/runner'

export async function POST() {
  if (isRunning()) return Response.json({ error: '已有任务在运行' }, { status: 409 })
  const missing = missingMailEnv()
  if (missing.length > 0) return Response.json({ error: `缺少邮件配置: ${missing.join(', ')}` }, { status: 400 })
  let phase: string
  try {
    phase = currentState().phase
  } catch (e) {
    return Response.json({ error: `状态文件损坏: ${e instanceof Error ? e.message : String(e)}` }, { status: 500 })
  }
  if (phase !== 'ranked') {
    return Response.json({ error: '没有可推送的排序结果' }, { status: 400 })
  }
  try {
    const { sent } = await push()
    return Response.json({ sent })
  } catch (e) {
    if (e instanceof BusyError) return Response.json({ error: e.message }, { status: 409 })
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 })
  }
}

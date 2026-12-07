import { loadProfilePrompt } from '../../../_lib/jobScan/config'
import { missingMailEnv } from '../../../_lib/jobScan/mail'
import { currentState, isRunning } from '../../../_lib/jobScan/runner'
import { EMPTY_STATE, stripDescriptions } from '../../../_lib/jobScan/state'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET() {
  const extras = () => ({
    running: isRunning(),
    mailMissing: missingMailEnv(),
    careerGoalsMissing: loadProfilePrompt().careerGoalsMissing,
  })
  try {
    return Response.json({ ...stripDescriptions(currentState()), ...extras() }, { headers: NO_STORE })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return Response.json(
      { ...EMPTY_STATE, error: `状态文件损坏: ${message}`, ...extras() },
      { headers: NO_STORE },
    )
  }
}

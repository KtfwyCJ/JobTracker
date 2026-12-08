import { loadProfilePrompt } from '../../../_lib/jobScan/config'
import { missingMailEnv } from '../../../_lib/jobScan/mail'
import { readLog } from '../../../_lib/jobScan/log'
import { readUsage, usageSummary } from '../../../_lib/jobScan/usage'
import { currentState, isRunning, pushView } from '../../../_lib/jobScan/runner'
import { EMPTY_STATE, stripDescriptions } from '../../../_lib/jobScan/state'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET() {
  const extras = () => ({
    running: isRunning(),
    mailMissing: missingMailEnv(),
    careerGoalsMissing: loadProfilePrompt().careerGoalsMissing,
    usage: usageSummary(readUsage(process.cwd()), new Date()),
  })
  try {
    const state = currentState()
    const { jobs, pushableCount } = pushView(state, readLog())
    return Response.json({ ...stripDescriptions({ ...state, jobs }), pushableCount, ...extras() }, { headers: NO_STORE })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return Response.json(
      { ...EMPTY_STATE, pushableCount: 0, error: `State file is corrupt: ${message}`, ...extras() },
      { headers: NO_STORE },
    )
  }
}

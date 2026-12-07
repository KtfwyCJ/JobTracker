'use client'

import DashboardShell from '../_components/DashboardShell'
import JobScanPanel from '../_components/explore/JobScanPanel'

export default function ScanPage() {
  return (
    <DashboardShell>
      <div className="flex flex-1 flex-col overflow-hidden">
        <JobScanPanel />
      </div>
    </DashboardShell>
  )
}

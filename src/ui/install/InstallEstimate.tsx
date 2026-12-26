import { useMemo } from 'react'
import { stepDurationMs } from '../../lib/install/formatDuration'
import { estimateInstall, formatEstimate, remainingInstallMs } from '../../lib/install/installEstimate'
import type { InstallFilterRow } from '../../lib/install/installTable'
import type { InstallRun } from '../../lib/install/types'
import { IconTip } from '../IconTip'

export function InstallEstimate({ run, rows, nowMs, elapsedMs }: {
  run: InstallRun
  rows: InstallFilterRow[]
  nowMs: number
  elapsedMs: number
}) {
  const { cursor, runState } = run
  const estimate = useMemo(() => estimateInstall(rows, cursor), [rows, cursor])
  if (runState === 'completed') return <span className="install-estimate">Completed</span>
  if (!estimate) {
    return (
      <span className="install-estimate has-icon-tip" tabIndex={0}>
        Estimating…
        <IconTip>Needs 5 successful components with costs and 30 seconds of work on them.</IconTip>
      </span>
    )
  }
  if (!estimate.remaining) return null
  const active = run.steps[cursor]
  const activeMs = active ? stepDurationMs(active, nowMs, runState) ?? 0 : 0
  const left = remainingInstallMs(estimate, activeMs)
  const finish = runState === 'running' && left > 0
    ? new Date(nowMs + left).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : null
  return (
    <span className="install-estimate has-icon-tip" tabIndex={0}>
      {left > 0 ? '≈ ' + formatEstimate(left) + ' remaining' : 'Finishing…'}
      <IconTip>
        {estimate.preliminary ? 'Preliminary estimate' : 'Estimated install time'}<br />
        Remaining: {formatEstimate(left)}<br />
        Total: {formatEstimate(elapsedMs + left)}<br />
        {finish && <>Finish: {finish}<br /></>}
        Measured components: {estimate.measured}<br />
        Remaining with costs: {estimate.known}/{estimate.remaining} ({Math.round(100 * estimate.known / estimate.remaining)}%)<br />
        Speed: {(estimate.msPerPoint / 1000).toFixed(2)} s/point<br />
        Excludes pauses, input waits and snapshots.
      </IconTip>
    </span>
  )
}

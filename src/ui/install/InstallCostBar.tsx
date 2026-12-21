import { memo } from 'react'
import { IconTip } from '../IconTip'

export const InstallCostBar = memo(function InstallCostBar({
  cost,
  maxCost,
  description,
}: {
  cost: number | null
  maxCost: number
  description: string
}) {
  if (cost == null || maxCost <= 0) {
    return <span className="mods-cell-clip">—</span>
  }
  const pct = Math.min(100, Math.max(0, (cost / maxCost) * 100))
  return (
    <div
      className="install-cost-bar has-icon-tip"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={maxCost}
      aria-valuenow={cost}
      aria-label={`Relative install weight ${cost} of ${maxCost}`}
    >
      <div className="backup-progress-track install-cost-track">
        <div className="backup-progress-fill" style={{ width: `${pct}%` }} />
      </div>
      <IconTip>{description}</IconTip>
    </div>
  )
})

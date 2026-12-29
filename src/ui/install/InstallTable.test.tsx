import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { deriveInstallLock } from '../../lib/install/installLock'
import { buildInstallFilterRows, createDefaultInstallTableFilters } from '../../lib/install/installTable'
import { buildInstallPlan } from '../../lib/install/planBuilder'
import { parseInstallSequence } from '../../lib/xml/parseInstallSequence'
import { InstallTable } from './InstallTable'

it('browses the right-clicked step using its download and XML component IDs', () => {
  const { model } = parseInstallSequence(`
    <installSequence><base><mod id="download">
      <component id="setup:1" /><component id="setup:2" />
    </mod></base></installSequence>`)
  const steps = buildInstallPlan(model, new Set(['setup:1', 'setup:2']), 'bg2').map(step => ({
    ...step, tp2Path: '', stagedFolderName: 'setup', weiduNumber: null, languageIndex: null,
  }))
  const browse = vi.fn()
  const container = document.createElement('div')
  const root = createRoot(container)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    act(() => root.render(
      <InstallTable
        steps={steps} filterRows={buildInstallFilterRows(steps, [], model)}
        filters={createDefaultInstallTableFilters()} sortKey="order" sortDir="asc"
        selectedStepId={steps[0]!.stepId} selectedComponentId={null} cursorStepId={null}
        hideInstalled={false} onSort={vi.fn()} onSelectStep={vi.fn()}
        tableActions={{
          steps, game: 'bg2', runState: 'idle', cursor: 0, installLock: deriveInstallLock(null),
          breakpointStepIds: [], plannedSnapshots: [], skipBusy: false, canNavigate: true,
          onOpenComponentBrowser: browse, onTogglePlannedSkip: vi.fn(),
          onRequestUninstallBack: vi.fn(), onToggleBreakpoint: vi.fn(),
          onRequestPlanSnapshot: vi.fn(), onClearPlannedSnapshot: vi.fn(),
          onRequestMoveCursor: vi.fn(), onRemoveFromPlan: vi.fn(),
        }}
      />,
    ))
    const row = container.querySelector('.install-row:not(.selected)')!
    act(() => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })) })
    const menu = document.querySelector('[aria-label="Install step actions"]')!
    const item = Array.from(menu.querySelectorAll('button')).find(b => b.textContent === 'Browse components')
    act(() => item!.click())
    expect(browse).toHaveBeenCalledWith('download', 'setup:2')
    expect(menu.isConnected).toBe(false)
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})

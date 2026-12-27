import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { parseInstallSequence } from '../../lib/xml/parseInstallSequence'
import { buildInstallPlan } from '../../lib/install/planBuilder'
import { buildInstallFilterRows, createDefaultInstallTableFilters } from '../../lib/install/installTable'
import { estimateInstall } from '../../lib/install/installEstimate'
import { InstallTable } from './InstallTable'
import type { InstallRun } from '../../lib/install/types'
import { InstallEstimate } from './InstallEstimate'

it('freezes the estimate during a prompt, resumes and finishes', () => {
  const ids = Array.from({ length: 7 }, (_, i) => 'mod:' + i)
  const components = ids.map((id, i) =>
    `<component id="${id}" cost="${i < 5 ? 6 : 180}" />`).join('')
  const { model } = parseInstallSequence(`<installSequence><base><mod id="mod">${components}</mod></base></installSequence>`)
  const run: InstallRun = {
    game: 'bg2', cursor: 5, runState: 'running', runId: 'test', logDir: '',
    breakpointStepIds: [], plannedSnapshots: [],
    steps: buildInstallPlan(model, new Set(ids), 'bg2').map((step, i) => ({
      ...step, tp2Path: '', stagedFolderName: '', weiduNumber: i, languageIndex: 0,
      status: i < 5 ? 'succeeded' : i === 5 ? 'installing' : 'queued',
      startedAt: new Date(i * 6000).toISOString(),
      finishedAt: i < 5 ? new Date((i + 1) * 6000).toISOString() : undefined,
    })),
  }
  run.plannedSkipStepIds = [run.steps[6]!.stepId]
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  function render(now: number) {
    const rows = buildInstallFilterRows(run.steps, [], model, now, run.runState, run.plannedSkipStepIds)
    const estimate = estimateInstall(rows, run.cursor)
    vi.setSystemTime(now)
    act(() => root.render(<>
      <InstallEstimate run={run} estimate={estimate} nowMs={now} elapsedMs={now} />
      <InstallTable
        key={now}
        steps={run.steps} filterRows={rows} filters={createDefaultInstallTableFilters()}
        sortKey="order" sortDir="desc" onSort={() => {}}
        selectedStepId={run.steps[0]!.stepId} selectedComponentId={null}
        cursorStepId={run.steps[run.cursor]!.stepId} runState={run.runState}
        activeEstimateMs={estimate?.activeMs} hideInstalled={false}
        tableActions={null} onSelectStep={() => {}}
      />
    </>))
    expect(container.querySelectorAll('.install-component-estimate').length).toBeLessThanOrEqual(1)
    return container.querySelector('.install-estimate')?.textContent
  }
  const component = () => container.querySelector('.install-cursor .install-col-duration .install-component-estimate')?.textContent
  vi.useFakeTimers()
  try {
    run.steps[5]!.status = 'queued'
    expect(render(30_000)).toBe('≈ 3m remaining')
    expect(component()).toBeUndefined()
    run.steps[5]!.status = 'copying'
    expect(render(30_000)).toBe('≈ 3m remaining')
    expect(component()).toBe('≈ 03:00 left')
    run.steps[5]!.status = 'installing'
    render(31_250)
    expect(component()).toBe('≈ 02:59 left')
    run.runState = 'waitingForInput'
    run.steps[5]!.waitingSinceMs = 90_000
    expect(render(690_000)).toBe('≈ 2m remaining')
    expect(component()).toBe('≈ 02:00 left')
    run.runState = 'running'
    run.steps[5]!.waitingSinceMs = undefined
    run.steps[5]!.inputWaitMs = 600_000
    expect(render(750_000)).toBe('≈ 1m remaining')
    expect(component()).toBe('≈ 01:00 left')
    expect(render(850_000)).toBe('Finishing…')
    expect(component()).toBe('Over est.')
    run.runState = 'completed'
    expect(render(850_000)).toBe('Completed')
    expect(component()).toBeUndefined()
  } finally {
    act(() => root.unmount())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

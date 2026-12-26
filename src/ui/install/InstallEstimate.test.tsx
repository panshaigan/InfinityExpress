import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { parseInstallSequence } from '../../lib/xml/parseInstallSequence'
import { buildInstallPlan } from '../../lib/install/planBuilder'
import { buildInstallFilterRows } from '../../lib/install/installTable'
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
    act(() => root.render(<InstallEstimate run={run} rows={rows} nowMs={now} elapsedMs={now} />))
    return container.textContent
  }
  try {
    expect(render(30_000)).toBe('≈ 3m remaining')
    run.runState = 'waitingForInput'
    run.steps[5]!.waitingSinceMs = 90_000
    expect(render(690_000)).toBe('≈ 2m remaining')
    run.runState = 'running'
    run.steps[5]!.waitingSinceMs = undefined
    run.steps[5]!.inputWaitMs = 600_000
    expect(render(750_000)).toBe('≈ 1m remaining')
    expect(render(850_000)).toBe('Finishing…')
    run.runState = 'completed'
    expect(render(850_000)).toBe('Completed')
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})

import { skipAction, skipStep } from './plannedSkips'
import { describe, expect, it } from 'vitest'
import { applyInstallCompatibility, pendingCompatibilitySteps } from './compatibility'
import type { InstallRun, InstallStep } from './types'

function run(): InstallRun {
  const steps: InstallStep[] = ['bubb_revert_pathfinding:0', 'EEex:1', 'cdtweaks:0'].map((componentId, i) => ({
    stepId: String(i), phase: 'single', modId: 'download', componentId,
    componentLabel: componentId, tp2Path: '', stagedFolderName: '',
    weiduNumber: null, languageIndex: null, status: 'queued',
    warnings: [], errors: [], resultLines: [],
  }))
  return { runId: 'test', game: 'bg2', steps, cursor: 0, runState: 'idle', breakpointStepIds: [], plannedSnapshots: [], logDir: '' }
}

describe('install compatibility preflight', () => {
  it('records why an inapplicable fix was skipped and preserves step identities', () => {
    const original = run()
    const next = applyInstallCompatibility(original, [{ stepId: '0', action: 'skip', reason: 'Windows patch on native Linux' }])
    expect(next.steps[0]!.status).toBe('skipped')
    expect(next.steps[0]!.warnings).toEqual(['Windows patch on native Linux'])
    expect(next.steps.map((step) => step.stepId)).toEqual(['0', '1', '2'])
    expect(original.steps[0]!.status).toBe('queued')
  })

  it('blocks the whole plan before applying any skips', () => {
    const original = run()
    expect(() => applyInstallCompatibility(original, [
      { stepId: '0', action: 'skip', reason: 'Inapplicable' },
      { stepId: '1', action: 'block', reason: 'Deselect EEex' },
    ])).toThrow('Deselect EEex')
    expect(original.steps.every((step) => step.status === 'queued')).toBe(true)
  })

  it('checks only unfinished steps at or after the cursor on resume', () => {
    const current = run()
    current.cursor = 1
    current.steps[1]!.status = 'alreadyInstalled'
    expect(pendingCompatibilitySteps(current).map((step) => step.stepId)).toEqual(['2'])
    expect(() => applyInstallCompatibility(current, [{ stepId: '1', action: 'block', reason: 'Old step' }])).not.toThrow()
  })
})

describe('planned skips', () => {
  it('omits a marked component from preflight and restores it on undo', () => {
    const current = run()
    current.plannedSkipStepIds = skipAction(current, '1', 'component')!.ids
    expect(pendingCompatibilitySteps(current).map(s => s.stepId)).toEqual(['0', '2'])
    expect(() => applyInstallCompatibility(current, [{ stepId: '1', action: 'block', reason: 'Blocked' }])).not.toThrow()
    current.plannedSkipStepIds = skipAction(current, '1', 'component')!.ids
    expect(pendingCompatibilitySteps(current)).toEqual(current.steps)
  })

  it('marks matching rows across phases and undoes the whole group', () => {
    const current = run()
    current.steps[1]!.modId = 'other'
    current.steps[2]!.modId = 'DOWNLOAD'
    current.steps[2]!.phase = 'eet'
    current.plannedSkipStepIds = ['0']
    current.plannedSkipStepIds = skipAction(current, '0', 'mod')!.ids
    expect(current.plannedSkipStepIds).toEqual(['0', '2'])
    expect(skipAction(current, '2', 'mod')!.ids).toEqual([])
  })

  it('protects active, past and installed steps and consumes final marks', () => {
    const current = run()
    current.runState = 'running'
    current.steps[1]!.status = 'alreadyInstalled'
    expect(skipAction(current, '0', 'component')).toBeNull()
    current.plannedSkipStepIds = skipAction(current, '0', 'mod')!.ids
    expect(current.plannedSkipStepIds).toEqual(['2'])
    expect(skipAction(current, '2', 'component')).toBeNull()
    current.cursor = 2
    current.runState = 'paused'
    expect(skipAction(current, '0', 'component')).toBeNull()
    current.breakpointStepIds = ['2']
    current.plannedSnapshots = [{ stepId: '2', name: 'before' }]
    const next = skipStep(current, 2)
    expect(next.steps[2]!.status).toBe('skipped')
    expect(next.cursor).toBe(3)
    expect(next.plannedSkipStepIds).toEqual([])
    expect(next.breakpointStepIds).toEqual([])
    expect(next.plannedSnapshots).toEqual([])
  })
})

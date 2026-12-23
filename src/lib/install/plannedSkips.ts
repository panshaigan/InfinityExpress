import { isInstallInProcess } from './cursor'
import type { InstallRun } from './types'

export type SkipScope = 'component' | 'mod'
type SkipPlan = Pick<InstallRun, 'steps' | 'cursor' | 'runState' | 'plannedSkipStepIds'>

export function skipAction(plan: SkipPlan, stepId: string, scope: SkipScope) {
  const target = plan.steps.find(step => step.stepId === stepId)
  if (!target || plan.runState === 'completed') return null
  const live = isInstallInProcess(plan.runState)
  const marked = new Set(plan.plannedSkipStepIds)
  const eligible = plan.steps.filter((step, index) =>
    index >= plan.cursor + (live ? 1 : 0) &&
    (scope === 'component' ? step.stepId === stepId : step.modId.toLowerCase() === target.modId.toLowerCase()) &&
    (step.status === 'queued' || step.status === 'failed' || step.status === 'needsInput'),
  )
  if (!eligible.length) return null
  const undo = eligible.every(step => marked.has(step.stepId))
  // Omitted components need a new compatibility check before they can run.
  if (undo && live) return null
  for (const step of eligible) {
    if (undo) marked.delete(step.stepId)
    else marked.add(step.stepId)
  }
  return { undo, ids: [...marked], label: scope === 'mod' ? target.modId : target.componentId }
}

export function skipStep(run: InstallRun, index: number): InstallRun {
  const step = run.steps[index]
  if (!step) return run
  const steps = run.steps.slice()
  steps[index] = { ...step, status: 'skipped', progress: null, finishedAt: step.finishedAt ?? new Date(step.waitingSinceMs ?? Date.now()).toISOString() }
  return {
    ...run, steps, cursor: index + 1,
    plannedSkipStepIds: run.plannedSkipStepIds?.filter(id => id !== step.stepId),
    breakpointStepIds: run.breakpointStepIds.filter(id => id !== step.stepId),
    plannedSnapshots: run.plannedSnapshots.filter(s => s.stepId !== step.stepId),
  }
}

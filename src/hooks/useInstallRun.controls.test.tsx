import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferred, mountReact } from '../test/react'
import { useInstallRun } from './useInstallRun'
import { parseInstallSequence } from '../lib/xml/parseInstallSequence'
import {
  cancelWeiduStep, checkInstallCompatibility, listWeiduComponents, listWeiduLanguages,
  listenWeiduInstallEvents, readGameWeiduLog, runWeiduForceUninstall, runWeiduStep,
  sendWeiduStdin, stageModIntoGameDir, type StepResult,
} from '../lib/desktop/weiduInstall'
import type { WeiduInstallEvent } from '../lib/install/types'

vi.mock('../lib/desktop/weiduInstall', async (original) => ({
  ...await original<typeof import('../lib/desktop/weiduInstall')>(),
  checkInstallCompatibility: vi.fn(), stageModIntoGameDir: vi.fn(),
  listWeiduComponents: vi.fn(), listWeiduLanguages: vi.fn(), readGameWeiduLog: vi.fn(),
  runWeiduStep: vi.fn(), runWeiduForceUninstall: vi.fn(), cancelWeiduStep: vi.fn(),
  sendWeiduStdin: vi.fn(), listenWeiduInstallEvents: vi.fn(),
  listenStageProgress: async () => () => {},
}))
const pushToast = vi.hoisted(() => vi.fn())
vi.mock('../ui/toasts/toastContext', () => ({ useToast: () => ({ pushToast }) }))

const { model } = parseInstallSequence(`<installSequence><base><mod id="Download">
  <component id="fixture:0" label="First" /><component id="fixture:1" label="Second" />
</mod></base></installSequence>`)
const selection = new Set(['fixture:0', 'fixture:1'])
const folders = { bg1: '', bg2: '/game', iwd: '', pst: '' }
const success: StepResult = {
  exitCode: 0, stdoutPath: '', stderrPath: '', debugPath: null,
  logVerified: true, timedOut: false, cancelled: false, durationMs: 10,
}

describe('install controller lifecycle', () => {
  let ui: ReturnType<typeof mountReact>
  let current: ReturnType<typeof useInstallRun>
  let emit: (event: WeiduInstallEvent) => void
  let pending: ReturnType<typeof deferred<StepResult>>[]
  let tasks: Promise<void>[]

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    localStorage.clear()
    vi.resetAllMocks()
    pending = []
    tasks = []
    vi.mocked(checkInstallCompatibility).mockResolvedValue([])
    vi.mocked(stageModIntoGameDir).mockResolvedValue('/game/fixture/setup-fixture.tp2')
    vi.mocked(listWeiduLanguages).mockResolvedValue([{ index: 0, name: 'English' }])
    vi.mocked(listWeiduComponents).mockResolvedValue([0, 1].map((number) => ({
      index: number, number, name: `Component ${number}`, label: [],
    })))
    vi.mocked(readGameWeiduLog).mockResolvedValue('')
    vi.mocked(runWeiduStep).mockResolvedValue(success)
    vi.mocked(runWeiduForceUninstall).mockResolvedValue(undefined)
    vi.mocked(cancelWeiduStep).mockResolvedValue(undefined)
    vi.mocked(sendWeiduStdin).mockResolvedValue(undefined)
    vi.mocked(listenWeiduInstallEvents).mockImplementation(async (listener) => {
      emit = listener
      return () => {}
    })
    ui = mountReact()
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => {
      if (current?.run && ['running', 'paused', 'waitingForInput'].includes(current.run.runState)) {
        await current.stop()
      }
      for (const step of pending) step.resolve({ ...success, cancelled: true })
      await Promise.allSettled(tasks)
    })
    ui.unmount()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  function mount(options: { autoSkipOnErrors?: boolean; pauseOnWarnings?: boolean; model?: typeof model; selectedIds?: Set<string> } = {}) {
    function Harness() {
      current = useInstallRun({ model, selectedIds: selection, game: 'bg2', gameFolders: folders, ...options })
      return null
    }
    ui.render(<Harness />)
  }
  function holdNextStep() {
    const step = deferred<StepResult>()
    pending.push(step)
    vi.mocked(runWeiduStep).mockReturnValueOnce(step.promise)
    return step
  }
  async function launch(action: () => Promise<void>) {
    await act(async () => { tasks.push(action()) })
  }
  async function waitFor(check: () => void) {
    await act(async () => { await vi.waitFor(check, { interval: 10 }) })
  }

  it('installs all components of a mod that declares no languages', async () => {
    vi.mocked(listWeiduLanguages).mockResolvedValue([])
    mount()
    await act(async () => current.start())

    expect(listWeiduLanguages).toHaveBeenCalledTimes(1)
    expect(listWeiduComponents).toHaveBeenCalledExactlyOnceWith(
      expect.any(String), '/game/fixture/setup-fixture.tp2', '/game', 0,
    )
    expect(vi.mocked(runWeiduStep).mock.calls.map(([step]) => [
      step.componentNumber, step.languageIndex,
    ])).toEqual([[0, null], [1, null]])
    expect(current.run?.steps.map((step) => step.status)).toEqual(['succeeded', 'succeeded'])
    expect(current.run?.runState).toBe('completed')
  })

  it('finishes the current component before pausing, then resumes without repeating it', async () => {
    mount()
    const first = holdNextStep()
    await launch(() => current.start())
    await waitFor(() => expect(runWeiduStep).toHaveBeenCalledTimes(1))
    act(() => current.pause())
    expect(current.pausePending).toBe(true)
    expect(current.run?.runState).toBe('running')
    expect(cancelWeiduStep).not.toHaveBeenCalled()
    await act(async () => first.resolve(success))
    expect(current.run).toMatchObject({ runState: 'paused', cursor: 1 })
    expect(current.run?.steps.map((s) => s.status)).toEqual(['succeeded', 'queued'])
    expect(runWeiduStep).toHaveBeenCalledTimes(1)
    await launch(() => current.continueRun())
    await act(async () => { await tasks[0] })
    expect(current.run?.runState).toBe('completed')
    expect(vi.mocked(runWeiduStep).mock.calls.map(([step]) => step.componentNumber)).toEqual([0, 1])
  })

  it('can cancel a pending pause and complete the remaining plan', async () => {
    mount()
    const first = holdNextStep()
    await launch(() => current.start())
    await waitFor(() => expect(runWeiduStep).toHaveBeenCalledTimes(1))
    act(() => current.pause())
    act(() => current.pause())
    expect(current.pausePending).toBe(false)
    await act(async () => { first.resolve(success); await tasks[0] })
    expect(current.run?.runState).toBe('completed')
    expect(runWeiduStep).toHaveBeenCalledTimes(2)
  })

  it('waits for cancellation and rollback before marking Stop complete, then retries that component', async () => {
    mount()
    const first = holdNextStep()
    const rollback = deferred<Awaited<ReturnType<typeof runWeiduForceUninstall>>>()
    vi.mocked(runWeiduForceUninstall).mockReturnValueOnce(rollback.promise)
    await launch(() => current.start())
    await waitFor(() => expect(runWeiduStep).toHaveBeenCalledTimes(1))
    await act(async () => current.stop())
    expect(cancelWeiduStep).toHaveBeenCalledTimes(1)
    expect(current.stopping).toBe(true)
    await act(async () => first.resolve({ ...success, cancelled: true }))
    try {
      expect(runWeiduForceUninstall).toHaveBeenCalledWith(expect.objectContaining({ componentNumber: 0 }))
      expect(current.stopping).toBe(true)
      expect(runWeiduStep).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => {
        rollback.resolve(undefined)
        await tasks[0]
      })
    }
    expect(current.run).toMatchObject({ runState: 'stopped', cursor: 0 })
    expect(current.run?.steps.map((s) => s.status)).toEqual(['queued', 'queued'])
    expect(current.stopping).toBe(false)
    await act(async () => current.continueRun())
    expect(current.run?.runState).toBe('completed')
    expect(vi.mocked(runWeiduStep).mock.calls.map(([step]) => step.componentNumber)).toEqual([0, 0, 1])
  })

  it('keeps the cursor on a failed component so Play retries it before the next one', async () => {
    mount()
    vi.mocked(runWeiduStep).mockResolvedValueOnce({ ...success, exitCode: 1, logVerified: false })
    await act(async () => current.start())
    expect(current.run).toMatchObject({ runState: 'failed', cursor: 0 })
    expect(current.run?.steps[0]?.status).toBe('failed')
    await act(async () => current.continueRun())
    expect(current.run?.runState).toBe('completed')
    expect(vi.mocked(runWeiduStep).mock.calls.map(([step]) => step.componentNumber)).toEqual([0, 0, 1])
  })

  it('cancels a live input wait before skipping and stays halted', async () => {
    mount()
    const first = holdNextStep()
    await launch(() => current.start())
    await waitFor(() => expect(runWeiduStep).toHaveBeenCalledTimes(1))
    act(() => emit({ kind: 'inputRequired', prompt: 'Choose an option:' }))
    const frozenAt = current.run!.steps[0]!.waitingSinceMs!
    await act(async () => current.skipCurrent())
    expect(cancelWeiduStep).toHaveBeenCalledTimes(1)
    await act(async () => { first.resolve({ ...success, cancelled: true }); await tasks[0] })
    expect(current.run).toMatchObject({ runState: 'stopped', cursor: 1 })
    expect(current.run!.steps[0]).toMatchObject({ status: 'skipped', finishedAt: new Date(frozenAt).toISOString() })
    expect(runWeiduStep).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('reminds once after a manual skip unless resumed (resume=%s)', async (resume) => {
    mount()
    vi.mocked(runWeiduStep).mockResolvedValueOnce({ ...success, exitCode: 1, logVerified: false })
    await act(async () => current.start())
    const finishedAt = current.run!.steps[0]!.finishedAt
    vi.useFakeTimers()
    vi.advanceTimersByTime(10_000)
    act(() => current.skipCurrent())
    expect(current.run!.steps[0]!.finishedAt).toBe(finishedAt)
    act(() => vi.advanceTimersByTime(59_999))
    expect(pushToast).not.toHaveBeenCalled()
    if (resume) await act(async () => current.continueRun())
    act(() => vi.advanceTimersByTime(120_000))
    expect(pushToast).toHaveBeenCalledTimes(resume ? 0 : 1)
    if (!resume) expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({ sound: true, message: expect.stringContaining('Play') }))
  })

  it('continues after an error only when auto-skip is enabled, retaining the failed outcome', async () => {
    mount({ autoSkipOnErrors: true })
    vi.mocked(runWeiduStep).mockResolvedValueOnce({ ...success, exitCode: 1, logVerified: false })
    await act(async () => current.start())
    expect(current.run?.runState).toBe('completed')
    expect(current.run?.steps.map((s) => s.status)).toEqual(['failed', 'succeeded'])
  })

  it('does not start overlapping WeiDU processes when Play is clicked twice', async () => {
    mount()
    const first = holdNextStep()
    await launch(() => current.start())
    await waitFor(() => expect(runWeiduStep).toHaveBeenCalledTimes(1))
    await act(async () => current.continueRun())
    expect(runWeiduStep).toHaveBeenCalledTimes(1)
    await act(async () => { first.resolve(success); await tasks[0] })
    expect(current.run?.runState).toBe('completed')
    expect(runWeiduStep).toHaveBeenCalledTimes(2)
  })

  it('continues past expected warnings even with pause on warnings enabled', async () => {
    const cosmetic = parseInstallSequence(`<installSequence><base><mod id="EE_Cosmetic_Item_Enhancement">
      <component id="fixture:0" label="First" /><component id="fixture:1" label="Second" />
    </mod></base></installSequence>`)
    mount({ model: cosmetic.model, pauseOnWarnings: true })
    vi.mocked(runWeiduStep).mockResolvedValueOnce({
      ...success, exitCode: 3, diagnostics: ['WARNING: no effects added to sw2h18.itm for '],
    })
    await launch(() => current.start())
    expect(current.run?.runState).toBe('completed')
    expect(current.run?.steps[0]).toMatchObject({ status: 'succeeded', warnings: [] })
    expect(runWeiduStep).toHaveBeenCalledTimes(2)
  })

  it('pauses after a warning when requested and resumes at the next component', async () => {
    mount({ pauseOnWarnings: true })
    vi.mocked(runWeiduStep).mockResolvedValueOnce({ ...success, exitCode: 3 })
    await launch(() => current.start())
    expect(current.run).toMatchObject({ runState: 'paused', cursor: 1 })
    expect(current.run?.steps[0]?.status).toBe('succeededWithWarnings')
    expect(runWeiduStep).toHaveBeenCalledTimes(1)
    await launch(() => current.continueRun())
    await act(async () => { await tasks[0] })
    expect(current.run?.steps.map((s) => s.status)).toEqual(['succeededWithWarnings', 'succeeded'])
  })

  it('blocks incompatible plans before staging even when auto-skip is enabled', async () => {
    mount({ autoSkipOnErrors: true })
    vi.mocked(checkInstallCompatibility).mockResolvedValueOnce([{
      stepId: current.planSteps[0]!.stepId,
      action: 'block', reason: 'Unsupported game executable',
    }])
    await act(async () => current.start())
    expect(current.run?.runState).toBe('failed')
    expect(stageModIntoGameDir).not.toHaveBeenCalled()
    expect(runWeiduStep).not.toHaveBeenCalled()
  })

  it.each([1300, 1100])('only keeps shared items automatically in Mode 2 (randomiser:%i)', async (number) => {
    const id = 'randomiser:' + number
    const { model } = parseInstallSequence(`<installSequence><base><mod id="Download">
      <component id="${id}" label="Randomise items" />
    </mod></base></installSequence>`)
    vi.mocked(listWeiduComponents).mockResolvedValue([{ index: 0, number, name: 'Randomise items', label: [] }])
    mount({ model, selectedIds: new Set([id]) })
    const first = holdNextStep()
    await launch(() => current.start())
    await waitFor(() => expect(runWeiduStep).toHaveBeenCalledTimes(1))
    const prompt = 'One or more mods are installed which uses items that are randomised by this mod. '
      + 'Do you wish to leave these items where they are? Please answer [y]es or [n]o.'
    await act(async () => { emit({ kind: 'inputRequired', prompt }) })
    if (number === 1300) {
      expect(sendWeiduStdin).toHaveBeenCalledExactlyOnceWith('y')
      expect(current.run?.runState).toBe('running')
      expect(current.inputPrompt).toBeNull()
      act(() => emit({ kind: 'inputRequired', prompt: 'Do you want to continue?' }))
      expect(sendWeiduStdin).toHaveBeenCalledTimes(1)
    } else {
      expect(sendWeiduStdin).not.toHaveBeenCalled()
    }
    expect(current.run?.runState).toBe('waitingForInput')
    await act(async () => { await current.sendInput('y'); first.resolve(success); await tasks[0] })
  })

  it.each([
    ['Vienxay:0', 'Vienxay', ['[1] Default by Crisshasart', '[2] Alt by Aeries1986', '[3] Old Version (NWN)']],
    ['CassiaNPC:0', 'Cassia', ['[1] Default grey by Takeda11', '[2] Darker blue by Takeda11']],
  ] as const)('answers only the %s portrait menu, even across output batches', async (id, name, options) => {
    const { model } = parseInstallSequence(`<installSequence><base><mod id="Download">
      <component id="${id}" label="${name}" />
    </mod></base></installSequence>`)
    mount({ model, selectedIds: new Set([id]) })
    const first = holdNextStep()
    await launch(() => current.start())
    await waitFor(() => expect(runWeiduStep).toHaveBeenCalledTimes(1))
    const heading = `Choose a portrait for ${name} (check mod folder for portraits):`
    const prompt = 'Please choose one of the following:'
    act(() => {
      emit({ kind: 'outputBatch', stream: 'stdout', lines: [heading] })
      emit({ kind: 'inputRequired', prompt: heading })
    })
    expect(current.inputPrompt).toBeNull()
    expect(sendWeiduStdin).not.toHaveBeenCalled()
    await act(async () => {
      emit({ kind: 'outputBatch', stream: 'stdout', lines: ['', prompt] })
      emit({ kind: 'inputRequired', prompt })
      emit({ kind: 'outputBatch', stream: 'stdout', lines: [...options] })
    })
    expect(pushToast).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('needs your input') }))
    expect(sendWeiduStdin).toHaveBeenCalledExactlyOnceWith('1')
    expect(current.run?.runState).toBe('running')
    expect(current.inputPrompt).toBeNull()
    act(() => emit({ kind: 'inputRequired', prompt }))
    expect(current.run?.runState).toBe('waitingForInput')
    expect(sendWeiduStdin).toHaveBeenCalledTimes(1)
    await act(async () => { await current.sendInput('2'); first.resolve(success); await tasks[0] })
  })

  it('handles an input prompt and resumes the same native process after sending input', async () => {
    mount()
    const first = holdNextStep()
    await launch(() => current.start())
    await waitFor(() => expect(runWeiduStep).toHaveBeenCalledTimes(1))
    vi.useFakeTimers()
    act(() => emit({ kind: 'inputRequired', prompt: 'Choose an option' }))
    act(() => emit({ kind: 'inputRequired', prompt: 'Choose an option' }))
    expect(pushToast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sound: true }))
    vi.advanceTimersByTime(65_000)
    expect(current.run?.runState).toBe('waitingForInput')
    expect(current.inputPrompt).toBe('Choose an option')
    await act(async () => current.sendInput('1'))
    expect(current.run!.steps[0]!.inputWaitMs).toBe(65_000)
    expect(sendWeiduStdin).toHaveBeenCalledWith('1')
    expect(runWeiduStep).toHaveBeenCalledTimes(1)
    await act(async () => { first.resolve(success); await tasks[0] })
    expect(current.run?.runState).toBe('completed')
    expect(current.inputPrompt).toBeNull()
  })
})

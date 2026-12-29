import { useBufferedConsoleLines } from './useBufferedConsoleLines'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { InstallSequenceModel, SelectedGame } from '../lib/xml/schema'
import type { GameFolderPaths } from '../lib/ui/gameFolderPrefs'
import { appendTextFileAt, ensureDir } from '../lib/desktop/fsDialogs'
import { installRunLogDir, newInstallRunId } from '../lib/projects'
import { readAppDirPaths } from '../lib/ui/appDirPrefs'
import {
  gameFolderKeyForPhase,
  gameFolderKeyLabel,
  snapshotSourceStep,
  readGameFolderVersions,
} from '../lib/ui/gameFolderPrefs'
import { readWeiduPath } from '../lib/ui/weiduPrefs'
import { skipStep, skipAction, type SkipScope } from '../lib/install/plannedSkips'
import { buildInstallPlan } from '../lib/install/planBuilder'
import { checkInstallCompatibility } from '../lib/desktop/weiduInstall'
import { applyInstallCompatibility, pendingCompatibilitySteps } from '../lib/install/compatibility'
import { syncRunWithPlan } from '../lib/install/installLock'
import { planStepsMatchRun } from '../lib/ui/appSessionPrefs'
import {
  canGoPreviousAt,
  canMoveCursorImmediately,
  canSetBreakpoint,
  canSkipAt,
  canUninstallBackState,
  isStepDone,
  nextActionableCursor,
  stepIndexById,
} from '../lib/install/cursor'
import { consoleLineTone } from '../lib/install/consoleLineHighlight'
import { formatConsoleTs } from '../lib/install/formatConsoleTs'
import type {
  ComponentRunStatus,
  InstallRun,
  InstallRunState,
  InstallStep,
  ModListingCache,
  PlannedSnapshot,
  WeiduInstallEvent,
} from '../lib/install/types'

/** Queued/skipped were never installed — roll back status only, no WeiDU uninstall. */
function shouldSkipWeiduUninstall(status: ComponentRunStatus): boolean {
  return status === 'queued' || status === 'skipped'
}

function resetStepToQueued(step: InstallStep): InstallStep {
  return {
    ...step,
    status: 'queued',
    progress: null,
    errors: [],
    warnings: [],
    finishedAt: undefined,
    startedAt: undefined,
  }
}
import { resolveModForInstall } from '../lib/install/modResolution'
import {
  cancelWeiduStep,
  createNamedBackup,
  gameDirForPhase,
  listenBackupProgress,
  listenStageProgress,
  listenWeiduInstallEvents,
  readGameWeiduLog,
  runWeiduForceUninstall,
  runWeiduStep,
  sendWeiduStdin,
} from '../lib/desktop/weiduInstall'
import { useToast } from '../ui/toasts/toastContext'
import {
  buildComponentInstallTimingRecord,
  componentInstallTimesPath,
  serializeInstallTimingLine,
} from '../lib/install/installTiming'
import { logHasComponent } from '../lib/install/weiduLog'
import {
  applyWeiduLogToSteps,
  importInstalledFromDestinations,
  type WeiduLogImportResult,
} from '../lib/install/weiduLogMap'
import { loadInstallConsoleFromRunLog } from '../lib/install/loadRunConsole'
import {
  INSTALL_FAILURE_STDERR_TAIL_BYTES,
} from '../lib/install/consoleLimits'
import { buildStepFailureErrors } from '../lib/install/stepFailureErrors'
import { reconcileRestoredSteps, type BackupRestoreContext } from '../lib/install/restoreSteps'
import {
  weiduOutputIndicatesSkipped,
  weiduOutputIndicatesSuccessfullyInstalled,
} from '../lib/install/consoleLineHighlight'
import { resolveWeiduStepStatus } from '../lib/install/stepStatus'
import { readTextFileTail } from '../lib/desktop/fsDialogs'
import type { PersistedInstallSession } from '../lib/ui/appSessionPrefs'
import {
  appendRunLogLine,
  appendStepResultsLine,
  stepStreamPaths,
  stepFolderName,
} from '../lib/install/stepLogs'

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** Keep UI-toggled breakpoints / planned snapshots across stale loop `current`. */
function mergeLiveMarkers(
  base: InstallRun,
  live: InstallRun | null | undefined,
): InstallRun {
  if (!live) return base
  return {
    ...base,
    plannedSkipStepIds: live.plannedSkipStepIds,
    breakpointStepIds: live.breakpointStepIds,
    plannedSnapshots: live.plannedSnapshots,
  }
}

function stampLine(text: string): string {
  return `${formatConsoleTs()} ${text}`
}

function logComponentInstallTime(args: {
  backupDir: string
  projectId?: string | null
  runId: string
  game: SelectedGame
  step: InstallStep
  status: InstallStep['status']
  logVerified: boolean
  didStage: boolean
  installStartedAt: string
  installMs: number
}): void {
  const backupDir = args.backupDir.trim()
  const projectId = args.projectId?.trim() ?? ''
  if (!backupDir || !projectId) return
  const record = buildComponentInstallTimingRecord({
    projectId,
    runId: args.runId,
    game: args.game,
    phase: args.step.phase,
    componentId: args.step.componentId,
    modId: args.step.modId,
    weiduModId: args.step.stagedFolderName,
    weiduNumber: args.step.weiduNumber,
    status: args.status,
    logVerified: args.logVerified,
    didStage: args.didStage,
    startedAt: args.step.startedAt,
    installStartedAt: args.installStartedAt,
    finishedAt: args.step.finishedAt,
    installMs: args.installMs,
  })
  if (!record) return
  void appendTextFileAt(
    componentInstallTimesPath(backupDir),
    serializeInstallTimingLine(record),
  ).catch((err) => {
    console.warn('Failed to log component install time', err)
  })
}

export interface InstallRunInitialState {
  installSession: PersistedInstallSession
}

export function useInstallRun(options: {
  model: InstallSequenceModel
  selectedIds: ReadonlySet<string>
  game: SelectedGame | null
  gameFolders: GameFolderPaths
  projectId?: string | null
  /** On-disk project folder under `{dataRoot}/projects/`. */
  projectFolderName?: string | null
  initialInstallState?: InstallRunInitialState | null
  /** Reverse-mapped WeiDU.log hits for alreadyInstalled marks. */
  weiduLogImport?: WeiduLogImportResult | null
  /** Replace the project's identified installs after a backup restore. */
  onWeiduLogImportChange?: (result: WeiduLogImportResult) => void
  /** @deprecated Unused — console tails load whenever the run is hydrated (project open). */
  active?: boolean
  /** When true, pause after a step with WeiDU exit code 3 (installed with warnings). */
  pauseOnWarnings?: boolean
  /** When true, keep a failed step as Failed and continue to the next package. */
  autoSkipOnErrors?: boolean
}) {
  const {
    model,
    selectedIds,
    game,
    gameFolders,
    projectId,
    projectFolderName,
    initialInstallState,
    weiduLogImport = null,
    onWeiduLogImportChange,
    pauseOnWarnings = false,
    autoSkipOnErrors = false,
  } = options
  const pauseOnWarningsRef = useRef(pauseOnWarnings)
  pauseOnWarningsRef.current = pauseOnWarnings
  const autoSkipOnErrorsRef = useRef(autoSkipOnErrors)
  autoSkipOnErrorsRef.current = autoSkipOnErrors
  const [run, setRun] = useState<InstallRun | null>(() => {
    const session = initialInstallState?.installSession
    return session?.run ?? null
  })
  const [consoleLines, setConsoleLines, appendConsoleLines] = useBufferedConsoleLines()
  const [commandLines, setCommandLines, appendCommandLines] = useBufferedConsoleLines()
  const [resultLines, setResultLines, appendResultLines] = useBufferedConsoleLines()
  const [inputPrompt, setInputPrompt] = useState<string | null>(null)
  // The async runner holds its own step snapshot across the WeiDU await.
  const inputClock = useRef<{ waitingSinceMs?: number; inputWaitMs: number }>({ inputWaitMs: 0 })
  const endInputWait = useCallback(() => {
    const { waitingSinceMs, inputWaitMs } = inputClock.current
    if (waitingSinceMs == null) return
    setInputPrompt(null)
    inputClock.current = { inputWaitMs: inputWaitMs + Math.max(0, Date.now() - waitingSinceMs) }
    return inputClock.current.inputWaitMs
  }, [])
  const [skipReminder, setSkipReminder] = useState<Pick<InstallRun, 'runId' | 'cursor' | 'runState'> | null>(null)
  const [paused, setPaused] = useState(
    () => initialInstallState?.installSession.transport.paused ?? false,
  )
  const [pausePending, setPausePending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [skipping, setSkipping] = useState(false)
  const [goingPrevious, setGoingPrevious] = useState(false)
  const [plannedSnapshotBusy, setPlannedSnapshotBusy] = useState(false)
  const { pushToast } = useToast()

  useEffect(() => {
    if (!skipReminder) return
    if (run?.runId !== skipReminder.runId || run.cursor !== skipReminder.cursor ||
        run.runState !== skipReminder.runState || run.cursor >= run.steps.length) {
      setSkipReminder(null)
      return
    }
    const timer = window.setTimeout(() => {
      setSkipReminder(null)
      pushToast({ sound: true, tone: 'success', message: 'Installation is still paused after Skip. Press Play to continue.' })
    }, 60_000)
    return () => window.clearTimeout(timer)
  }, [skipReminder, run?.runId, run?.cursor, run?.runState, run?.steps.length, pushToast])
  const [activeStepId, setActiveStepId] = useState<string | null>(() => {
    const session = initialInstallState?.installSession
    if (!session) return null
    const step = session.run.steps[session.run.cursor]
    return step?.stepId ?? session.run.steps[0]?.stepId ?? null
  })
  const cacheRef = useRef<ModListingCache>(new Map())
  const runningRef = useRef(false)
  const pausedRef = useRef(false)
  const pausePendingRef = useRef(false)
  const skipAfterStop = useRef(false)
  const stoppedStep = useRef<InstallStep | null>(null)
  const stopRequestedRef = useRef(false)
  const activeStepIdRef = useRef<string | null>(null)
  const runRef = useRef<InstallRun | null>(null)
  /** Current step results file for the active WeiDU step (disk-only). */
  const activeResultsPathRef = useRef<string | null>(null)
  const logDirRef = useRef<string>('')
  /** Load disk console tails once per InstallStation mount (first open after app/project). */
  const didLoadConsoleRef = useRef(false)

  useEffect(() => {
    logDirRef.current = run?.logDir ?? ''
  }, [run?.logDir])

  useEffect(() => {
    pausedRef.current = paused
  }, [paused])

  useEffect(() => {
    activeStepIdRef.current = activeStepId
  }, [activeStepId])

  useEffect(() => {
    runRef.current = run
  }, [run])

  useEffect(() => {
    if (didLoadConsoleRef.current) return
    const logDir = run?.logDir
    if (!logDir) return
    const live =
      run?.runState === 'running' || run?.runState === 'waitingForInput'
    if (live) return
    didLoadConsoleRef.current = true
    let cancelled = false
    void loadInstallConsoleFromRunLog(logDir).then((loaded) => {
      if (cancelled) return
      if (
        loaded.consoleLines.length === 0 &&
        loaded.commandLines.length === 0 &&
        loaded.resultLines.length === 0
      ) {
        return
      }
      setConsoleLines(loaded.consoleLines)
      setCommandLines(loaded.commandLines)
      setResultLines(loaded.resultLines)
    })
    return () => {
      cancelled = true
    }
  }, [run?.logDir, run?.runId, run?.runState])

  const rawPlanSteps = useMemo(() => {
    if (!game) return []
    return buildInstallPlan(model, selectedIds, game)
  }, [model, selectedIds, game])

  const planSteps = useMemo((): InstallStep[] => {
    const asSteps: InstallStep[] = rawPlanSteps.map((s) => ({
      ...s,
      tp2Path: '',
      stagedFolderName: '',
      weiduNumber: null,
      languageIndex: null,
      progress: null,
      resultLines: [],
    }))
    return weiduLogImport ? applyWeiduLogToSteps(asSteps, weiduLogImport) : asSteps
  }, [rawPlanSteps, weiduLogImport])

  /** Install cursor step id for table highlight (`InstallRun.cursor`). */
  const cursorStepId = useMemo(() => {
    const displaySteps = run?.steps ?? planSteps
    const cursorIndex = run?.cursor ?? nextActionableCursor(planSteps, 0)
    if (cursorIndex >= displaySteps.length) return null
    return displaySteps[cursorIndex]?.stepId ?? null
  }, [run, planSteps])

  useEffect(() => {
    if (!run) return
    const state = run.runState
    if (state === 'running' || state === 'waitingForInput') {
      return
    }
    if (planStepsMatchRun(run, rawPlanSteps)) return
    const synced = syncRunWithPlan(run, rawPlanSteps)
    const marked = weiduLogImport
      ? applyWeiduLogToSteps(synced.steps, weiduLogImport)
      : synced.steps
    const cursor = nextActionableCursor(marked, synced.cursor)
    const next = { ...synced, steps: marked, cursor }
    setRun(next)
    runRef.current = next
  }, [rawPlanSteps, run, weiduLogImport])

  useEffect(() => {
    if (!weiduLogImport) return
    const current = runRef.current
    if (!current) return
    if (
      current.runState === 'running' ||
      current.runState === 'waitingForInput'
    ) {
      return
    }
    const steps = applyWeiduLogToSteps(current.steps, weiduLogImport)
    if (steps === current.steps) return
    const cursor = nextActionableCursor(steps, current.cursor)
    const next = { ...current, steps, cursor }
    setRun(next)
    runRef.current = next
  }, [weiduLogImport])

  const persistCommandLine = useCallback((stamped: string) => {
    appendRunLogLine(logDirRef.current, 'run-commands.log', stamped)
  }, [])

  const persistResultLine = useCallback((stamped: string) => {
    appendRunLogLine(logDirRef.current, 'run-results.log', stamped)
    appendStepResultsLine(activeResultsPathRef.current, stamped)
  }, [])

  /** Append to Commands (+ Results if highlighted). Returns stamped line. */
  const pushConsoleLine = useCallback(
    (text: string): string => {
      const stamped = stampLine(text)
      appendCommandLines([stamped])
      persistCommandLine(stamped)
      if (consoleLineTone(text) != null) {
        appendResultLines([stamped])
        persistResultLine(stamped)
      }
      return stamped
    },
    [appendCommandLines, appendResultLines, persistCommandLine, persistResultLine],
  )

  const pushConsoleLines = useCallback(
    (texts: string[]) => {
      for (const text of texts) pushConsoleLine(text)
    },
    [pushConsoleLine],
  )

  const appendCommandLine = useCallback(
    (message: string) => {
      const stamped = stampLine(message)
      appendCommandLines([stamped])
      persistCommandLine(stamped)
    },
    [appendCommandLines, persistCommandLine],
  )

  const initRun = useCallback(() => {
    if (!game) return null
    const appDirs = readAppDirPaths()
    const existing = runRef.current
    const reuseId = existing?.runId?.trim() || ''
    const reuseLog = existing?.logDir?.trim() || ''
    const runId = reuseId || newInstallRunId()
    const backupDir = appDirs.backupDir.trim()
    const folder = projectFolderName?.trim() || ''
    const logDir =
      reuseLog ||
      (backupDir && folder ? installRunLogDir(backupDir, folder, runId) : '')
    if (logDir && !reuseLog) void ensureDir(logDir)
    const steps: InstallStep[] = planSteps.map((s) => ({
      ...s,
      resultLines: [],
    }))
    const cursor = nextActionableCursor(steps, 0)
    const next: InstallRun = {
      runId,
      game,
      steps,
      cursor,
      runState: 'idle',
      breakpointStepIds: [],
      plannedSnapshots: [],
      logDir,
      artifactsCleaned: false,
    }
    setRun(next)
    runRef.current = next
    logDirRef.current = logDir
    activeResultsPathRef.current = null
    setConsoleLines([])
    setCommandLines([])
    setResultLines([])
    setInputPrompt(null)
    setPaused(false)
    pausedRef.current = false
    setPausePending(false)
    pausePendingRef.current = false
    stopRequestedRef.current = false
    setStopping(false)
    setActiveStepId(steps[cursor]?.stepId ?? steps[0]?.stepId ?? null)
    cacheRef.current = new Map()
    return next
  }, [game, planSteps, projectFolderName])

  const ensureIdleRun = useCallback((): InstallRun | null => {
    if (runRef.current) return runRef.current
    return initRun()
  }, [initRun])

  const clearInstallRun = useCallback(() => {
    setRun(null)
    runRef.current = null
    logDirRef.current = ''
    activeResultsPathRef.current = null
    setConsoleLines([])
    setCommandLines([])
    setResultLines([])
    setInputPrompt(null)
    setPaused(false)
    pausedRef.current = false
    setPausePending(false)
    pausePendingRef.current = false
    stopRequestedRef.current = false
    setStopping(false)
    setActiveStepId(null)
    cacheRef.current = new Map()
  }, [])

  useEffect(() => {
    let cancelled = false
    let unlisten: { current?: () => void } = {}
    const choicePrompt = /^Please choose one of the following:$/i
    const portraitPrompts = new Map([
      ['vienxay:0', /^Choose a portrait for Vienxay\b/i],
      ['cassianpc:0', /^Choose a portrait for Cassia\b/i],
    ])
    let pendingPortrait: RegExp | undefined
    const showPrompt = (prompt: string) => {
      if (stopRequestedRef.current || !runningRef.current) return
      setInputPrompt(prompt)
      if (inputClock.current.waitingSinceMs != null) return
      const waitingSinceMs = Date.now()
      inputClock.current.waitingSinceMs = waitingSinceMs
      pushToast({ sound: true, tone: 'success', message: 'WeiDU needs your input. Reply in the install console.' })
      setRun((r) => r && ({
        ...r,
        runState: 'waitingForInput',
        steps: r.steps.map((step, i) => i === r.cursor ? { ...step, waitingSinceMs } : step),
      }))
    }
    void listenWeiduInstallEvents((ev: WeiduInstallEvent) => {
      const run = runRef.current
      const componentId = run?.steps[run.cursor]?.componentId
      const portraitPrompt = portraitPrompts.get(componentId?.toLowerCase() ?? '')
      if (ev.kind === 'output' || ev.kind === 'outputBatch') {
        const texts = ev.kind === 'outputBatch' ? ev.lines : [ev.text]
        // WeiDU can split the heading and the generic choice prompt across batches.
        if (portraitPrompt) {
          for (const text of texts) {
            const line = text.trim()
            if (line && !choicePrompt.test(line)) {
              pendingPortrait = portraitPrompt.test(line) ? portraitPrompt : undefined
            }
          }
        }
        const stamped = texts.map(stampLine)
        appendConsoleLines(stamped)
        const highlights = stamped.filter((_, i) => consoleLineTone(texts[i]) != null)
        if (highlights.length > 0) {
          appendResultLines(highlights)
          persistResultLine(highlights.join('\n'))
        }
      } else if (ev.kind === 'commandLogged') {
        const stamped = stampLine(ev.command)
        appendCommandLines([stamped])
        persistCommandLine(stamped)
      } else if (ev.kind === 'inputRequired') {
        // The native classifier flags both "Choose ...:" and "Please choose ...:".
        // Keep the heading pending and answer only the second event.
        const prompt = ev.prompt.trim()
        const matchingHeading = portraitPrompt && pendingPortrait === portraitPrompt
        if (matchingHeading && portraitPrompt.test(prompt)) return
        const answerPortrait = matchingHeading && choicePrompt.test(prompt)
        pendingPortrait = undefined
        const keepItems = componentId?.toLowerCase() === 'randomiser:1300'
          && prompt.toLowerCase().includes('do you wish to leave these items where they are?')
        if (answerPortrait || keepItems) {
          const stepId = activeStepIdRef.current
          void sendWeiduStdin(keepItems ? 'y' : '1').then(
            () => pushConsoleLine(keepItems
              ? '[info] Randomiser:1300 — left items used by other mods in place (y).'
              : `[info] ${componentId} — selected default portrait (1).`),
            () => {
              if (activeStepIdRef.current === stepId && runRef.current?.runState === 'running') {
                showPrompt(ev.prompt)
              }
            },
          )
        } else {
          showPrompt(ev.prompt)
        }
      } else if (ev.kind === 'classified') {
        // App-synthesized lines → Commands only (never WeiDU tab).
        const text = `[${ev.level}] ${ev.message}`
        const stamped = stampLine(text)
        appendCommandLines([stamped])
        persistCommandLine(stamped)
        if (consoleLineTone(text) != null) {
          appendResultLines([stamped])
          persistResultLine(stamped)
        }
      } else if (ev.kind === 'stepStarted') {
        pendingPortrait = undefined
        setActiveStepId(ev.stepId)
        setRun((r) => {
          if (!r) return r
          return {
            ...r,
            steps: r.steps.map((s) =>
              s.stepId === ev.stepId
                ? {
                    ...s,
                    status: 'installing',
                    progress: {
                      filesDone: 0,
                      bytesDone: 0,
                      indeterminate: true,
                      label: 'Installing…',
                    },
                  }
                : s,
            ),
            runState: 'running',
          }
        })
      } else if (ev.kind === 'stepFinished') {
        setRun((r) => {
          if (!r) return r
          return {
            ...r,
            steps: r.steps.map((s) => {
              if (s.stepId !== ev.stepId) return s
              const status = ev.success
                ? 'succeeded'
                : s.status === 'needsInput'
                  ? 'needsInput'
                  : 'failed'
              return {
                ...s,
                status,
                progress: null,
                finishedAt: new Date().toISOString(),
              }
            }),
          }
        })
      }
    }).then((fn) => {
      if (cancelled) {
        fn()
        return
      }
      unlisten.current = fn
    })
    return () => {
      cancelled = true
      unlisten.current?.()
    }
  }, [appendConsoleLines, appendCommandLines, appendResultLines, persistCommandLine, persistResultLine, pushConsoleLine, pushToast])

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    void listenStageProgress((payload) => {
      const stepId = activeStepIdRef.current
      if (!stepId) return
      const label =
        payload.phase === 'done'
          ? `Copied ${payload.filesDone} files · ${formatBytes(payload.bytesDone)}`
          : payload.filesDone > 0
            ? `${payload.filesDone} files · ${formatBytes(payload.bytesDone)}`
            : payload.message || 'Copying…'
      setRun((r) => {
        if (!r) return r
        return {
          ...r,
          steps: r.steps.map((s) =>
            s.stepId === stepId
              ? {
                  ...s,
                  status: s.status === 'copying' ? 'copying' : s.status,
                  progress: {
                    filesDone: payload.filesDone,
                    bytesDone: payload.bytesDone,
                    indeterminate: true,
                    label,
                  },
                }
              : s,
          ),
        }
      })
      if (payload.phase === 'start' || payload.phase === 'done') {
        pushConsoleLine(`[stage] ${payload.message}`)
      }
    }).then((fn) => {
      if (cancelled) {
        fn()
        return
      }
      unlisten = fn
    })
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [pushConsoleLine])

  const withNormalizedCursor = useCallback((current: InstallRun): InstallRun => {
    const cursor = nextActionableCursor(current.steps, current.cursor)
    const step = current.steps[cursor]
    setActiveStepId(step?.stepId ?? current.steps[current.cursor]?.stepId ?? null)
    return { ...current, cursor }
  }, [])

  const ensureStepResolvedForUninstall = useCallback(
    async (current: InstallRun, index: number): Promise<InstallStep> => {
      let step = current.steps[index]!
      if (step.tp2Path && step.weiduNumber != null) return step

      const gameDir = gameDirForPhase(current.game, step.phase, gameFolders)
      const weiduPath = readWeiduPath()
      const appDirs = readAppDirPaths()
      const gameVersion =
        readGameFolderVersions()[gameFolderKeyForPhase(current.game, step.phase)] ?? ''
      const componentNode = model.componentsById.get(step.componentId)
      const componentNodes = componentNode ? [componentNode] : []

      const resolved = await resolveModForInstall(
        cacheRef.current,
        weiduPath,
        appDirs.modsDownloadDir,
        gameDir,
        step.modId,
        componentNodes,
        gameVersion,
      )

      const r = resolved.componentResults.get(step.componentId)
      const weiduNumber = r?.weiduNumber ?? null

      return {
        ...step,
        tp2Path: resolved.tp2Path,
        stagedFolderName: resolved.stagedFolderName,
        weiduNumber,
        languageIndex: resolved.languageIndex,
      }
    },
    [gameFolders, model.componentsById],
  )

  const uninstallStepAtIndex = useCallback(
    async (current: InstallRun, index: number): Promise<InstallStep> => {
      const gameDir = gameDirForPhase(
        current.game,
        current.steps[index]!.phase,
        gameFolders,
      )
      let step = await ensureStepResolvedForUninstall(current, index)

      if (step.weiduNumber != null && step.tp2Path && gameDir) {
        const weiduNumber = step.weiduNumber
        try {
          pushConsoleLine(
            `[uninstall] ${step.modId} (${weiduNumber})…`,
          )
          activeStepIdRef.current = step.stepId
          const folder = stepFolderName(step, index)
          const stepDir = current.logDir
            ? `${current.logDir.replace(/\\/g, '/').replace(/\/$/, '')}/${folder}`
            : ''
          const paths = stepDir ? stepStreamPaths(stepDir, step) : null
          activeResultsPathRef.current = paths?.resultsPath ?? null
          if (paths) {
            step = {
              ...step,
              stdoutLogPath: paths.modPath,
              stderrLogPath: paths.componentPath,
            }
          }
          await runWeiduForceUninstall({
            weiduPath: readWeiduPath(),
            tp2Path: step.tp2Path,
            gameDir,
            componentNumber: weiduNumber,
            languageIndex: step.languageIndex,
            logDir: current.logDir,
            stepFolder: folder,
          })
          pushConsoleLine(`[uninstall] Finished ${step.modId}`)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          pushConsoleLine(`[error] Uninstall failed: ${message}`)
        } finally {
          activeResultsPathRef.current = null
        }
      }

      return {
        ...step,
        status: 'queued',
        progress: null,
        errors: [],
        warnings: [],
        finishedAt: undefined,
        startedAt: undefined,
      }
    },
    [
      ensureStepResolvedForUninstall,
      gameFolders,
      pushConsoleLine,
    ],
  )

  const applyManualSkip = useCallback((current: InstallRun) => {
    const i = current.cursor
    const step = current.steps[i]
    if (!step) return

    setSkipping(true)
    try {
      const label = `${step.modId} (${step.componentId})`
      const skipped = skipStep(current, i)
      const keepState: InstallRunState =
        current.runState === 'waitingForInput' ? 'stopped' : current.runState
      const next: InstallRun = withNormalizedCursor({
        ...skipped,
        runState: keepState,
      })
      setRun(next)
      setActiveStepId(next.steps[next.cursor]?.stepId ?? null)
      setInputPrompt(null)
      setSkipReminder({ runId: next.runId, cursor: next.cursor, runState: next.runState })
      appendCommandLine(`Step skipped: ${label}`)
    } finally {
      setSkipping(false)
    }
  }, [appendCommandLine, withNormalizedCursor])

  const applyStoppedAtCursor = useCallback(
    async (
      current: InstallRun,
      index: number,
      step: InstallStep,
      gameDir: string,
    ): Promise<InstallRun> => {
      if (step.weiduNumber != null && step.tp2Path && gameDir) {
        const weiduNumber = step.weiduNumber
        try {
          pushConsoleLine(
            `[stop] Force-uninstall ${step.modId} (${weiduNumber})…`,
          )
          activeStepIdRef.current = step.stepId
          const folder = stepFolderName(step, index)
          const stepDir = current.logDir
            ? `${current.logDir.replace(/\\/g, '/').replace(/\/$/, '')}/${folder}`
            : ''
          const paths = stepDir ? stepStreamPaths(stepDir, step) : null
          activeResultsPathRef.current = paths?.resultsPath ?? null
          if (paths) {
            step = {
              ...step,
              stdoutLogPath: paths.modPath,
              stderrLogPath: paths.componentPath,
            }
          }
          await runWeiduForceUninstall({
            weiduPath: readWeiduPath(),
            tp2Path: step.tp2Path,
            gameDir,
            componentNumber: weiduNumber,
            languageIndex: step.languageIndex,
            logDir: current.logDir,
            stepFolder: folder,
          })
          pushConsoleLine(`[stop] Force-uninstall finished for ${step.modId}`)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          pushConsoleLine(`[error] Force-uninstall failed: ${message}`)
        } finally {
          activeResultsPathRef.current = null
        }
      }

      const frozen = stoppedStep.current
      stoppedStep.current = null
      const reset: InstallStep = {
        ...step,
        status: 'queued',
        progress: null,
        errors: [],
        startedAt: frozen?.startedAt,
        finishedAt: frozen?.finishedAt,
        inputWaitMs: frozen?.inputWaitMs,
        waitingSinceMs: undefined,
      }
      const next: InstallRun = {
        ...current,
        steps: current.steps.map((s, idx) => (idx === index ? reset : s)),
        cursor: index,
        runState: 'stopped',
      }
      setRun(next)
      setActiveStepId(reset.stepId)
      setPaused(false)
      pausedRef.current = false
      setPausePending(false)
      pausePendingRef.current = false
      stopRequestedRef.current = false
      setStopping(false)
      appendCommandLine('Installation stopped')
      if (skipAfterStop.current) {
        skipAfterStop.current = false
        applyManualSkip(next)
      }
      return next
    },
    [
      applyManualSkip,
      appendCommandLine,
      pushConsoleLine,
    ],
  )

  const finishStepIteration = useCallback(
    (
      current: InstallRun,
      index: number,
      step: InstallStep,
      failed: boolean,
      pauseMessage?: string | null,
    ): { current: InstallRun; shouldExit: boolean } => {
      let next: InstallRun = {
        ...mergeLiveMarkers(current, runRef.current),
        steps: current.steps.map((s, idx) => (idx === index ? step : s)),
        cursor: failed ? index : index + 1,
      }
      next = withNormalizedCursor(next)

      if (failed) {
        setRun({ ...next, runState: 'failed' })
        return { current: next, shouldExit: true }
      }

      const shouldPause = pausePendingRef.current || !!pauseMessage
      if (shouldPause) {
        pausePendingRef.current = false
        pausedRef.current = true
        setPausePending(false)
        setPaused(true)
        setRun({ ...next, runState: 'paused' })
        appendCommandLine(pauseMessage?.trim() || 'Installation paused')
        return { current: next, shouldExit: false }
      }

      setRun({ ...next, runState: 'running' })
      return { current: next, shouldExit: false }
    },
    [appendCommandLine, withNormalizedCursor],
  )

  const takePlannedSnapshot = useCallback(
    async (
      current: InstallRun,
      index: number,
      planned: PlannedSnapshot,
    ): Promise<{ current: InstallRun; failed: boolean }> => {
      const step = current.steps[index]!
      const source = snapshotSourceStep(current.steps, index) ?? step
      const gameKey = gameFolderKeyForPhase(current.game, source.phase)
      const gameLabel = gameFolderKeyLabel(gameKey)
      const gameDir = gameDirForPhase(current.game, source.phase, gameFolders)
      const backupRoot = readAppDirPaths().backupDir.trim()

      const snapshotting: InstallStep = {
        ...step,
        status: 'copying',
        progress: {
          filesDone: 0,
          bytesDone: 0,
          indeterminate: true,
          label: `Snapshotting ${gameLabel}…`,
        },
      }
      let next: InstallRun = {
        ...current,
        steps: current.steps.map((s, idx) => (idx === index ? snapshotting : s)),
        cursor: index,
        runState: 'paused',
      }
      setActiveStepId(step.stepId)
      pausedRef.current = true
      pausePendingRef.current = false
      setPausePending(false)
      setPaused(true)
      setPlannedSnapshotBusy(true)
      setRun(next)
      runRef.current = next
      appendCommandLine(
        `Planned snapshot: copying ${gameLabel} as "${planned.name}"…`,
      )

      let unlisten: (() => void) | undefined
      try {
        if (!gameDir) {
          throw new Error(`Set ${gameLabel} game folder in Settings.`)
        }
        if (!backupRoot) {
          throw new Error('Set the main data folder in Settings.')
        }

        unlisten = await listenBackupProgress((payload) => {
          const label =
            payload.bytesTotal > 0
              ? `Snapshotting ${gameLabel}… ${formatBytes(payload.bytesDone)} / ${formatBytes(payload.bytesTotal)}`
              : payload.message || `Snapshotting ${gameLabel}…`
          setRun((r) => {
            if (!r) return r
            return {
              ...r,
              steps: r.steps.map((s) =>
                s.stepId === step.stepId
                  ? {
                      ...s,
                      progress: {
                        filesDone: payload.filesDone,
                        bytesDone: payload.bytesDone,
                        indeterminate: payload.bytesTotal === 0,
                        label,
                      },
                    }
                  : s,
              ),
            }
          })
        })

        await createNamedBackup({
          sourceDir: gameDir,
          backupRoot,
          gameKey,
          kind: 'snapshot',
          name: planned.name,
          excludeSafeDirs: false,
        })

        next = runRef.current ?? next
        const cleared: InstallStep = {
          ...next.steps[index]!,
          status: 'queued',
          progress: null,
        }
        next = {
          ...next,
          plannedSnapshots: next.plannedSnapshots.filter(
            (s) => s.stepId !== step.stepId,
          ),
          steps: next.steps.map((s, idx) => (idx === index ? cleared : s)),
          cursor: index,
          runState: 'running',
        }
        pausedRef.current = false
        setPaused(false)
        setRun(next)
        runRef.current = next
        appendCommandLine(`Snapshot saved: ${planned.name} (${gameKey})`)
        pushToast({
          sound: true,
          tone: 'success',
          message: `Snapshot saved: ${planned.name}`,
        })
        return { current: next, failed: false }
      } catch (e) {
        const message = String(e)
        next = runRef.current ?? next
        const reset: InstallStep = {
          ...next.steps[index]!,
          status: 'queued',
          progress: null,
        }
        const halted = withNormalizedCursor({
          ...next,
          steps: next.steps.map((s, idx) => (idx === index ? reset : s)),
          cursor: index,
          runState: 'paused',
        })
        pausedRef.current = true
        pausePendingRef.current = false
        setPausePending(false)
        setPaused(true)
        setRun(halted)
        runRef.current = halted
        appendCommandLine(`Snapshot failed: ${message}`)
        pushToast({ sound: true, tone: 'error', message })
        return { current: halted, failed: true }
      } finally {
        unlisten?.()
        setPlannedSnapshotBusy(false)
      }
    },
    [
      appendCommandLine,
      gameFolders,
      pushToast,
      withNormalizedCursor,
    ],
  )

  const executeFromCursor = useCallback(
    async (startRun: InstallRun) => {
      if (runningRef.current) return
      runningRef.current = true
      stopRequestedRef.current = false
      let current = startRun
      setRun({ ...current, runState: 'running' })

      try {
        // Check the whole remaining plan before staging any component. In
        // particular, auto-skip-on-errors must not bypass an EEex blocker.
        try {
          const issues = await checkInstallCompatibility(
            pendingCompatibilitySteps(current).map((step) => ({
              stepId: step.stepId,
              componentId: step.componentId,
              modId: step.modId,
              gameDir: gameDirForPhase(current.game, step.phase, gameFolders),
            })),
          )
          current = applyInstallCompatibility(mergeLiveMarkers(current, runRef.current), issues)
          for (const issue of issues) {
            if (issue.action === 'skip') appendCommandLine(`[compatibility] ${issue.reason}`)
          }
          setRun({ ...current, runState: 'running' })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          appendCommandLine(`[compatibility] ${message}`)
          pushToast({ sound: true, tone: 'error', message })
          setRun({ ...current, runState: 'failed' })
          return
        }
        for (let i = current.cursor; i < current.steps.length; i++) {
          current = mergeLiveMarkers(current, runRef.current)

          while (pausedRef.current) {
            if (stopRequestedRef.current) {
              const step = current.steps[i]!
              const gameDir = gameDirForPhase(current.game, step.phase, gameFolders)
              await applyStoppedAtCursor(current, i, step, gameDir)
              runningRef.current = false
              return
            }
            await new Promise((r) => setTimeout(r, 200))
          }

          if (stopRequestedRef.current) {
            const step = current.steps[i]!
            const gameDir = gameDirForPhase(current.game, step.phase, gameFolders)
            await applyStoppedAtCursor(current, i, step, gameDir)
            runningRef.current = false
            return
          }

          let step = current.steps[i]!
          if (
            step.status === 'succeeded' ||
            step.status === 'alreadyInstalled' ||
            step.status === 'skipped'
          ) {
            continue
          }

          if (current.plannedSkipStepIds?.includes(step.stepId)) {
            current = { ...skipStep(current, i), runState: 'running' }
            runRef.current = current
            setRun(current)
            appendCommandLine('Skipped as planned: ' + step.componentId)
            continue
          }

          const planned = current.plannedSnapshots.find(
            (s) => s.stepId === step.stepId,
          )
          if (planned) {
            const snap = await takePlannedSnapshot(current, i, planned)
            current = mergeLiveMarkers(snap.current, runRef.current)
            if (snap.failed) {
              runningRef.current = false
              return
            }
            step = current.steps[i]!
          }

          current = mergeLiveMarkers(current, runRef.current)
          if (current.breakpointStepIds.includes(step.stepId)) {
            const halted = withNormalizedCursor({
              ...current,
              breakpointStepIds: current.breakpointStepIds.filter(
                (id) => id !== step.stepId,
              ),
              cursor: i,
              runState: 'paused',
            })
            pausedRef.current = true
            pausePendingRef.current = false
            setPausePending(false)
            setPaused(true)
            setRun(halted)
            runRef.current = halted
            appendCommandLine(`Breakpoint hit: ${step.modId}`)
            pushToast({
              sound: true,
              tone: 'success',
              message: `Breakpoint hit: ${step.modId}`,
            })
            runningRef.current = false
            return
          }

          try {
            const gameDir = gameDirForPhase(current.game, step.phase, gameFolders)
            setActiveStepId(step.stepId)
            inputClock.current = { inputWaitMs: 0 }
            step = {
              ...step,
              finishedAt: undefined,
              waitingSinceMs: undefined,
              inputWaitMs: 0,
              status: 'copying',
              startedAt: new Date().toISOString(),
              progress: {
                filesDone: 0,
                bytesDone: 0,
                indeterminate: true,
                label: 'Preparing…',
              },
            }
            current = mergeLiveMarkers(
              {
                ...current,
                steps: current.steps.map((s, idx) => (idx === i ? step : s)),
                cursor: i,
              },
              runRef.current,
            )
            setRun({ ...current, runState: 'running' })
            pushConsoleLine(
              `[stage] Resolving ${step.modId} for ${gameDir || '(no game dir)'}…`,
            )

            const weiduPath = readWeiduPath()
            const appDirs = readAppDirPaths()
            const gameVersion =
              readGameFolderVersions()[
                gameFolderKeyForPhase(current.game, step.phase)
              ] ?? ''
            const componentNode = model.componentsById.get(step.componentId)
            const componentNodes = componentNode ? [componentNode] : []

            const resolved = await resolveModForInstall(
              cacheRef.current,
              weiduPath,
              appDirs.modsDownloadDir,
              gameDir,
              step.modId,
              componentNodes,
              gameVersion,
            )
            current = mergeLiveMarkers(current, runRef.current)

            if (stopRequestedRef.current) {
              step = {
                ...step,
                tp2Path: resolved.tp2Path,
                stagedFolderName: resolved.stagedFolderName,
                languageIndex: resolved.languageIndex,
              }
              await applyStoppedAtCursor(current, i, step, gameDir)
              runningRef.current = false
              return
            }

            if (resolved.didStage) {
              pushConsoleLines([
                `[stage] Copied ${step.modId} → ${gameDir}/${resolved.stagedFolderName}`,
                `[stage] tp2: ${resolved.tp2Path}`,
              ])
            } else {
              pushConsoleLine(
                `[stage] Reusing staged ${resolved.stagedFolderName} (${resolved.tp2Path})`,
              )
            }

            const errors: string[] = []
            const r = resolved.componentResults.get(step.componentId)
            if (!r) {
              errors.push(`Could not resolve component ${step.componentId}`)
            } else if (r.error) {
              errors.push(r.error)
            }
            const weiduNumber = r?.weiduNumber ?? null

            if (weiduNumber != null && errors.length === 0) {
              pushConsoleLine(
                `[resolve] ${resolved.stagedFolderName} (xml modId=${step.modId}): ${step.componentId}→${weiduNumber}`,
              )
            }

            const stepFolder = stepFolderName(step, i)
            const stepLogDir = current.logDir
              ? `${current.logDir.replace(/\\/g, '/').replace(/\/$/, '')}/${stepFolder}`
              : ''

            if (errors.length > 0 || weiduNumber == null) {
              step = {
                ...step,
                tp2Path: resolved.tp2Path,
                stagedFolderName: resolved.stagedFolderName,
                weiduNumber,
                languageIndex: resolved.languageIndex,
                status: 'needsInput',
                finishedAt: new Date().toISOString(),
                progress: null,
                errors: [...step.errors, ...errors],
                resultLines: [],
              }
              for (const err of errors) {
                pushConsoleLine(`[error] ${err}`)
              }
              if (errors.length === 0) {
                pushConsoleLine(
                  `[error] Could not resolve WeiDU component number for ${step.componentId}`,
                )
              }
              current = mergeLiveMarkers(
                {
                  ...current,
                  steps: current.steps.map((s, idx) => (idx === i ? step : s)),
                  cursor: i,
                },
                runRef.current,
              )
              pushToast({ sound: true, tone: 'error', message: 'Could not resolve the component. Check the install console.' })
              setRun({ ...current, runState: 'waitingForInput' })
              runningRef.current = false
              return
            }

            step = {
              ...step,
              tp2Path: resolved.tp2Path,
              stagedFolderName: resolved.stagedFolderName,
              weiduNumber,
              languageIndex: resolved.languageIndex,
              status: 'installing',
              progress: {
                filesDone: 0,
                bytesDone: 0,
                indeterminate: true,
                label: 'Installing…',
              },
              resultLines: [],
            }
            current = mergeLiveMarkers(
              {
                ...current,
                steps: current.steps.map((s, idx) => (idx === i ? step : s)),
                cursor: i,
              },
              runRef.current,
            )
            setRun({ ...current, runState: 'running' })

            const log = await readGameWeiduLog(gameDir)
            current = mergeLiveMarkers(current, runRef.current)
            if (
              step.weiduNumber != null &&
              logHasComponent(log, step.tp2Path, step.weiduNumber)
            ) {
              step = { ...step, status: 'alreadyInstalled', progress: null }
              const finished = finishStepIteration(current, i, step, false)
              current = finished.current
              if (finished.shouldExit) {
                runningRef.current = false
                return
              }
              continue
            }

            const streamPaths = stepLogDir
              ? stepStreamPaths(stepLogDir, step)
              : null
            activeResultsPathRef.current = streamPaths?.resultsPath ?? null
            step = {
              ...step,
              stdoutLogPath: streamPaths?.modPath,
              stderrLogPath: streamPaths?.componentPath,
            }
            current = mergeLiveMarkers(
              {
                ...current,
                steps: current.steps.map((s, idx) => (idx === i ? step : s)),
              },
              runRef.current,
            )
            setRun({ ...current, runState: 'running' })

            const installStartedAt = new Date().toISOString()
            const didStage = resolved.didStage
            const result = await runWeiduStep({
              weiduPath: readWeiduPath(),
              tp2Path: step.tp2Path,
              gameDir,
              bg1Dir: current.game === 'eet' ? gameFolders.bg1 : undefined,
              componentId: step.componentId,
              componentNumber: weiduNumber,
              languageIndex: step.languageIndex,
              stepId: step.stepId,
              logDir: current.logDir,
              stepFolder,
            }).finally(endInputWait)
            activeResultsPathRef.current = null
            current = mergeLiveMarkers(current, runRef.current)

            if (stopRequestedRef.current) {
              await applyStoppedAtCursor(current, i, step, gameDir)
              runningRef.current = false
              return
            }

            // User cancel (not timeout): same cleanup path as Stop.
            if (result.cancelled && !result.timedOut) {
              await applyStoppedAtCursor(current, i, step, gameDir)
              runningRef.current = false
              return
            }

            const resultsTail = streamPaths
              ? await readTextFileTail(
                  streamPaths.resultsPath,
                  INSTALL_FAILURE_STDERR_TAIL_BYTES,
                )
              : null
            const stdoutTail = streamPaths
              ? await readTextFileTail(
                  streamPaths.modPath,
                  INSTALL_FAILURE_STDERR_TAIL_BYTES,
                )
              : null
            const highlightLines = resultsTail
              ? resultsTail
                  .split(/\r?\n/)
                  .map((l) => l.trimEnd())
                  .filter((l) => l.length > 0)
              : []
            const weiduSkipped =
              weiduOutputIndicatesSkipped(resultsTail) ||
              weiduOutputIndicatesSkipped(stdoutTail) ||
              weiduOutputIndicatesSkipped(highlightLines)
            const weiduSuccessfullyInstalled =
              weiduOutputIndicatesSuccessfullyInstalled(resultsTail) ||
              weiduOutputIndicatesSuccessfullyInstalled(stdoutTail) ||
              weiduOutputIndicatesSuccessfullyInstalled(highlightLines)

            const status = resolveWeiduStepStatus({
              modId: step.modId,
              weiduNumber,
              diagnostics: result.diagnostics,
              timedOut: result.timedOut,
              exitCode: result.exitCode,
              logVerified: result.logVerified,
              skippedFromOutput: weiduSkipped,
              successfullyInstalledFromOutput: weiduSuccessfullyInstalled,
            })

            const warnings = [...step.warnings]
            if (status === 'succeededWithWarnings' && result.exitCode === 3) {
              warnings.push('Installed with warnings (exit code 3)')
            } else if (
              !result.logVerified &&
              status === 'succeededWithWarnings'
            ) {
              warnings.push('WeiDU.log verification incomplete')
            }

            const failureErrors =
              status === 'failed'
                ? buildStepFailureErrors(result, {
                    stderrTail: await readTextFileTail(
                      result.stderrPath,
                      INSTALL_FAILURE_STDERR_TAIL_BYTES,
                    ),
                    highlightLines,
                  })
                : []

            current = mergeLiveMarkers(current, runRef.current)
            step = {
              ...step,
              status,
              inputWaitMs: inputClock.current.inputWaitMs,
              progress: null,
              stdoutLogPath: result.stdoutPath || streamPaths?.modPath,
              stderrLogPath: result.stderrPath || streamPaths?.componentPath,
              debugLogPath: result.debugPath ?? undefined,
              warnings,
              errors:
                status === 'failed'
                  ? [...step.errors, ...failureErrors]
                  : step.errors,
              resultLines: [],
              finishedAt: new Date().toISOString(),
            }

            logComponentInstallTime({
              backupDir: appDirs.backupDir,
              projectId,
              runId: current.runId,
              game: current.game,
              step,
              status,
              logVerified: result.logVerified,
              didStage,
              installStartedAt,
              installMs: result.durationMs,
            })

            const haltOnFail =
              status === 'failed' && !autoSkipOnErrorsRef.current
            const autoSkippedFail =
              status === 'failed' && autoSkipOnErrorsRef.current
            if (autoSkippedFail) {
              appendCommandLine(
                `Auto-skipped after error: ${step.modId} (${step.componentId})`,
              )
            }
            const finished = finishStepIteration(
              current,
              i,
              step,
              haltOnFail,
              status === 'succeededWithWarnings' &&
                result.exitCode === 3 &&
                pauseOnWarningsRef.current
                ? 'Paused after installed with warnings (exit code 3)'
                : null,
            )
            current = finished.current
            if (finished.shouldExit) {
              runningRef.current = false
              return
            }
          } catch (err) {
            if (stopRequestedRef.current) {
              const gameDir = gameDirForPhase(
                current.game,
                step.phase,
                gameFolders,
              )
              await applyStoppedAtCursor(current, i, step, gameDir)
              runningRef.current = false
              return
            }
            const message = err instanceof Error ? err.message : String(err)
            const raw = `[error] ${message}`
            pushConsoleLine(raw)
            activeResultsPathRef.current = null
            step = {
              ...step,
              status: 'failed',
              inputWaitMs: inputClock.current.inputWaitMs,
              progress: null,
              errors: [...step.errors, message],
              resultLines: [],
              finishedAt: new Date().toISOString(),
            }
            current = mergeLiveMarkers(
              {
                ...current,
                steps: current.steps.map((s, idx) => (idx === i ? step : s)),
                cursor: i,
              },
              runRef.current,
            )
            if (autoSkipOnErrorsRef.current) {
              appendCommandLine(
                `Auto-skipped after error: ${step.modId} (${step.componentId})`,
              )
              const finished = finishStepIteration(current, i, step, false)
              current = finished.current
              if (finished.shouldExit) {
                runningRef.current = false
                return
              }
              continue
            }
            setActiveStepId(step.stepId)
            setRun({ ...current, runState: 'failed' })
            runningRef.current = false
            return
          }
        }

        setActiveStepId(null)
        current = mergeLiveMarkers(current, runRef.current)
        setRun({
          ...current,
          steps: current.steps,
          runState: 'completed',
          cursor: current.steps.length,
        })
      } finally {
        runningRef.current = false
      }
    },
    [
      applyStoppedAtCursor,
      endInputWait,
      gameFolders,
      model.componentsById,
      pushConsoleLine,
      pushConsoleLines,
      withNormalizedCursor,
      appendCommandLine,
      finishStepIteration,
      takePlannedSnapshot,
      projectId,
      pushToast,
    ],
  )

  const start = useCallback(
    async (seed?: InstallRun | null) => {
      const next = seed ?? initRun()
      if (!next) return
      appendCommandLine('Installation started')
      await executeFromCursor(next)
    },
    [initRun, executeFromCursor, appendCommandLine],
  )

  const continueRun = useCallback(async () => {
    const current = runRef.current
    if (!current) return
    pausedRef.current = false
    pausePendingRef.current = false
    setPaused(false)
    setPausePending(false)
    stopRequestedRef.current = false
    setInputPrompt(null)
    appendCommandLine('Installation resumed')
    await executeFromCursor({ ...current, runState: 'running' })
  }, [executeFromCursor, appendCommandLine])

  const pause = useCallback(() => {
    const current = runRef.current
    if (!current) return

    if (current.runState === 'running') {
      if (pausePendingRef.current) {
        pausePendingRef.current = false
        setPausePending(false)
        appendCommandLine('Pause cancelled')
        return
      }
      pausePendingRef.current = true
      setPausePending(true)
      appendCommandLine('Pause after current step')
      return
    }

    if (current.runState === 'paused') {
      void continueRun()
    }
  }, [appendCommandLine, continueRun])

  const stop = useCallback(async () => {
    stopRequestedRef.current = true
    const live = runRef.current
    const step = live?.steps[live.cursor]
    if (live && step?.startedAt) {
      const frozen = {
        ...step,
        finishedAt: step.finishedAt ?? new Date(step.waitingSinceMs ?? Date.now()).toISOString(),
        waitingSinceMs: undefined,
      }
      stoppedStep.current = frozen
      setRun({ ...live, steps: live.steps.map((s, i) => i === live.cursor ? frozen : s) })
    }
    setInputPrompt(null)
    pausePendingRef.current = false
    setPausePending(false)
    pausedRef.current = true
    setStopping(true)
    await cancelWeiduStep()
    appendCommandLine('Stop requested — waiting for WeiDU to exit…')

    // waitingForInput / already-idle runner: finalize immediately (no in-flight loop).
    if (!runningRef.current) {
      const current = runRef.current
      if (!current) {
        setStopping(false)
        return
      }
      const i = current.cursor
      const step = current.steps[i]
      if (!step) {
        setRun({ ...current, runState: 'stopped' })
        setPaused(false)
        pausedRef.current = false
        stopRequestedRef.current = false
        setStopping(false)
        appendCommandLine('Installation stopped')
        return
      }
      const gameDir = gameDirForPhase(current.game, step.phase, gameFolders)
      await applyStoppedAtCursor(current, i, step, gameDir)
    }
  }, [appendCommandLine, applyStoppedAtCursor, gameFolders])

  const skipCurrent = useCallback(() => {
    const current = runRef.current ?? ensureIdleRun()
    if (!current || !canSkipAt(current.steps, current.cursor, current.runState)) return
    if (current.runState === 'waitingForInput' && runningRef.current) {
      // Let the active process exit before advancing the cursor.
      skipAfterStop.current = true
      void stop()
      return
    }
    applyManualSkip(current)
  }, [applyManualSkip, ensureIdleRun, stop])

  const goToPreviousStep = useCallback(async () => {
    const current = runRef.current ?? ensureIdleRun()
    if (!current) return false
    if (!canGoPreviousAt(current.steps, current.cursor, current.runState)) {
      return false
    }

    const prev = current.cursor - 1
    if (prev < 0) return false

    setGoingPrevious(true)
    try {
      let steps = [...current.steps]
      const prevStep = steps[prev]!
      const reset = shouldSkipWeiduUninstall(prevStep.status)
        ? resetStepToQueued(prevStep)
        : await uninstallStepAtIndex(current, prev)
      steps[prev] = reset

      const next = withNormalizedCursor({
        ...current,
        steps: steps,
        cursor: prev,
        runState: current.runState,
      })
      setRun(next)
      setActiveStepId(reset.stepId)
      appendCommandLine(`Moved back to ${reset.modId}`)
      return true
    } finally {
      setGoingPrevious(false)
    }
  }, [
    appendCommandLine,
    ensureIdleRun,
    uninstallStepAtIndex,
    withNormalizedCursor,
  ])

  const uninstallBackToStep = useCallback(
    async (targetStepId: string) => {
      const current = runRef.current
      if (!current) return false
      if (!canUninstallBackState(current.runState)) return false

      const targetIdx = stepIndexById(current.steps, targetStepId)
      if (targetIdx < 0) return false
      if (targetIdx >= current.cursor) return false

      let steps = [...current.steps]
      for (let i = current.cursor - 1; i >= targetIdx; i--) {
        const step = steps[i]!
        // Queued/skipped were never installed; still reset status when rolling back.
        if (shouldSkipWeiduUninstall(step.status)) {
          steps[i] = resetStepToQueued(step)
          continue
        }
        steps[i] = await uninstallStepAtIndex({ ...current, steps }, i)
      }

      const next = withNormalizedCursor({
        ...current,
        steps: steps,
        cursor: targetIdx,
        runState: current.runState,
      })
      setRun(next)
      setActiveStepId(steps[targetIdx]?.stepId ?? null)
      appendCommandLine(`Uninstalled back to ${steps[targetIdx]?.modId ?? 'step'}`)
      return true
    },
    [appendCommandLine, uninstallStepAtIndex, withNormalizedCursor],
  )

  const togglePlannedSkip = useCallback((stepId: string, scope: SkipScope) => {
    const current = ensureIdleRun()
    if (!current) return
    const action = skipAction(current, stepId, scope)
    if (!action) return
    const next = { ...current, plannedSkipStepIds: action.ids }
    runRef.current = next
    setRun(next)
    appendCommandLine((action.undo ? 'Skip removed: ' : 'Skip planned: ') + action.label)
  }, [appendCommandLine, ensureIdleRun])

  const toggleBreakpoint = useCallback((stepId: string) => {
    const current = ensureIdleRun()
    if (!current) return
    const idx = stepIndexById(current.steps, stepId)
    if (idx < 0) return
    const step = current.steps[idx]!
    if (!canSetBreakpoint(step, idx, current.cursor, current.runState)) return
    const has = current.breakpointStepIds.includes(stepId)
    const breakpointStepIds = has
      ? current.breakpointStepIds.filter((id) => id !== stepId)
      : [...current.breakpointStepIds, stepId]
    const next = { ...current, breakpointStepIds }
    setRun(next)
    runRef.current = next
    appendCommandLine(
      has ? `Breakpoint removed: ${step.modId}` : `Breakpoint set: ${step.modId}`,
    )
  }, [appendCommandLine, ensureIdleRun])

  const setPlannedSnapshot = useCallback(
    (stepId: string, name: string) => {
      const current = ensureIdleRun()
      if (!current) return
      const trimmed = name.trim()
      if (!trimmed) return
      const idx = stepIndexById(current.steps, stepId)
      if (idx < 0) return
      const step = current.steps[idx]!
      if (!canSetBreakpoint(step, idx, current.cursor, current.runState)) return
      const plannedSnapshots = [
        ...current.plannedSnapshots.filter((s) => s.stepId !== stepId),
        { stepId, name: trimmed },
      ]
      const next = { ...current, plannedSnapshots }
      setRun(next)
      runRef.current = next
      appendCommandLine(`Planned snapshot set: ${step.modId} ("${trimmed}")`)
    },
    [appendCommandLine, ensureIdleRun],
  )

  const clearPlannedSnapshot = useCallback(
    (stepId: string) => {
      const current = ensureIdleRun()
      if (!current) return
      const idx = stepIndexById(current.steps, stepId)
      if (idx < 0) return
      const step = current.steps[idx]!
      if (!current.plannedSnapshots.some((s) => s.stepId === stepId)) return
      const plannedSnapshots = current.plannedSnapshots.filter(
        (s) => s.stepId !== stepId,
      )
      const next = { ...current, plannedSnapshots }
      setRun(next)
      runRef.current = next
      appendCommandLine(`Planned snapshot removed: ${step.modId}`)
    },
    [appendCommandLine, ensureIdleRun],
  )

  const moveCursorToStep = useCallback(
    (targetStepId: string) => {
      const current = runRef.current ?? ensureIdleRun()
      if (!current) return false

      const targetIdx = stepIndexById(current.steps, targetStepId)
      if (targetIdx < 0) return false

      const targetStep = current.steps[targetIdx]
      if (!targetStep || isStepDone(targetStep.status)) return false

      if (!canMoveCursorImmediately(current.runState)) {
        return false
      }

      const next = withNormalizedCursor({
        ...current,
        cursor: targetIdx,
        runState: current.runState,
      })
      setRun(next)
      runRef.current = next
      setActiveStepId(targetStepId)
      appendCommandLine(`Cursor moved to ${current.steps[targetIdx]?.modId}`)
      return true
    },
    [appendCommandLine, ensureIdleRun, withNormalizedCursor],
  )

  const stopRunningInstall = useCallback(async () => {
    if (!runningRef.current) return
    stopRequestedRef.current = true
    setPaused(true)
    await cancelWeiduStep()
    for (let n = 0; n < 200 && runningRef.current; n++) {
      await new Promise((r) => setTimeout(r, 100))
    }
  }, [])

  const restartFromBackup = useCallback(
    async (context: BackupRestoreContext = {}) => {
      if (!game) return
      await stopRunningInstall()

      cacheRef.current = new Map()
      const result = await importInstalledFromDestinations(
        model,
        game,
        gameFolders,
        { refreshListings: true },
      )
      // This scan replaces pre-restore hits, including when no run exists yet.
      onWeiduLogImportChange?.(result)
      const base = runRef.current
      if (base) {
        const steps = reconcileRestoredSteps(base.steps, result, context)
        const nextCursor = nextActionableCursor(steps, 0)
        const next: InstallRun = {
          ...base,
          steps,
          cursor: nextCursor,
          runState: 'idle',
          breakpointStepIds: base.breakpointStepIds ?? [],
          plannedSnapshots: base.plannedSnapshots ?? [],
          artifactsCleaned: false,
        }
        setRun(next)
        runRef.current = next
        setActiveStepId(steps[nextCursor]?.stepId ?? null)
      }
      if (!context.createdAt) {
        setConsoleLines([])
        setCommandLines([])
        setResultLines([])
      }
      setInputPrompt(null)
      activeResultsPathRef.current = null
      setPaused(false)
      pausedRef.current = false
      setPausePending(false)
      pausePendingRef.current = false
      stopRequestedRef.current = false
      setStopping(false)
      appendCommandLine('Installation state updated after restore — press Play to continue')
      for (const error of result.listingErrors) appendCommandLine(`Warning: ${error}`)
      if (result.listingErrors.length > 0) {
        pushToast({ tone: 'error', message: result.listingErrors[0]! })
      }
    },
    [
      game,
      model,
      gameFolders,
      onWeiduLogImportChange,
      appendCommandLine,
      stopRunningInstall,
      pushToast,
    ],
  )

  const sendInput = useCallback(async (text: string) => {
    await sendWeiduStdin(text)
    const inputWaitMs = endInputWait()
    if (inputWaitMs == null) return
    setRun((r) => r?.runState === 'waitingForInput' ? {
      ...r,
      runState: 'running',
      steps: r.steps.map((step, i) => i === r.cursor
        ? { ...step, waitingSinceMs: undefined, inputWaitMs }
        : step),
    } : r)
  }, [endInputWait])

  const effectiveSteps = run?.steps ?? planSteps
  const effectiveCursor = run?.cursor ?? nextActionableCursor(planSteps, 0)
  const effectiveRunState = run?.runState ?? 'idle'
  const canGoPrevious = canGoPreviousAt(
    effectiveSteps,
    effectiveCursor,
    effectiveRunState,
  )
  const canSkip = canSkipAt(effectiveSteps, effectiveCursor, effectiveRunState)

  return {
    run,
    planSteps,
    consoleLines,
    commandLines,
    resultLines,
    inputPrompt,
    paused,
    pausePending,
    stopping,
    skipping,
    goingPrevious,
    activeStepId,
    cursorStepId,
    initRun,
    ensureIdleRun,
    clearInstallRun,
    start,
    continueRun,
    pause,
    stop,
    skipCurrent,
    goToPreviousStep,
    uninstallBackToStep,
    togglePlannedSkip,
    toggleBreakpoint,
    setPlannedSnapshot,
    clearPlannedSnapshot,
    plannedSnapshotBusy,
    moveCursorToStep,
    restartFromBackup,
    stopRunningInstall,
    sendInput,
    appendCommandLine,
    setRun,
    canGoPrevious,
    canSkip,
  }
}

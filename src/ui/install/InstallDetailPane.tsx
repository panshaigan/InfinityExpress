import { useEffect, useState, type ReactNode } from 'react'
import type { InstallRunState, InstallStep } from '../../lib/install/types'
import { consoleLineTone } from '../../lib/install/consoleLineHighlight'
import { isStepDurationLive, stepDurationMs } from '../../lib/install/formatDuration'
import { readTextFile, fileIsNonempty } from '../../lib/desktop/fsDialogs'
import {
  anyStepStreamNonempty,
  readStepStreamLog,
  stepDirFromLogPath,
} from '../../lib/install/stepLogs'
import {
  effectiveModFields,
  type WorkingMod,
} from '../../lib/mods/loadMods'
import { withHtmlPreviewIfNeeded } from '../../lib/mods/modFieldParse'
import type { InstallSequenceModel } from '../../lib/xml/schema'
import { alternativesLabel } from '../../lib/selection/treeAncestry'
import { isHttpUrl } from '../../lib/url'
import { DetailResizeHandle } from '../DetailResizeHandle'
import { IconTip } from '../IconTip'
import { DurationClock } from './DurationClock'
import { InstallLogDialog } from './InstallLogDialog'
import {
  DebugLogIcon,
  ModReadmeIcon,
  ModUrlIcon,
  ResultsLogIcon,
  StderrLogIcon,
  StdoutLogIcon,
} from './InstallLogIcons'

const STATUS_LABEL: Record<InstallStep['status'], string> = {
  queued: 'Queued',
  copying: 'Copying',
  installing: 'Installing',
  succeeded: 'Done',
  succeededWithWarnings: 'Installed (w)',
  failed: 'Failed',
  skipped: 'Skipped',
  alreadyInstalled: 'Installed',
  needsInput: 'Input needed',
}

type LogKind = 'mod' | 'component' | 'debug' | 'results'

const PROCESSED: ReadonlySet<InstallStep['status']> = new Set([
  'succeeded',
  'succeededWithWarnings',
  'failed',
  'skipped',
  'alreadyInstalled',
  'needsInput',
])

function safeResultsFilename(modId: string): string {
  const safe = modId.replace(/[^\w.-]+/g, '_').slice(0, 40) || 'step'
  return `${safe}-results.log`
}

function lastNonEmptyLine(text: string): string | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0)
  return lines.length > 0 ? lines[lines.length - 1]! : null
}

async function loadStepResultsText(
  stepDir: string,
  step: { modId: string; componentId: string },
): Promise<string> {
  let text = await readStepStreamLog(stepDir, 'results', step)
  if (!text.trim()) {
    const fromPipes = [
      await readStepStreamLog(stepDir, 'mod', step),
      await readStepStreamLog(stepDir, 'component', step),
    ]
      .join('\n')
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0 && consoleLineTone(l) != null)
    text = fromPipes.join('\n')
  }
  return text
}

interface Props {
  step: InstallStep | null
  selectedComponentId: string | null
  runState?: InstallRunState | null
  model: InstallSequenceModel
  mods: WorkingMod[]
  collapsed: boolean
  width: number
  onWidthChange: (width: number) => void
  onToggleCollapsed: () => void
}

function DetailBlock({
  kind,
  title,
  children,
}: {
  kind: 'component' | 'mod' | 'logs'
  title: string
  children: ReactNode
}) {
  return (
    <section className={`detail-block detail-block-${kind}`}>
      <h4 className="detail-block-title">{title}</h4>
      <div className="detail-block-body">{children}</div>
    </section>
  )
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard may be unavailable */
    }
  }

  return (
    <button
      type="button"
      className="detail-copy-name has-icon-tip"
      onClick={() => void onCopy()}
      aria-label={copied ? 'Copied' : label}
    >
      {copied ? (
        <svg className="detail-copy-name-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path fill="currentColor" d="M6.5 11.2 3.3 8l1.1-1.1 2.1 2.1 4.6-4.6L12.2 5.5z" />
        </svg>
      ) : (
        <svg className="detail-copy-name-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path
            fill="currentColor"
            d="M5.5 2A1.5 1.5 0 0 0 4 3.5v7A1.5 1.5 0 0 0 5.5 12h5A1.5 1.5 0 0 0 12 10.5v-7A1.5 1.5 0 0 0 10.5 2zm0 1h5a.5.5 0 0 1 .5.5v7a.5.5 0 0 1-.5.5h-5a.5.5 0 0 1-.5-.5v-7a.5.5 0 0 1 .5-.5zM2.5 5v7.5A1.5 1.5 0 0 0 4 14h6.5v-1H4a.5.5 0 0 1-.5-.5V5z"
          />
        </svg>
      )}
      <span className="icon-tip" role="tooltip">
        {copied ? 'Copied' : label}
      </span>
    </button>
  )
}

function LogIconButton({
  label,
  enabled,
  onClick,
  children,
}: {
  label: string
  enabled: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className="install-action-icon-btn has-icon-tip"
      disabled={!enabled}
      onClick={onClick}
      aria-label={label}
    >
      {children}
      <IconTip>{label}</IconTip>
    </button>
  )
}

function LinkIcon({
  label,
  href,
  children,
}: {
  label: string
  href: string | null
  children: ReactNode
}) {
  const enabled = !!href && isHttpUrl(href)
  if (!enabled) {
    return (
      <button
        type="button"
        className="install-action-icon-btn has-icon-tip"
        disabled
        aria-label={label}
      >
        {children}
        <IconTip>{label}</IconTip>
      </button>
    )
  }
  return (
    <a
      className="install-action-icon-btn has-icon-tip"
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={label}
    >
      {children}
      <IconTip>{label}</IconTip>
    </a>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="outlined-field">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

const LOG_LABELS: Record<Exclude<LogKind, 'results'>, string> = {
  mod: 'Mod install log',
  component: 'Component install log',
  debug: 'Debug log',
}

export function InstallDetailPane({
  step,
  selectedComponentId,
  runState = null,
  model,
  mods,
  collapsed,
  width,
  onWidthChange,
  onToggleCollapsed,
}: Props) {
  const [logDialog, setLogDialog] = useState<{
    kind: LogKind
    path?: string
    title: string
    saveFilename?: string | null
  } | null>(null)
  const [logContents, setLogContents] = useState<string | null>(null)
  const [logLoading, setLogLoading] = useState(false)
  const [logError, setLogError] = useState<string | null>(null)
  const [logAvailable, setLogAvailable] = useState<{
    mod?: boolean
    component?: boolean
    results?: boolean
    debug?: boolean
  }>({})
  const [lastResultLine, setLastResultLine] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const componentId = selectedComponentId ?? step?.componentId ?? null
  const component = componentId ? model.componentsById.get(componentId) : undefined
  const alternatives = component && alternativesLabel(model, component)
  const mod = step
    ? mods.find((m) => m.codename.toLowerCase() === step.modId.toLowerCase())
    : undefined
  const eff = mod ? effectiveModFields(mod) : null
  const durationLive = step != null && isStepDurationLive(step, runState)
  const durationMs = step ? stepDurationMs(step, nowMs, runState) : null
  const stepProcessed = step != null && PROCESSED.has(step.status)
  const stepDir =
    stepDirFromLogPath(step?.stdoutLogPath) ??
    stepDirFromLogPath(step?.stderrLogPath)
  const canOpenResults =
    stepProcessed && (!!logAvailable.results || !!logAvailable.mod || !!logAvailable.component)
  const urlHref = eff?.url?.trim() || null
  const readmeHref = (() => {
    const raw =
      component?.attrs.readme?.trim() ||
      eff?.readme?.trim() ||
      null
    if (!raw) return null
    return withHtmlPreviewIfNeeded(raw)
  })()
  const hasLinkIcons = !!(urlHref || readmeHref)

  useEffect(() => {
    if (!step) {
      setLogAvailable({})
      return
    }
    const debugPath = step.debugLogPath
    const dir =
      stepDirFromLogPath(step.stdoutLogPath) ??
      stepDirFromLogPath(step.stderrLogPath)
    let cancelled = false
    async function refreshLogAvailability() {
      const next: {
        mod?: boolean
        component?: boolean
        results?: boolean
        debug?: boolean
      } = {}
      const tasks: Promise<void>[] = []
      if (dir) {
        tasks.push(
          anyStepStreamNonempty(dir, 'mod', step).then((ok) => {
            next.mod = ok
          }),
        )
        tasks.push(
          anyStepStreamNonempty(dir, 'component', step).then((ok) => {
            next.component = ok
          }),
        )
        tasks.push(
          anyStepStreamNonempty(dir, 'results', step).then((ok) => {
            next.results = ok
          }),
        )
      }
      if (debugPath) {
        tasks.push(
          fileIsNonempty(debugPath).then((ok) => {
            next.debug = ok
          }),
        )
      }
      await Promise.all(tasks)
      if (!cancelled) setLogAvailable(next)
    }
    void refreshLogAvailability()
    return () => {
      cancelled = true
    }
  }, [
    step?.stepId,
    step?.stdoutLogPath,
    step?.stderrLogPath,
    step?.debugLogPath,
    step?.status,
    step?.finishedAt,
  ])

  useEffect(() => {
    if (!step || !stepProcessed || !stepDir) {
      setLastResultLine(null)
      return
    }
    let cancelled = false
    async function loadLastResult() {
      const text = await loadStepResultsText(stepDir!, step!)
      if (cancelled) return
      setLastResultLine(lastNonEmptyLine(text))
    }
    void loadLastResult()
    return () => {
      cancelled = true
    }
  }, [
    step?.stepId,
    step?.status,
    step?.finishedAt,
    stepProcessed,
    stepDir,
  ])

  useEffect(() => {
    if (!durationLive) return
    setNowMs(Date.now())
    const id = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [durationLive, step?.stepId, step?.startedAt])

  async function openAttemptLog(kind: 'mod' | 'component') {
    if (!stepDir) return
    const label = component?.attrs.label ?? step?.modId ?? 'step'
    setLogDialog({ kind, title: `${LOG_LABELS[kind]} — ${label}` })
    setLogContents(null)
    setLogError(null)
    setLogLoading(true)
    const text = await readStepStreamLog(stepDir, kind, step)
    setLogLoading(false)
    if (!text.trim()) setLogError('Could not read log file.')
    else setLogContents(text)
  }

  async function openDebugLog(path: string) {
    const label = component?.attrs.label ?? step?.modId ?? 'step'
    setLogDialog({ kind: 'debug', path, title: `${LOG_LABELS.debug} — ${label}` })
    setLogContents(null)
    setLogError(null)
    setLogLoading(true)
    const text = await readTextFile(path)
    setLogLoading(false)
    if (text == null) setLogError('Could not read log file.')
    else setLogContents(text)
  }

  async function openResults() {
    if (!step || !stepDir) return
    const label = component?.attrs.label ?? step.modId
    const saveFilename = safeResultsFilename(step.modId)
    setLogDialog({
      kind: 'results',
      title: `Key results — ${label}`,
      saveFilename,
    })
    setLogContents(null)
    setLogError(null)
    setLogLoading(true)
    const text = await loadStepResultsText(stepDir, step)
    setLogLoading(false)
    if (!text.trim()) {
      setLogContents('(No matching result lines found.)')
    } else {
      setLogContents(text)
    }
  }

  function closeLog() {
    setLogDialog(null)
    setLogContents(null)
    setLogError(null)
    setLogLoading(false)
  }

  const showLogsBlock =
    step != null &&
    (hasLinkIcons ||
      stepProcessed ||
      !!step.stdoutLogPath ||
      !!step.stderrLogPath ||
      !!step.debugLogPath)

  return (
    <>
      {!collapsed && (
        <DetailResizeHandle width={width} onWidthChange={onWidthChange} />
      )}
      <aside
        className={`detail-pane install-detail-pane${collapsed ? ' collapsed' : ''}`}
        aria-label="Install step details"
      >
        {collapsed ? (
          <button
            type="button"
            className="detail-pane-expand has-icon-tip"
            onClick={onToggleCollapsed}
            aria-expanded={false}
            aria-label="Show details"
          >
            <span className="detail-pane-expand-label">Details</span>
            <IconTip>Show details (;)</IconTip>
          </button>
        ) : (
          <>
            <button
              type="button"
              className="detail-pane-chrome detail-pane-chrome-interactive has-icon-tip"
              onClick={onToggleCollapsed}
              aria-expanded={true}
              aria-label="Hide details"
            >
              <span className="detail-pane-chrome-label">Details</span>
              <IconTip>Hide details (;)</IconTip>
            </button>
            <div className="detail-pane-scroll">
              {!step ? (
                <div className="empty-panel">
                  <p className="empty-panel-title">No step selected</p>
                  <p className="empty-panel-body">Select a row to inspect component and mod details.</p>
                </div>
              ) : (
                <div className="component-detail install-step-detail">
                  <div className="detail-blocks">
                    {showLogsBlock ? (
                      <DetailBlock kind="logs" title="Readme & logs">
                        <div className="install-detail-log-icons">
                          <LinkIcon label="Mod Page" href={urlHref}>
                            <ModUrlIcon />
                          </LinkIcon>
                          <LinkIcon label="Readme" href={readmeHref}>
                            <ModReadmeIcon />
                          </LinkIcon>
                          {stepProcessed ? (
                            <LogIconButton
                              label="Key results"
                              enabled={canOpenResults}
                              onClick={() => void openResults()}
                            >
                              <ResultsLogIcon />
                            </LogIconButton>
                          ) : null}
                          {step.stdoutLogPath || stepDir ? (
                            <LogIconButton
                              label={LOG_LABELS.mod}
                              enabled={!!logAvailable.mod}
                              onClick={() => void openAttemptLog('mod')}
                            >
                              <StdoutLogIcon />
                            </LogIconButton>
                          ) : null}
                          {step.stderrLogPath || stepDir ? (
                            <LogIconButton
                              label={LOG_LABELS.component}
                              enabled={!!logAvailable.component}
                              onClick={() => void openAttemptLog('component')}
                            >
                              <StderrLogIcon />
                            </LogIconButton>
                          ) : null}
                          {step.debugLogPath ? (
                            <LogIconButton
                              label={LOG_LABELS.debug}
                              enabled={!!logAvailable.debug}
                              onClick={() => void openDebugLog(step.debugLogPath!)}
                            >
                              <DebugLogIcon />
                            </LogIconButton>
                          ) : null}
                        </div>
                      </DetailBlock>
                    ) : null}

                    <DetailBlock kind="component" title="Component">
                      <dl className="outlined-fields">
                        {componentId ? (
                          <Field label="Id">
                            <span className="detail-name-value">
                              <span>{componentId}</span>
                              <CopyButton value={componentId} label="Copy id" />
                            </span>
                          </Field>
                        ) : null}
                        {component?.attrs.name ? (
                          <Field label="WeiDU Label">
                            <span className="detail-name-value">
                              <span>{component.attrs.name}</span>
                              <CopyButton value={component.attrs.name} label="Copy WeiDU label" />
                            </span>
                          </Field>
                        ) : null}
                        {alternatives ? (
                          <Field label="Alternatives">
                            <span className="detail-name-value">
                              <span>{alternatives}</span>
                              <CopyButton value={alternatives} label="Copy alternatives label" />
                            </span>
                          </Field>
                        ) : null}
                        <Field label="Status">{STATUS_LABEL[step.status]}</Field>
                        <Field label="Last result">
                          <span className="install-detail-last-result">
                            {lastResultLine ?? '—'}
                          </span>
                        </Field>
                        <Field label="Duration">
                          <DurationClock ms={durationMs} />
                        </Field>
                        {step.warnings.length > 0 ? (
                          <Field label="Warnings">
                            <ul className="install-detail-list">
                              {step.warnings.map((w, i) => (
                                <li key={i}>{w}</li>
                              ))}
                            </ul>
                          </Field>
                        ) : null}
                        {step.errors.length > 0 ? (
                          <Field label="Errors">
                            <ul className="install-detail-list install-detail-errors">
                              {step.errors.map((e, i) => (
                                <li key={i}>{e}</li>
                              ))}
                            </ul>
                          </Field>
                        ) : null}
                      </dl>
                    </DetailBlock>

                    {eff ? (
                      <DetailBlock kind="mod" title="Mod">
                        <dl className="outlined-fields mod-detail-dl">
                          <Field label="Name">{eff.name || eff.codename}</Field>
                          <Field label="Stability">{eff.stability || '—'}</Field>
                          <Field label="Version">{eff.version || '—'}</Field>
                        </dl>
                      </DetailBlock>
                    ) : (
                      <DetailBlock kind="mod" title="Mod">
                        <dl className="outlined-fields">
                          <Field label="Name">{step.modId}</Field>
                        </dl>
                      </DetailBlock>
                    )}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </aside>

      <InstallLogDialog
        open={logDialog != null}
        title={logDialog?.title ?? 'Log'}
        contents={logContents}
        loading={logLoading}
        error={logError}
        saveFilename={logDialog?.saveFilename ?? null}
        onClose={closeLog}
      />
    </>
  )
}

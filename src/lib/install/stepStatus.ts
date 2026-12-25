import type { ComponentRunStatus } from './types'

export type WeiduStepOutcomeStatus = Extract<
  ComponentRunStatus,
  'succeeded' | 'succeededWithWarnings' | 'failed' | 'skipped'
>

export interface ResolveWeiduStepStatusInput {
  timedOut: boolean
  exitCode: number | null
  logVerified: boolean
  skippedFromOutput: boolean
  successfullyInstalledFromOutput: boolean
  modId?: string
  weiduNumber?: number
  diagnostics?: readonly string[] | null
}

// XML download ID and resolved WeiDU number. Skitia's two messages apply mod-wide.
const expectedWarnings: Record<string, readonly RegExp[]> = {
  skitianpcs: [
    /^WARNING EET_NPC_TRANSITION: "X3Isa(?:25)?\.bcs" doesn't exist in game$/i,
  ],
  'swordcoaststratagems:2040': [/^WARNING: no effects altered on SPIN150\.spl$/i],
  'ee_cosmetic_item_enhancement:0': [/^WARNING: no effects added to sw2h18\.itm for$/i],
  'subtled_stat_overhauls:100': [/^WARNING: no effects altered on igolem01\.cre for$/i],
}

function onlyExpectedWarnings({ modId, weiduNumber, diagnostics }: ResolveWeiduStepStatusInput) {
  if (!modId || !diagnostics?.length) return false
  const id = modId.toLowerCase()
  const patterns = expectedWarnings[`${id}:${weiduNumber}`] ?? expectedWarnings[id]
  return Array.isArray(patterns) &&
    diagnostics.every(line => patterns.some(pattern => pattern.test(line.trim())))
}

/**
 * Map WeiDU process outcome + console signals to a step status.
 * Sibling SUBCOMPONENT `SKIPPING:` must not override a real install.
 */
export function resolveWeiduStepStatus(
  input: ResolveWeiduStepStatusInput,
): WeiduStepOutcomeStatus {
  const {
    timedOut,
    exitCode,
    logVerified,
    skippedFromOutput,
    successfullyInstalledFromOutput,
  } = input

  if (timedOut) return 'failed'
  if (exitCode === 0 && logVerified) return 'succeeded'
  if (exitCode === 3 && logVerified && onlyExpectedWarnings(input)) return 'succeeded'

  const installedOk = logVerified || successfullyInstalledFromOutput
  if (skippedFromOutput && !installedOk) return 'skipped'

  if (exitCode === 0 || exitCode === 3) return 'succeededWithWarnings'
  return 'failed'
}

import { isStepDone } from './cursor'
import type { InstallFilterRow } from './installTable'

type EstimateRow = Pick<InstallFilterRow, 'status' | 'modId' | 'durationMs' | 'effectiveCost'>

function median(values: number[]) {
  values.sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid]! : (values[mid - 1]! + values[mid]!) / 2
}

/** Use plan-order effective costs, excluding actual and planned skips. */
export function installProgressPercent(rows: readonly Pick<EstimateRow, 'status' | 'effectiveCost'>[]) {
  const costs: number[] = []
  let total = 0
  let installed = 0
  let missing = 0
  let installedMissing = 0
  for (const { status, effectiveCost } of rows) {
    if (status === 'skipped') continue
    if (effectiveCost == null) {
      missing++
      if (isStepDone(status)) installedMissing++
    } else {
      costs.push(effectiveCost)
      total += effectiveCost
      if (isStepDone(status)) installed += effectiveCost
    }
  }
  if (missing) {
    const fallback = costs.length ? median(costs) : 1
    total += missing * fallback
    installed += installedMissing * fallback
  }
  if (!total) return rows.length ? 100 : 0
  // Reserve 100% for plans with no work left.
  return installed === total ? 100 : Math.min(99, Math.round(100 * installed / total))
}

/** Use the complete, unsorted plan. Only successful timed steps teach us the speed. */
export function estimateInstall(rows: readonly EstimateRow[], cursor: number, recentWeight = 0.3) {
  const durations: number[] = []
  const unpriced: number[] = []
  const byMod = new Map<string, number[]>()
  const samples: { ms: number; cost: number }[] = []
  let measuredMs = 0
  let points = 0
  for (const row of rows) {
    if (row.status !== 'succeeded' && row.status !== 'succeededWithWarnings') continue
    const ms = row.durationMs
    if (!ms || ms < 0 || !Number.isFinite(ms)) continue
    durations.push(ms)
    const key = row.modId.toLowerCase()
    const group = byMod.get(key) ?? []
    group.push(ms)
    byMod.set(key, group)
    if (row.effectiveCost == null) {
      unpriced.push(ms)
    } else {
      samples.push({ ms, cost: row.effectiveCost })
      measuredMs += ms
      points += row.effectiveCost
    }
  }
  const measured = samples.length
  if (measured < 5 || measuredMs < 30_000) return null

  const recent = samples.slice(-20)
  const recentRate = recent.reduce((n, s) => n + s.ms, 0) / recent.reduce((n, s) => n + s.cost, 0)
  const msPerPoint = (1 - recentWeight) * measuredMs / points + recentWeight * recentRate
  const fallback = median(unpriced.length ? unpriced : durations)
  const modMedians = new Map<string, number>()
  let activeMs = 0
  let futureMs = 0
  let remaining = 0
  let known = 0
  for (let i = cursor; i < rows.length; i++) {
    const row = rows[i]!
    if (isStepDone(row.status)) continue
    remaining++
    let ms: number
    if (row.effectiveCost != null) {
      known++
      ms = msPerPoint * row.effectiveCost
    } else {
      const key = row.modId.toLowerCase()
      const group = byMod.get(key)
      if (group && group.length >= 3 && !modMedians.has(key)) modMedians.set(key, median(group))
      ms = modMedians.get(key) ?? fallback
    }
    if (row.status === 'copying' || row.status === 'installing') activeMs += ms
    else futureMs += ms
  }
  return {
    activeMs, futureMs, remaining, known, measured, msPerPoint,
    preliminary: measured < 20 || measuredMs < 180_000,
  }
}

/** A slow current step cannot consume time budgeted for later steps. */
export function remainingInstallMs(estimate: NonNullable<ReturnType<typeof estimateInstall>>, elapsedMs: number) {
  return estimate.futureMs + Math.max(0, estimate.activeMs - elapsedMs)
}

export function formatEstimate(ms: number) {
  if (ms < 60_000) return '<1m'
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return minutes + 'm'
  const rest = minutes % 60
  return Math.floor(minutes / 60) + 'h' + (rest ? ' ' + rest + 'm' : '')
}

import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parseInstallSequence } from '../src/lib/xml/parseInstallSequence'
import { planEffectiveCosts } from '../src/lib/install/componentCost'
import { estimateInstall } from '../src/lib/install/installEstimate'
import type { ComponentInstallTimingRecord } from '../src/lib/install/installTiming'

// Replay successful attempts in log order. The catalog was fitted to these logs,
// so this compares estimators on known data, not accuracy on unseen machines.
it('replays historical install estimates without reading future timings', () => {
  const { model } = parseInstallSequence(readFileSync('src/data/InstallSequence.xml', 'utf8'))
  const runs = new Map<string, ComponentInstallTimingRecord[]>()
  for (const line of readFileSync('metrics/component-install-times.jsonl', 'utf8').trim().split(/\r?\n/)) {
    const record: ComponentInstallTimingRecord = JSON.parse(line)
    const key = record.projectId + '/' + record.runId
    const run = runs.get(key) ?? []
    run.push(record)
    runs.set(key, run)
  }
  const errors = []
  for (const run of runs.values()) {
    const { effectiveCosts } = planEffectiveCosts(run, model.componentsById)
    for (const n of [5, 10, 20, 50, 100, 200, 400, 600, 800]) {
      if (n >= run.length) break
      const rows = run.map((step, i) => ({
        modId: step.modId,
        effectiveCost: effectiveCosts[i],
        status: i < n ? step.status : 'queued' as const,
        durationMs: i < n ? step.wallMs : null,
      }))
      const actual = run.slice(n).reduce((sum, step) => sum + step.wallMs, 0)
      const error = (weight?: number) => {
        const estimate = estimateInstall(rows, n, weight)
        if (!estimate) return null
        expect(estimate.remaining).toBe(run.length - n)
        expect(estimate.futureMs).toBeGreaterThan(0)
        return Math.round(100 * (estimate.futureMs / actual - 1))
      }
      errors.push({ steps: run.length, n, overall: error(0), blend: error(0.3), recent: error(1), default: error() })
    }
  }
  expect(errors.some(row => row.default != null)).toBe(true)
  if (process.env.SHOW_INSTALL_ESTIMATES) console.table(errors)
})

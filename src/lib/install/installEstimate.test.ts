import { describe, expect, it } from 'vitest'
import { estimateInstall, formatEstimate, installProgressPercent, remainingInstallMs } from './installEstimate'

const done = { status: 'succeeded', modId: 'A', effectiveCost: 6, durationMs: 6000 } as const
const queued = { ...done, status: 'queued', durationMs: null } as const
const unknown = { ...queued, effectiveCost: null }
const samples = (count: number) => Array.from({ length: count }, () => done)

describe('install progress', () => {
  it('weights installed components by cost and excludes skips', () => {
    expect(installProgressPercent([
      done, { ...done, status: 'succeededWithWarnings' }, { ...done, status: 'alreadyInstalled' },
      { ...queued, status: 'skipped' }, { ...queued, status: 'failed', effectiveCost: 2 },
    ])).toBe(90)
  })

  it('uses the plan median for missing costs and equal weights without costs', () => {
    expect(installProgressPercent([done, { ...queued, effectiveCost: 2 }, unknown])).toBe(50)
    expect(installProgressPercent([{ ...unknown, status: 'succeeded' }, unknown])).toBe(50)
  })

  it('reserves 100% for finished work', () => {
    expect(installProgressPercent([{ ...done, effectiveCost: 5000 }, queued])).toBe(99)
    expect(installProgressPercent([done, { ...queued, status: 'skipped' }])).toBe(100)
    expect(installProgressPercent([{ ...queued, status: 'skipped' }])).toBe(100)
    expect(installProgressPercent([])).toBe(0)
  })
})

describe('install forecast', () => {
  it('requires both five priced successes and 30 seconds of active work', () => {
    expect(estimateInstall([...samples(3), { ...done, durationMs: 60000 },
      { ...done, effectiveCost: null }, { ...done, durationMs: 0 },
      { ...done, status: 'alreadyInstalled' }, { ...done, status: 'failed' }], 7)).toBeNull()
    expect(estimateInstall([...samples(4), { ...done, durationMs: 5999 }], 5)).toBeNull()
    expect(estimateInstall([...samples(4), { ...done, status: 'succeededWithWarnings' }], 5))
      .toMatchObject({ measured: 5, preliminary: true })
  })

  it('blends total and last 20 rates by cost, counting only work ahead of the cursor', () => {
    const result = estimateInstall([
      { ...done, durationMs: 360000, effectiveCost: 120 }, ...samples(20),
      queued, { ...queued, status: 'failed' }, { ...queued, status: 'skipped' },
      { ...queued, status: 'alreadyInstalled' }, queued,
    ], 22)
    expect(result).toMatchObject({ preliminary: false, msPerPoint: 1700, remaining: 2, futureMs: 20400 })
  })

  it('uses the mod median, then unpriced median, then overall median without changing calibration', () => {
    const other = { ...unknown, modId: 'B' }
    const rows = [...samples(5), { ...done, effectiveCost: null, durationMs: 20000 }]
    expect(estimateInstall([...rows, unknown, other], 6))
      .toMatchObject({ known: 0, remaining: 2, futureMs: 26000, msPerPoint: 1000 })
    expect(estimateInstall([...samples(5), other], 5)?.futureMs).toBe(6000)
  })

  it('keeps later work intact when the active step overruns', () => {
    const result = estimateInstall([...samples(5), { ...queued, status: 'installing' }, queued], 5)!
    expect(remainingInstallMs(result, 1500)).toBe(10500)
    expect(remainingInstallMs(result, 90000)).toBe(6000)
  })

  it('rounds to minutes and handles rollover', () => {
    expect(formatEstimate(2000)).toBe('<1m')
    expect(formatEstimate(59.6 * 60000)).toBe('1h')
    expect(formatEstimate(62 * 60000)).toBe('1h 2m')
  })
})

import { describe, expect, it } from 'vitest'
import { resolveWeiduStepStatus } from './stepStatus'

describe('resolveWeiduStepStatus', () => {
  const scs = {
    timedOut: false, exitCode: 3, logVerified: true,
    skippedFromOutput: false, successfullyInstalledFromOutput: false,
    modId: 'SwordCoastStratagems', weiduNumber: 2040,
    diagnostics: ['WARNING: no effects altered on SPIN150.spl'],
  }

  it.each([
    ['SkitiaNPCs', 0, [
      `WARNING EET_NPC_TRANSITION: "X3Isa.bcs" doesn't exist in game`,
      `WARNING EET_NPC_TRANSITION: "X3Isa25.bcs" doesn't exist in game`,
    ]],
    [scs.modId, 2040, scs.diagnostics],
    ['EE_Cosmetic_Item_Enhancement', 0, ['WARNING: no effects added to sw2h18.itm for ']],
    ['SubtleD_Stat_Overhauls', 100, ['WARNING: no effects altered on igolem01.cre for ']],
  ] as const)('accepts verified expected warnings for %s', (modId, weiduNumber, diagnostics) => {
    expect(resolveWeiduStepStatus({ ...scs, modId, weiduNumber, diagnostics })).toBe('succeeded')
  })

  it.each([
    { modId: 'Other' }, { weiduNumber: 2041 }, { logVerified: false },
    { diagnostics: [] }, { diagnostics: null },
    { diagnostics: [...scs.diagnostics, 'WARNING: unexpected'] },
    { diagnostics: ['WARNING: no effects altered on SPIN150.spl extra'] },
  ])('retains warnings for %j', override => {
    expect(resolveWeiduStepStatus({ ...scs, ...override })).toBe('succeededWithWarnings')
  })

  it('never promotes a failure with expected diagnostics', () => {
    expect(resolveWeiduStepStatus({ ...scs, exitCode: 2 })).toBe('failed')
    expect(resolveWeiduStepStatus({ ...scs, timedOut: true })).toBe('failed')
  })

  it('marks timed out as failed', () => {
    expect(
      resolveWeiduStepStatus({
        timedOut: true,
        exitCode: 0,
        logVerified: true,
        skippedFromOutput: false,
        successfullyInstalledFromOutput: true,
      }),
    ).toBe('failed')
  })

  it('prefers log-verified success over sibling SKIPPING', () => {
    expect(
      resolveWeiduStepStatus({
        timedOut: false,
        exitCode: 0,
        logVerified: true,
        skippedFromOutput: true,
        successfullyInstalledFromOutput: true,
      }),
    ).toBe('succeeded')
  })

  it('treats SUCCESSFULLY INSTALLED + sibling SKIPPING as soft success when log unverified', () => {
    expect(
      resolveWeiduStepStatus({
        timedOut: false,
        exitCode: 0,
        logVerified: false,
        skippedFromOutput: true,
        successfullyInstalledFromOutput: true,
      }),
    ).toBe('succeededWithWarnings')
  })

  it('marks true predicate skip when no success evidence', () => {
    expect(
      resolveWeiduStepStatus({
        timedOut: false,
        exitCode: 0,
        logVerified: false,
        skippedFromOutput: true,
        successfullyInstalledFromOutput: false,
      }),
    ).toBe('skipped')
  })

  it('uses exit 3 as succeededWithWarnings', () => {
    expect(
      resolveWeiduStepStatus({
        timedOut: false,
        exitCode: 3,
        logVerified: false,
        skippedFromOutput: false,
        successfullyInstalledFromOutput: false,
      }),
    ).toBe('succeededWithWarnings')
  })

  it('marks other non-zero exits as failed', () => {
    expect(
      resolveWeiduStepStatus({
        timedOut: false,
        exitCode: 2,
        logVerified: false,
        skippedFromOutput: false,
        successfullyInstalledFromOutput: false,
      }),
    ).toBe('failed')
  })
})

import { describe, expect, it } from 'vitest'
import {
  acquireButtonKind,
  acquireButtonLabel,
  acquireSize,
  estimateAcquireTotal,
  modsNeedingAcquire,
} from './acquireTargets'
import type { WorkingMod } from './loadMods'

function mod(
  partial: Partial<WorkingMod> & { codename: string },
): WorkingMod {
  return {
    name: partial.codename,
    abbreviation: '',
    category: '',
    url: '',
    readme: '',
    game: '',
    track: '',
    download: '',
    release: '',
    version: 'v1',
    sizeBytes: 100,
    author: '',
    type: '',
    stability: '',
    origin: 'base',
    diskStatus: 'not_present',
    overlays: {},
    ...partial,
  }
}

describe('modsNeedingAcquire', () => {
  it('keeps only not_present and update_available', () => {
    const mods = [
      mod({ codename: 'a', diskStatus: 'not_present' }),
      mod({ codename: 'b', diskStatus: 'present' }),
      mod({ codename: 'c', diskStatus: 'update_available' }),
    ]
    expect(modsNeedingAcquire(mods, ['a', 'b', 'c']).map((m) => m.codename)).toEqual([
      'a',
      'c',
    ])
  })
})

describe('acquireButtonKind', () => {
  it('picks smart labels', () => {
    expect(acquireButtonKind(['not_present'])).toBe('download')
    expect(acquireButtonKind(['update_available'])).toBe('update')
    expect(
      acquireButtonKind(['not_present', 'update_available']),
    ).toBe('download_and_update')
    expect(acquireButtonKind(['present'])).toBe('none')
    expect(acquireButtonLabel('download_and_update')).toBe('Download & Update')
  })
})

describe('estimateAcquireTotal', () => {
  it('keeps GitLab size unknown when only a catalog estimate exists', () => {
    const target = mod({
      codename: 'large-gitlab-mod',
      url: 'https://gitlab.com/group/mod',
      sizeBytes: 2_284_744,
      overlays: { sizeBytes: 3_000_000 },
    })
    expect(estimateAcquireTotal({ targets: [target], pending: new Map() })).toEqual({
      totalBytes: null,
      knownCount: 0,
      estimateCount: 0,
      unknownCount: 1,
    })
    const stale = { strategy: 'gitlab_source', sizeBytes: 3_000_000, sizeIsEstimate: true }
    expect(acquireSize(target, stale).sizeBytes).toBeNull()
    const asset = { strategy: 'gitlab_asset', sizeBytes: 4_500_000_000, sizeIsEstimate: false }
    expect(acquireSize(target, asset).sizeBytes).toBe(4_500_000_000)
  })

  it('uses pending size then catalog estimate', () => {
    const targets = [
      mod({ codename: 'a', sizeBytes: 50 }),
      mod({ codename: 'b', sizeBytes: 200 }),
      mod({ codename: 'c', sizeBytes: null }),
    ]
    const pending = new Map([
      [
        'a',
        {
          version: 'v2',
          release: '',
          downloadUrl: null,
          extension: null,
          strategy: 'x',
          sizeBytes: 80,
          sizeIsEstimate: false,
        },
      ],
    ])
    const result = estimateAcquireTotal({ targets, pending })
    expect(result.totalBytes).toBe(280)
    expect(result.knownCount).toBe(1)
    expect(result.estimateCount).toBe(1)
    expect(result.unknownCount).toBe(1)
  })
})

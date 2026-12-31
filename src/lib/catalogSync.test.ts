import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import {
  applyCatalog, catalogChanges, checkCatalog, compatible, finishCatalogSync, loadCatalogCache,
  readCache, validateCatalog,
} from './catalogSync'
import { installSequenceXml, modsCsv, replaceModsCsv, replaceInstallSequenceXml } from './catalogSources'
import { parseModsCsv } from './mods/loadMods'
import {
  createInitialCatalogStore, readUserCatalogStore, reconcileUserCatalog, writeUserCatalogStore,
} from './mods/userCatalog'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }))
const xml = installSequenceXml
const csv = modsCsv
const sha = 'a'.repeat(40)
const remote = csv.replace('2024-02-02,v1.25', '2025-02-02,v1.26')
const git = vi.fn()

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', git)
  git.mockReset().mockImplementation(async (url: string) => {
    if (url.includes('/commits?')) return new Response(JSON.stringify([{ sha, commit: { committer: { date: '2026-12-01' } } }]))
    expect(url).toContain('/' + sha + '/src/data/')
    if (url.endsWith('catalog.json')) return new Response('{"schemaVersion":1,"minimumAppVersion":"0.12.4"}')
    return new Response(url.endsWith('.csv') ? remote : xml)
  })
  vi.mocked(invoke).mockReset().mockResolvedValue('checkpoint')
})
afterEach(() => {
  replaceInstallSequenceXml(xml)
  replaceModsCsv(csv)
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('validates the shipped pair and detects metadata changes without counting line endings', () => {
  expect(catalogChanges({ xml, csv: remote })).toEqual({
    Components: { added: 0, modified: 0, removed: 0 },
    Mods: { added: 0, modified: 1, removed: 0 },
  })
  expect(() => validateCatalog({ xml, csv: csv + '\ntruncated' })).toThrow()
  expect(() => validateCatalog({ xml: '<installSequence/>', csv })).toThrow()
})

it('keeps the offer offline and after failed backup, then activates both files on restart', async () => {
  const store = createInitialCatalogStore(parseModsCsv(csv))
  const row = store.mods.find(m => m.codename === 'AC-Miscellaneous-Tweaks')!
  row.diskStatus = 'present'
  writeUserCatalogStore(store)
  const { pending } = await checkCatalog()
  expect(pending?.sha).toBe(sha)
  expect(compatible(pending!, '0.9.9')).toBe(false)
  expect(compatible(pending!, '0.13.0')).toBe(true)
  git.mockRejectedValueOnce(Error('offline'))
  await expect(checkCatalog()).rejects.toThrow('offline')
  vi.mocked(invoke).mockRejectedValueOnce(Error('disk full'))
  await expect(applyCatalog(pending!)).rejects.toThrow('disk full')
  expect(readCache().pending?.sha).toBe(sha)
  expect(modsCsv).toBe(csv)
  await applyCatalog(pending!)
  await loadCatalogCache()
  finishCatalogSync()
  expect(readCache().pending).toBeUndefined()
  expect(modsCsv).toContain('2025-02-02,v1.26')
  expect(readUserCatalogStore()?.mods.find(m => m.codename === row.codename)).toMatchObject({
    diskStatus: 'update_available', overlays: { release: '2024-02-02', version: 'v1.25' },
  })
  expect((await checkCatalog()).pending).toBeUndefined()
})

it.each([
  ['2024-01-01', 'update_available'], ['2025-02-02', 'present'], ['2026-01-01', 'present'],
  ['', 'present'], ['2024-02-31', 'present'],
])('compares the local release %s even on a component-only sync', (release, expected) => {
  const base = parseModsCsv(remote)
  const store = createInitialCatalogStore(base)
  const local = store.mods.find(m => m.codename === 'AC-Miscellaneous-Tweaks')!
  local.overlays = { release, version: 'custom', sizeBytes: 123 }
  local.diskStatus = 'present'
  const result = reconcileUserCatalog(base, store, true)
  expect(result.mods.find(m => m.codename === local.codename)).toMatchObject({
    diskStatus: expected, overlays: local.overlays,
  })
  expect(result.mods.filter(m => m.diskStatus !== 'not_present')).toHaveLength(1)
})

it('ignores unrelated commits and avoids refetching unchanged files', async () => {
  replaceModsCsv(remote.replace(/\r?\n/g, '\r\n'))
  expect((await checkCatalog()).pending).toBeUndefined()
  expect((await checkCatalog()).pending).toBeUndefined()
  expect(git).toHaveBeenCalledTimes(5)
})

it('preserves local fields when GitHub has an older version and new metadata', () => {
  const base = parseModsCsv(remote)
  const store = createInitialCatalogStore(base)
  const local = store.mods.find(m => m.codename === 'AC-Miscellaneous-Tweaks')!
  local.diskStatus = 'present'
  const older = parseModsCsv(csv)
  older.get(local.codename)!.name = 'Renamed'
  const result = reconcileUserCatalog(older, store, true)
  expect(result.mods.find(m => m.codename === local.codename)).toMatchObject({
    name: 'Renamed', diskStatus: 'present', overlays: { version: 'v1.26', release: '2025-02-02' },
  })
})

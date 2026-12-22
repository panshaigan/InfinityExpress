import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { mountReact } from '../test/react'
import { modsCsv, replaceModsCsv } from '../lib/catalogSources'
import { removeModDir } from '../lib/desktop/modFs'
import { USER_CATALOG_STORAGE_KEY } from '../lib/mods/userCatalog'
import { DeveloperModeProvider, useDeveloperMode } from '../ui/developerModeContext'
import { useUserCatalog } from './useUserCatalog'

vi.mock('../lib/runtime', () => ({ editsSourceCatalog: true }))
vi.mock('../lib/desktop/fsDialogs', () => ({ isDesktopApp: () => true }))
vi.mock('../lib/ui/appDirPrefs', () => ({ readAppDirPaths: () => ({ modsDownloadDir: 'mods' }) }))
vi.mock('../lib/desktop/modFs', () => ({
  listSubdirNames: async () => [],
  removeModDir: vi.fn().mockResolvedValue(undefined),
}))

it('uses the dev CSV for live edits and leaves the saved profile alone', async () => {
  const ui = mountReact()
  const original = modsCsv
  let catalog!: ReturnType<typeof useUserCatalog>
  let toggle!: () => boolean
  function Catalog() {
    toggle = useDeveloperMode().toggleDeveloperMode
    catalog = useUserCatalog()
    return <div>{catalog.mods.map(mod => mod.name).join(',')}</div>
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const save = vi.fn().mockResolvedValue({ ok: true })
  vi.stubGlobal('fetch', save)
  localStorage.setItem(USER_CATALOG_STORAGE_KEY, 'untouched')
  try {
    replaceModsCsv(original.split(/\r?\n/)[0] + '\nfirst,Original\n')
    ui.render(<DeveloperModeProvider><Catalog /></DeveloperModeProvider>)
    const input = { ...catalog.mods[0], codename: 'second', name: 'Added' }
    await act(async () => {
      await catalog.addMod(input)
      await catalog.deleteMods(['first'])
    })
    expect(save).not.toHaveBeenCalled()
    expect(ui.container.textContent).toBe('Original')
    act(() => { toggle() })
    await act(async () => { await catalog.addMod(input) })
    expect(ui.container.textContent).toBe('Original,Added')
    expect(JSON.parse(save.mock.calls[0][1].body).next).toBe(modsCsv)
    await act(async () => { await catalog.editMod('second', { ...input, name: 'Edited' }) })
    expect(ui.container.textContent).toBe('Original,Edited')
    act(() => replaceModsCsv(modsCsv.replace('Original', 'External')))
    expect(ui.container.textContent).toBe('External,Edited')
    save.mockResolvedValueOnce({ ok: false, text: async () => 'Conflict' })
    await expect(catalog.deleteMods(['first'])).rejects.toThrow('Conflict')
    expect(ui.container.textContent).toBe('External,Edited')
    // ModsStation captures both callbacks before the CSV save removes the row.
    const cleanup = catalog.removeFromDisk
    await act(async () => { await catalog.deleteMods(['second']) })
    const request = save.mock.lastCall![1]
    expect(request.method).toBe('DELETE')
    expect(JSON.parse(request.body)).toEqual({
      expected: expect.stringContaining('second,Edited'),
      next: modsCsv,
    })
    await act(async () => { await cleanup(['second']) })
    expect(removeModDir).toHaveBeenCalledWith('mods', 'second')
    act(() => {
      catalog.setDiskStatus('second', 'present')
      catalog.applyAcquireSuccess('second', { version: '1', release: '', sizeBytes: null })
    })
    expect(ui.container.textContent).toBe('External')
    await act(async () => { await catalog.deleteMods(['first']) })
    expect(catalog.mods).toHaveLength(0)
    expect(localStorage.getItem(USER_CATALOG_STORAGE_KEY)).toBe('untouched')
  } finally {
    ui.unmount()
    replaceModsCsv(original)
    localStorage.clear()
    vi.unstubAllGlobals()
  }
})

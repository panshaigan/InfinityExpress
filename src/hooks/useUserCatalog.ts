import { useCallback, useEffect, useMemo, useState } from 'react'
import { listSubdirNames, removeModDir } from '../lib/desktop/modFs'
import { isDesktopApp } from '../lib/desktop/fsDialogs'
import { modsByCodename as initialBase, modsCsv, useModsBase } from '../lib/catalogSources'
import { editsSourceCatalog } from '../lib/runtime'
import { saveModsCsv } from '../lib/mods/sourceCatalog'
import {
  applyDiskPresence,
  clearDiskPresence,
} from '../lib/mods/diskPresence'
import type { DiskStatus, ModFieldOverlays, WorkingMod } from '../lib/mods/loadMods'
import { workingModsFromStore } from '../lib/mods/userCatalog'
import {
  addUserMod,
  loadOrCreateUserCatalog,
  patchWorkingMod,
  removeUserMod,
  removeUserMods,
  replaceOverlays,
  reconcileUserCatalog,
  updateUserMod,
  writeUserCatalogStore,
  type UserCatalogStore,
  type UserModInput,
} from '../lib/mods/userCatalog'
import { readAppDirPaths } from '../lib/ui/appDirPrefs'
import { PATHS_CHANGED_EVENT } from '../lib/ui/pathPrefsEvents'

function initialStore(): UserCatalogStore {
  return loadOrCreateUserCatalog(initialBase)
}

export function useUserCatalog() {
  const modsByCodename = useModsBase()
  const source = modsCsv
  const [store, setStore] = useState<UserCatalogStore>(initialStore)

  useEffect(() => {
    setStore(previous => {
      const next = reconcileUserCatalog(modsByCodename, previous)
      if (JSON.stringify(next) === JSON.stringify(previous)) return previous
      writeUserCatalogStore(next)
      return next
    })
  }, [modsByCodename])

  const persist = useCallback((next: UserCatalogStore) => {
    writeUserCatalogStore(next)
    setStore(next)
  }, [])

  const mods: WorkingMod[] = useMemo(
    () => workingModsFromStore(store, modsByCodename),
    [store, modsByCodename],
  )

  const modsByCode = useMemo(() => {
    const map = new Map<string, WorkingMod>()
    for (const mod of mods) map.set(mod.codename, mod)
    return map
  }, [mods])

  const refreshDiskStatus = useCallback(async () => {
    const downloadDir = readAppDirPaths().modsDownloadDir.trim()
    if (!downloadDir || !isDesktopApp()) {
      setStore((prev) => {
        const next = clearDiskPresence(prev)
        if (next !== prev) writeUserCatalogStore(next)
        return next
      })
      return
    }
    try {
      const folders = await listSubdirNames(downloadDir)
      setStore((prev) => {
        const next = applyDiskPresence(prev, folders)
        if (next !== prev) writeUserCatalogStore(next)
        return next
      })
    } catch {
      setStore((prev) => {
        const next = clearDiskPresence(prev)
        if (next !== prev) writeUserCatalogStore(next)
        return next
      })
    }
  }, [])

  useEffect(() => {
    void refreshDiskStatus()
    function onPathsChanged() {
      void refreshDiskStatus()
    }
    window.addEventListener(PATHS_CHANGED_EVENT, onPathsChanged)
    return () => window.removeEventListener(PATHS_CHANGED_EVENT, onPathsChanged)
  }, [refreshDiskStatus, modsByCodename])

  const addMod = useCallback(
    (input: UserModInput) => {
      const next = addUserMod(store, input)
      if (editsSourceCatalog) return saveModsCsv(source, [], input)
      persist(next)
      void refreshDiskStatus()
    },
    [persist, refreshDiskStatus, source, store],
  )

  const editMod = useCallback(
    (codename: string, input: UserModInput) => {
      const next = updateUserMod(store, codename, input)
      if (editsSourceCatalog) return saveModsCsv(source, [codename], input)
      persist(next)
      void refreshDiskStatus()
    },
    [persist, refreshDiskStatus, source, store],
  )

  const deleteMod = useCallback((codename: string) => {
    if (editsSourceCatalog) return saveModsCsv(source, [codename])
    setStore((prev) => {
      const next = removeUserMod(prev, codename)
      writeUserCatalogStore(next)
      return next
    })
  }, [source])

  const deleteMods = useCallback((codenames: string[]) => {
    if (codenames.length === 0) return
    if (editsSourceCatalog) return saveModsCsv(source, codenames)
    setStore((prev) => {
      const next = removeUserMods(prev, codenames)
      writeUserCatalogStore(next)
      return next
    })
  }, [source])

  const setDiskStatus = useCallback(
    (
      codename: string,
      diskStatus: DiskStatus,
      remote?: { version: string; release: string },
    ) => {
      setStore((prev) => {
        const mod = prev.mods.find((m) => m.codename === codename)
        const release = remote?.release.trim()
        const next = patchWorkingMod(prev, codename, {
          diskStatus,
          ...(mod && release && remote?.version === (mod.overlays.version ?? mod.version)
            ? { overlays: { release } }
            : {}),
        })
        writeUserCatalogStore(next)
        return next
      })
    },
    [],
  )

  const applyAcquireSuccess = useCallback(
    (
      codename: string,
      overlays: {
        version: string
        release: string
        sizeBytes: number | null
      },
      meta?: { author?: string | null },
    ) => {
      setStore((prev) => {
        const mod = prev.mods.find((m) => m.codename === codename)
        const merged: ModFieldOverlays = {
          ...(mod?.overlays ?? {}),
          version: overlays.version,
          release: overlays.release,
          sizeBytes: overlays.sizeBytes,
        }
        const authorHint = meta?.author?.trim() ?? ''
        const next = patchWorkingMod(prev, codename, {
          diskStatus: 'present',
          overlays: merged,
          ...(mod && !mod.author.trim() && authorHint
            ? { author: authorHint }
            : {}),
        })
        writeUserCatalogStore(next)
        return next
      })
    },
    [],
  )

  const removeFromDisk = useCallback(
    async (codenames: string[]): Promise<{ removed: string[]; errors: string[] }> => {
      const downloadDir = readAppDirPaths().modsDownloadDir.trim()
      const removed: string[] = []
      const errors: string[] = []
      if (!downloadDir) {
        return {
          removed,
          errors: ['Set a main data folder in Settings first.'],
        }
      }
      if (!isDesktopApp()) {
        return {
          removed,
          errors: ['Removing mods from disk requires the desktop app.'],
        }
      }

      for (const code of codenames) {
        const mod = store.mods.find((m) => m.codename === code)
        if (!mod) continue
        try {
          await removeModDir(downloadDir, code)
          removed.push(code)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          errors.push(`${code}: ${message}`)
        }
      }
      if (removed.length > 0) {
        setStore(previous => {
          const next = removed.reduce((current, code) =>
            replaceOverlays(current, code, {}, 'not_present'), previous)
          writeUserCatalogStore(next)
          return next
        })
      }
      await refreshDiskStatus()
      return { removed, errors }
    },
    [refreshDiskStatus, store],
  )

  return {
    mods,
    modsByCode,
    addMod,
    editMod,
    deleteMod,
    deleteMods,
    setDiskStatus,
    applyAcquireSuccess,
    refreshDiskStatus,
    removeFromDisk,
  }
}

import { useSyncExternalStore } from 'react'
import xml from '../data/InstallSequence.xml?raw'
import csv from '../data/mods.csv?raw'
import { parseModsCsv } from './mods/loadMods'

export let installSequenceXml = xml
export let modsCsv = csv
export let modsByCodename = parseModsCsv(csv)

const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useInstallSequenceXml() {
  return useSyncExternalStore(subscribe, () => installSequenceXml)
}

export function useModsBase() {
  return useSyncExternalStore(subscribe, () => modsByCodename)
}

export function replaceInstallSequenceXml(next: string) {
  installSequenceXml = next
  listeners.forEach(listener => listener())
}

export function replaceModsCsv(next: string) {
  if (next === modsCsv) return
  modsByCodename = parseModsCsv(next)
  modsCsv = next
  listeners.forEach(listener => listener())
}

// Keep raw data changes below the profile bootstrap and React refresh boundaries.
if (import.meta.hot) {
  import.meta.hot.accept('../data/InstallSequence.xml?raw', updated => {
    if (updated) replaceInstallSequenceXml(updated.default)
  })
  import.meta.hot.accept('../data/mods.csv?raw', updated => {
    if (updated) replaceModsCsv(updated.default)
  })
}

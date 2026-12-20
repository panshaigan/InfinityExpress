import { installSequenceXml, modsCsv, replaceModsCsv } from '../catalogSources'
import { MODS_CSV_HEADER, serializeModRow } from './exportModsCsv'
import { parseCsvLine, type ModInfo } from './loadMods'

/** Change only the requested records, retaining untouched spelling, quoting and order. */
export function patchModsCsv(source: string, remove: readonly string[], mod?: ModInfo) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(newline)
  if (lines[0].replace(/^\uFEFF/, '') !== MODS_CSV_HEADER) {
    throw new Error('Unexpected mods.csv columns. Check the header before saving.')
  }
  if (mod && remove.length > 1) throw new Error('Can only replace one mod at a time.')
  const pending = new Set(remove)
  const seen = new Set<string>()
  const row = mod && serializeModRow(mod)
  if (row && /[\r\n]/.test(row)) throw new Error('Mod fields must fit on one line.')
  const result = [lines[0]]
  for (const line of lines.slice(1)) {
    if (!line.trim()) {
      result.push(line)
      continue
    }
    const code = parseCsvLine(line)[0].trim()
    if (!code || seen.has(code)) throw new Error('Missing or duplicate Download ID in mods.csv.')
    seen.add(code)
    if (pending.delete(code)) {
      if (row) result.push(row)
    } else {
      if (code === mod?.codename) throw new Error('Download ID already exists.')
      result.push(line)
    }
  }
  if (pending.size) throw new Error('Mod no longer exists in mods.csv.')
  if (row && !remove.length) result.splice(result.length - Number(source.endsWith(newline)), 0, row)
  return result.join(newline)
}

export async function saveModsCsv(expected: string, remove: readonly string[], mod?: ModInfo) {
  const next = patchModsCsv(expected, remove, mod)
  const response = await fetch('/__catalog/mods', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expected, next, expectedXml: !mod && remove.length ? installSequenceXml : undefined }),
  })
  if (!response.ok) throw new Error(await response.text())
  if (modsCsv === expected) replaceModsCsv(next)
}

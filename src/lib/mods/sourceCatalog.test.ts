import { expect, it } from 'vitest'
import { modsCsv } from '../catalogSources'
import { MODS_CSV_HEADER } from './exportModsCsv'
import { parseModsCsv } from './loadMods'
import { patchModsCsv } from './sourceCatalog'

const source = '\uFEFF' + MODS_CSV_HEADER + '\r\n"first",Old\r\nsecond,"Keep, me"\r\n'
const mod = { ...parseModsCsv(source).get('first')!, codename: 'new', name: 'A "quoted", name' }

it('edits and renames a row in place without rewriting unrelated rows', () => {
  const next = patchModsCsv(source, ['first'], mod)
  expect(next.startsWith('\uFEFF' + MODS_CSV_HEADER + '\r\nnew,')).toBe(true)
  expect(next.endsWith('\r\nsecond,"Keep, me"\r\n')).toBe(true)
  expect(parseModsCsv(next).get('new')).toEqual(mod)
})

it('adds and bulk deletes without changing the existing line endings', () => {
  for (const original of [source, source.trimEnd(), source.replaceAll('\r\n', '\n'), modsCsv]) {
    const next = patchModsCsv(original, [], mod)
    expect(parseModsCsv(next).get('new')).toEqual(mod)
    expect(patchModsCsv(next, ['new'])).toBe(original)
  }
  expect(patchModsCsv(source, ['first', 'second'])).toBe('\uFEFF' + MODS_CSV_HEADER + '\r\n')
})

it('rejects ambiguous edits and unsupported row formats', () => {
  expect(() => patchModsCsv(source, ['missing'])).toThrow()
  expect(() => patchModsCsv(source, ['first'], { ...mod, codename: 'second' })).toThrow()
  expect(() => patchModsCsv(source, [], { ...mod, name: 'x\ny' })).toThrow()
  expect(() => patchModsCsv(source + 'second,Duplicate', ['second'])).toThrow()
  expect(() => patchModsCsv('Codename,Name\n', [], mod)).toThrow()
})

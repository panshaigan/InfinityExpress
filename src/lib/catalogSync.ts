import { APP_VERSION } from './appVersion'
import { installSequenceXml, modsCsv, replaceInstallSequenceXml, replaceModsCsv, modsByCodename } from './catalogSources'
import { isDesktopApp } from './desktop/fsDialogs'
import { parseCsvLine, parseModsCsv } from './mods/loadMods'
import { readUserCatalogStore, reconcileUserCatalog, writeUserCatalogStore } from './mods/userCatalog'
import { contentRevision } from './persistence/catalogSnapshots'
import { createProfileCheckpoint } from './persistence/profileCheckpoint'
import { parseInstallSequence } from './xml/parseInstallSequence'

const key = 'infinity-express.catalog-sync-v1'
const repo = 'panshaigan/InfinityExpress'
export const syncEnabled = import.meta.env.PROD && import.meta.env.MODE !== 'demo' && isDesktopApp()

interface Sources { xml: string; csv: string }
interface Revision extends Sources {
  sha: string
  date: string
  schemaVersion: number
  minimumAppVersion: string
}
export interface CatalogCache {
  active?: Revision
  pending?: Revision
  checkedSha?: string
  bundle?: string
  syncedAt?: string
  reconcile?: boolean
}

function normalize(text: string) {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

function current(): Sources {
  return { xml: normalize(installSequenceXml), csv: normalize(modsCsv) }
}

export function readCache(): CatalogCache {
  return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}
}

export function compatible(revision: Revision, version = APP_VERSION) {
  if (revision.schemaVersion !== 1 || !/^\d+\.\d+\.\d+$/.test(revision.minimumAppVersion)) return false
  const parts = version.split('.').map(Number)
  const diff = revision.minimumAppVersion.split('.').map((part, i) => parts[i] - Number(part))
  return (diff.find(n => n !== 0) ?? 0) >= 0
}

export function validateCatalog({ xml, csv }: Sources) {
  const { model, warnings } = parseInstallSequence(xml)
  if (warnings.length || !model.componentsById.size) throw new Error(warnings[0] || 'Empty component catalog.')
  const [header, ...rows] = normalize(csv).split('\n').filter(line => line.trim())
  const columns = parseCsvLine(header ?? '')
  const mods = parseModsCsv(csv)
  if (!['Codename', 'Name', 'URL', 'Release', 'Version'].every(name => columns.includes(name)) ||
      !mods.size || mods.size !== rows.length ||
      rows.some(row => parseCsvLine(row).length !== columns.length || (row.match(/"/g)?.length ?? 0) % 2)) {
    throw new Error('Invalid mods.csv header, duplicate ID or incomplete row.')
  }
  return { model, mods }
}

function counts(before: Map<string, string>, after: Map<string, string>, ordered = false) {
  // Compare relative order only among retained IDs, so inserting a component
  // does not count every later component as modified.
  const retained = ordered ? [...before.keys()].filter(id => after.has(id)) : []
  let index = 0
  let added = 0, modified = 0
  for (const [id, value] of after) {
    if (!before.has(id)) added++
    else {
      const moved = ordered && retained[index++] !== id
      if (moved || before.get(id) !== value) modified++
    }
  }
  return { added, modified, removed: before.size + added - after.size }
}

function entries(sources: Sources) {
  const { model, mods } = validateCatalog(sources)
  const components = new Map<string, string>()
  for (const node of model.componentsInOrder) {
    const path = [[node.tag, node.attrs]]
    let parent = node.parentKey
    while (parent) {
      const ancestor = model.nodesByKey.get(parent)!
      path.push([ancestor.tag, ancestor.attrs])
      parent = ancestor.parentKey
    }
    const value = JSON.stringify([path, node.effectiveEngine, node.effectiveRecommended, node.effectivePackage])
    components.set(node.componentId, (components.get(node.componentId) ?? '') + value)
  }
  return { components, mods: new Map([...mods].map(([id, mod]) => [id, JSON.stringify(mod)])) }
}

export function catalogChanges(next: Sources) {
  const before = entries(current())
  const after = entries(next)
  return { Components: counts(before.components, after.components, true), Mods: counts(before.mods, after.mods) }
}

async function download(url: string) {
  const response = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(20000) })
  if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status)
  return normalize(await response.text())
}

export async function checkCatalog() {
  const cache = readCache()
  const [head] = JSON.parse(await download(
    'https://api.github.com/repos/' + repo + '/commits?sha=main&path=src/data&per_page=1',
  ))
  const sha = head?.sha
  const date = head?.commit?.committer?.date
  if (!/^[a-f0-9]{40}$/.test(sha) || !Number.isFinite(Date.parse(date))) throw new Error('Invalid catalog revision.')
  if (cache.pending?.sha === sha || (!cache.pending && (cache.checkedSha ?? cache.active?.sha) === sha)) return cache
  const root = 'https://raw.githubusercontent.com/' + repo + '/' + sha + '/src/data/'
  const [manifest, xml, csv] = await Promise.all(
    ['catalog.json', 'InstallSequence.xml', 'mods.csv'].map(name => download(root + name)),
  )
  const { minimumAppVersion, schemaVersion } = JSON.parse(manifest)
  if (typeof minimumAppVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(minimumAppVersion) ||
      !Number.isInteger(schemaVersion)) throw new Error('Invalid catalog compatibility information.')
  const revision = { sha, date, minimumAppVersion, schemaVersion, xml, csv }
  const local = current()
  if (xml !== local.xml || csv !== local.csv) {
    if (compatible(revision)) validateCatalog(revision)
    cache.pending = revision
  } else {
    delete cache.pending
  }
  cache.checkedSha = sha
  cache.bundle ??= await contentRevision(JSON.stringify(local))
  localStorage.setItem(key, JSON.stringify(cache))
  return cache
}

export async function applyCatalog(revision: Revision) {
  const cache = readCache()
  if (!compatible(revision) || revision.sha !== cache.pending?.sha) throw new Error('Check for catalog updates again.')
  validateCatalog(revision)
  await createProfileCheckpoint('update')
  const bundle = cache.bundle ?? await contentRevision(JSON.stringify(current()))
  const next: CatalogCache = { active: revision, bundle, syncedAt: new Date().toISOString(), reconcile: true }
  // One storage write swaps both files. The pre-update checkpoint retains the previous pair.
  localStorage.setItem(key, JSON.stringify(next))
}

/** Run before profile checkpointing and before importing App or its initial filter defaults. */
export async function loadCatalogCache() {
  const cache = readCache()
  if (!cache.bundle) return
  const local = current()
  if (cache.pending && compatible(cache.pending)) {
    // An app upgrade can make a previously unsupported, unvalidated offer readable.
    try {
      validateCatalog(cache.pending)
    } catch {
      delete cache.pending
      delete cache.checkedSha
      localStorage.setItem(key, JSON.stringify(cache))
    }
  }
  if ((cache.active && !compatible(cache.active)) || cache.bundle !== await contentRevision(JSON.stringify(local))) {
    // An app upgrade shipped a different baseline. Check main again against that baseline.
    const { pending } = cache
    if (pending && (pending.xml !== local.xml || pending.csv !== local.csv)) {
      localStorage.setItem(key, JSON.stringify({ pending, bundle: await contentRevision(JSON.stringify(local)) }))
    } else {
      localStorage.removeItem(key)
    }
    return
  }
  if (!cache.active) return
  validateCatalog(cache.active)
  replaceInstallSequenceXml(cache.active.xml)
  replaceModsCsv(cache.active.csv)
}

export function finishCatalogSync() {
  const cache = readCache()
  if (!cache.reconcile) return
  writeUserCatalogStore(reconcileUserCatalog(modsByCodename, readUserCatalogStore(), true))
  delete cache.reconcile
  localStorage.setItem(key, JSON.stringify(cache))
}

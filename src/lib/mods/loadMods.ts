import type { InstallSequenceModel, TreeNode } from '../xml/schema.ts'
import { normalizeGameField, splitAuthorNames } from './modFieldParse.ts'

export interface ModInfo {
  codename: string
  name: string
  abbreviation: string
  category: string
  url: string
  readme: string
  game: string
  /**
   * Repository track target: empty/`release` (stored empty) = latest release;
   * `main` = default-branch tip; any other non-empty value = that branch name.
   */
  track: string
  /**
   * Repository download mode: empty/`zipball` (stored empty) = source archive;
   * `asset` = release archive asset (only valid when tracking a release).
   */
  download: string
  release: string
  version: string
  sizeBytes: number | null
  author: string
  type: string
  stability: string
}

export type ModOrigin = 'base' | 'user'

export type DiskStatus =
  | 'not_present'
  | 'present'
  | 'update_available'
  | 'busy'

/** Local overrides applied on top of base/user catalog fields after acquire/update. */
export interface ModFieldOverlays {
  version?: string
  release?: string
  sizeBytes?: number | null
}

export interface WorkingMod extends ModInfo {
  origin: ModOrigin
  diskStatus: DiskStatus
  overlays: ModFieldOverlays
}

export interface SizeBounds {
  min: number
  max: number
}

export interface AuthorOption {
  name: string
  count: number
}

/** Parse a single CSV line, respecting double-quoted fields and "" escapes. */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      fields.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  fields.push(cur)
  return fields
}

function parseSizeBytes(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  const n = Number(s)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.floor(n)
}

/** Truthy CSV flags: non-empty for `any`; only `1` / `true` for `strict`. */
export function parseCsvFlag(raw: string | undefined, mode: 'any' | 'strict'): boolean {
  const s = (raw ?? '').trim()
  if (!s) return false
  if (mode === 'any') return true
  return s === '1' || s.toLowerCase() === 'true'
}

/** Normalize Track: empty / `release` → `''`; otherwise keep trimmed value. */
export function normalizeTrack(raw: string | undefined): string {
  const s = (raw ?? '').trim()
  if (!s || s.toLowerCase() === 'release') return ''
  return s
}

/**
 * Normalize Download: `asset` only when tracking a release; otherwise zipball (`''`).
 * Empty / `zipball` → `''`.
 */
export function normalizeDownload(
  raw: string | undefined,
  track: string,
): string {
  const s = (raw ?? '').trim().toLowerCase()
  const isRelease = !normalizeTrack(track)
  if (s === 'asset' && isRelease) return 'asset'
  return ''
}

/** Project slug for a GitLab.com project or one of its pages. */
export function gitlabProjectSlug(url: URL): string | null {
  if (!['http:', 'https:'].includes(url.protocol)) return null
  if (url.hostname.replace(/^www\./, '') !== 'gitlab.com') return null
  const path = url.pathname.replace(/^\/+|\/+$/g, '')
  const [project, page = ''] = path.split('/-/', 2)
  const route = page.split('/')[0]
  if (
    project.startsWith('api/') ||
    ['archive', 'raw', 'uploads', 'package_files'].includes(route) ||
    (route === 'jobs' && page.includes('/artifacts')) ||
    (route === 'releases' && page.includes('/downloads/'))
  ) return null

  const segments = project.split('/')
  const slug = segments.pop()?.replace(/\.git$/, '')
  if (!slug || segments.length === 0) return null
  return [...segments, slug].every((segment) => /^[a-z0-9._-]+$/i.test(segment))
    ? slug
    : null
}

/** Whether the URL can use repository Track and Download settings. */
export function supportsRepositoryTracking(url: string): boolean {
  try {
    const parsed = new URL(url.trim())
    return parsed.hostname.replace(/^www\./, '') === 'github.com' || gitlabProjectSlug(parsed) !== null
  } catch {
    return false
  }
}

function resolveTrackDownloadFromCsv(
  cols: string[],
  iTrack: number,
  iDownload: number,
  iUseMaster: number,
  iUseAssets: number,
): { track: string; download: string } {
  if (iTrack >= 0 || iDownload >= 0) {
    const track = normalizeTrack(iTrack >= 0 ? cols[iTrack] : '')
    const download = normalizeDownload(
      iDownload >= 0 ? cols[iDownload] : '',
      track,
    )
    return { track, download }
  }
  const useMaster =
    iUseMaster >= 0 ? parseCsvFlag(cols[iUseMaster], 'any') : false
  const useAssets =
    iUseAssets >= 0 ? parseCsvFlag(cols[iUseAssets], 'strict') : false
  const track = useMaster ? 'main' : ''
  const download = !useMaster && useAssets ? 'asset' : ''
  return { track, download }
}

/**
 * Parse mods.csv into a Map keyed by Codename.
 * Duplicate Codenames keep the first row.
 */
export function parseModsCsv(raw: string): Map<string, ModInfo> {
  const map = new Map<string, ModInfo>()
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = text.split('\n').filter((l) => l.trim().length > 0)
  if (lines.length === 0) return map

  const header = parseCsvLine(lines[0]).map((h) => h.trim())
  const idx = (name: string) => header.indexOf(name)
  const iCodename = idx('Codename')
  const iName = idx('Name')
  const iAbbreviation = idx('Abbreviation')
  const iCategory = idx('Category')
  const iUrl = idx('URL')
  const iReadme = idx('Readme')
  const iGame = idx('Game')
  const iTrack = idx('Track')
  const iDownload = idx('Download')
  const iUseMaster = idx('UseMaster')
  const iUseAssets = idx('UseAssets')
  const iRelease = idx('Release')
  const iVersion = idx('Version')
  const iSize = idx('Size')
  const iAuthor = idx('Author')
  const iType = idx('Type')
  const iStability = idx('Stability')
  if (iCodename < 0) return map

  for (let li = 1; li < lines.length; li++) {
    const cols = parseCsvLine(lines[li])
    const codename = (cols[iCodename] ?? '').trim()
    if (!codename || map.has(codename)) continue
    const { track, download } = resolveTrackDownloadFromCsv(
      cols,
      iTrack,
      iDownload,
      iUseMaster,
      iUseAssets,
    )
    map.set(codename, {
      codename,
      name: (iName >= 0 ? cols[iName] ?? '' : '').trim(),
      abbreviation: (iAbbreviation >= 0 ? cols[iAbbreviation] ?? '' : '').trim(),
      category: (iCategory >= 0 ? cols[iCategory] ?? '' : '').trim(),
      url: (iUrl >= 0 ? cols[iUrl] ?? '' : '').trim(),
      readme: (iReadme >= 0 ? cols[iReadme] ?? '' : '').trim(),
      game: normalizeGameField(iGame >= 0 ? cols[iGame] ?? '' : ''),
      track,
      download,
      release: (iRelease >= 0 ? cols[iRelease] ?? '' : '').trim(),
      version: (iVersion >= 0 ? cols[iVersion] ?? '' : '').trim(),
      sizeBytes: iSize >= 0 ? parseSizeBytes(cols[iSize] ?? '') : null,
      author: (iAuthor >= 0 ? cols[iAuthor] ?? '' : '').trim(),
      type: (iType >= 0 ? cols[iType] ?? '' : '').trim(),
      stability: (iStability >= 0 ? cols[iStability] ?? '' : '').trim(),
    })
  }
  return map
}

/** Apply overlays onto catalog fields for display / acquire state. */
export function effectiveModFields(mod: WorkingMod): ModInfo {
  return {
    codename: mod.codename,
    name: mod.name,
    abbreviation: mod.abbreviation,
    category: mod.category,
    url: mod.url,
    readme: mod.readme,
    game: mod.game,
    track: mod.track,
    download: mod.download,
    release: mod.overlays.release ?? mod.release,
    version: mod.overlays.version ?? mod.version,
    sizeBytes:
      mod.overlays.sizeBytes !== undefined
        ? mod.overlays.sizeBytes
        : mod.sizeBytes,
    author: mod.author,
    type: mod.type,
    stability: mod.stability,
  }
}

/**
 * Distinct mod codenames represented by the selected components.
 * Uses resolveModLookupKey; orphans with no key fall back to componentId.
 */
export function listSelectedModCodenames(
  model: InstallSequenceModel,
  selectedIds: ReadonlySet<string>,
): string[] {
  const keys = new Set<string>()
  for (const id of selectedIds) {
    const node = model.componentsById.get(id)
    if (!node || node.attrs.noExport) continue
    keys.add(resolveModLookupKey(model, node) ?? node.componentId)
  }
  return [...keys].sort((a, b) => a.localeCompare(b))
}

export function checkRequiredMods(needed: string[], mods: WorkingMod[]) {
  const catalog = new Map(mods.map(mod => [mod.codename.toLowerCase(), mod]))
  const missing: string[] = []
  const downloads: string[] = []
  for (const code of needed) {
    const mod = catalog.get(code.toLowerCase())
    if (!mod) missing.push(code)
    else if (mod.diskStatus === 'not_present') downloads.push(mod.codename)
  }
  return { missing, downloads, ready: !missing.length && !downloads.length }
}

export interface ModComponentCatalogStats {
  catalogCount: number
  checkedCount: number
}

/** Per-mod component counts from InstallSequence (checked includes hidden selection). */
export function buildModComponentCatalogStats(
  model: InstallSequenceModel,
  selectedIds: ReadonlySet<string>,
): Map<string, ModComponentCatalogStats> {
  const stats = new Map<string, ModComponentCatalogStats>()
  for (const c of model.componentsInOrder) {
    const codename = resolveModLookupKey(model, c) ?? c.componentId
    const entry = stats.get(codename) ?? { catalogCount: 0, checkedCount: 0 }
    entry.catalogCount += 1
    if (selectedIds.has(c.componentId)) entry.checkedCount += 1
    stats.set(codename, entry)
  }
  return stats
}

/** Codenames with at least one InstallSequence component. */
export function modCodenamesWithCatalogComponents(
  model: InstallSequenceModel,
): string[] {
  const stats = buildModComponentCatalogStats(model, new Set())
  return [...stats.keys()].sort((a, b) => a.localeCompare(b))
}

/** Format byte count as human-readable (1024-based). */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0 B'
  if (n < 1024) return `${Math.round(n)} B`
  const units = ['KB', 'MB', 'GB', 'TB'] as const
  let value = n / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex++
  }
  if (unitIndex >= 2) return `${value.toFixed(3)} ${units[unitIndex]}`
  const rounded = value >= 10 ? value.toFixed(0) : value.toFixed(1)
  return `${rounded.replace(/\.0$/, '')} ${units[unitIndex]}`
}

/** Min/max Size over known entries; null when none. */
export function modSizeBounds(map: Map<string, ModInfo>): SizeBounds | null {
  let min = Infinity
  let max = -Infinity
  for (const mod of map.values()) {
    if (mod.sizeBytes == null) continue
    if (mod.sizeBytes < min) min = mod.sizeBytes
    if (mod.sizeBytes > max) max = mod.sizeBytes
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null
  return { min, max }
}

/**
 * Authors with at least `minMods` mods (default 3 = more than two).
 * The Components author filter catalog uses 5.
 * Co-author cells are split on commas so each person counts separately.
 * Sorted by count descending, then name.
 */
export function collectAuthorOptions(
  map: Map<string, ModInfo>,
  minMods = 3,
): AuthorOption[] {
  const counts = new Map<string, number>()
  for (const mod of map.values()) {
    if (!mod.author) continue
    for (const name of splitAuthorNames(mod.author)) {
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .filter(([, count]) => count >= minMods)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

function parentOf(model: InstallSequenceModel, node: TreeNode): TreeNode | undefined {
  return node.parentKey ? model.nodesByKey.get(node.parentKey) : undefined
}

/** True when a mods.csv field has a displayable value. */
export function hasModField(value: string | undefined): value is string {
  return !!value && value !== '-'
}

/** Walk ancestors for the nearest enclosing `<mod>` node. */
export function findEnclosingMod(
  model: InstallSequenceModel,
  node: TreeNode,
): TreeNode | undefined {
  let cur: TreeNode | undefined = node
  while (cur) {
    if (cur.tag === 'mod') return cur
    cur = parentOf(model, cur)
  }
  return undefined
}

/**
 * Resolve the mods.csv Codename lookup key for a tree node:
 * 1. node's attrs.modId
 * 2. else enclosing <mod> attrs.id ?? attrs.modId
 */
export function resolveModLookupKey(
  model: InstallSequenceModel,
  node: TreeNode,
): string | undefined {
  if (node.attrs.modId) return node.attrs.modId
  let cur: TreeNode | undefined = node
  while (cur) {
    if (cur.tag === 'mod') {
      const key = cur.attrs.id ?? cur.attrs.modId
      return key || undefined
    }
    cur = parentOf(model, cur)
  }
  return undefined
}

/**
 * Count distinct mods represented by the selected components.
 * Uses resolveModLookupKey; orphans with no key fall back to componentId.
 */
export function countSelectedMods(
  model: InstallSequenceModel,
  selectedIds: ReadonlySet<string>,
): number {
  return listSelectedModCodenames(model, selectedIds).length
}

/**
 * Resolve mods.csv Stability for badges via mod lookup (own modId or enclosing `<mod>`).
 * Empty / missing catalog values return undefined (treated as released by badge helpers).
 */
export function resolveModStability(
  model: InstallSequenceModel,
  modsByCodename: ReadonlyMap<string, ModInfo>,
  lookupNode: TreeNode,
): string | undefined {
  const codename = resolveModLookupKey(model, lookupNode)
  if (!codename) return undefined
  const stability = modsByCodename.get(codename)?.stability
  if (!stability) return undefined
  return stability
}

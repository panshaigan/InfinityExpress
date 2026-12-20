import type { DiskStatus, WorkingMod } from './loadMods'

/** Remote tip cached after Check for updates (session only). */
export interface PendingRemoteMeta {
  version: string
  release: string
  downloadUrl: string | null
  extension: string | null
  /** Resolved download / zipball ref used by acquire. */
  strategy: string
  sizeBytes: number | null
  /** True when size came from catalog estimate, not remote. */
  sizeIsEstimate: boolean
  /** Hint that GitHub rate-limited and scrape/API fallback was used. */
  usedScrapeFallback?: boolean
  rateLimited?: boolean
  zipballRef?: string | null
  owner?: string | null
  repo?: string | null
}

export type AcquireButtonKind = 'download' | 'update' | 'download_and_update' | 'none'

/** Mods the acquire button should act on (no re-probe). */
export function modsNeedingAcquire(
  mods: readonly WorkingMod[],
  codenames: readonly string[],
): WorkingMod[] {
  const want = new Set(codenames)
  return mods.filter(
    (m) =>
      want.has(m.codename) &&
      (m.diskStatus === 'not_present' || m.diskStatus === 'update_available'),
  )
}

export function acquireButtonKind(
  statuses: readonly DiskStatus[],
): AcquireButtonKind {
  let needDownload = false
  let needUpdate = false
  for (const s of statuses) {
    if (s === 'not_present') needDownload = true
    if (s === 'update_available') needUpdate = true
  }
  if (needDownload && needUpdate) return 'download_and_update'
  if (needDownload) return 'download'
  if (needUpdate) return 'update'
  return 'none'
}

export function acquireButtonLabel(kind: AcquireButtonKind): string {
  switch (kind) {
    case 'download':
      return 'Download'
    case 'update':
      return 'Update'
    case 'download_and_update':
      return 'Download & Update'
    case 'none':
      return 'Download / Update'
  }
}

export function acquireSize(
  mod: Pick<WorkingMod, 'url' | 'overlays' | 'sizeBytes'>,
  remote?: Pick<PendingRemoteMeta, 'sizeBytes' | 'sizeIsEstimate' | 'strategy'>,
): Pick<PendingRemoteMeta, 'sizeBytes' | 'sizeIsEstimate'> {
  const gitlab =
    remote?.strategy.startsWith('gitlab_') ||
    /^https?:\/\/(?:www\.)?gitlab\.com(?::\d+)?(?:[/?#]|$)/i.test(mod.url.trim())

  if (remote?.sizeBytes != null && remote.sizeBytes >= 0 && (!gitlab || !remote.sizeIsEstimate)) {
    return { sizeBytes: remote.sizeBytes, sizeIsEstimate: remote.sizeIsEstimate }
  }
  if (gitlab) return { sizeBytes: null, sizeIsEstimate: false }

  const catalog =
    mod.overlays.sizeBytes !== undefined ? mod.overlays.sizeBytes : mod.sizeBytes
  const sizeBytes = catalog != null && catalog >= 0 ? catalog : null
  return { sizeBytes, sizeIsEstimate: sizeBytes != null }
}

/** Sum known sizes and any permitted catalog estimates for the confirmation dialog. */
export function estimateAcquireTotal(args: {
  targets: readonly WorkingMod[]
  pending: ReadonlyMap<string, PendingRemoteMeta>
}): {
  totalBytes: number | null
  knownCount: number
  estimateCount: number
  unknownCount: number
} {
  let total = 0
  let knownCount = 0
  let estimateCount = 0
  let unknownCount = 0

  for (const mod of args.targets) {
    const size = acquireSize(mod, args.pending.get(mod.codename))
    if (size.sizeBytes == null) {
      unknownCount += 1
      continue
    }
    total += size.sizeBytes
    if (size.sizeIsEstimate) estimateCount += 1
    else knownCount += 1
  }

  return {
    totalBytes: knownCount + estimateCount > 0 ? total : null,
    knownCount,
    estimateCount,
    unknownCount,
  }
}

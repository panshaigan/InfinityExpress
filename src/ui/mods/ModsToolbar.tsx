import { useState } from 'react'
import {
  diskStatusLabel,
  GAME_FILTER_OPTIONS,
  type ModsTableFilters,
} from '../../lib/mods/modsTable'
import type { checkRequiredMods, DiskStatus } from '../../lib/mods/loadMods'
import { IconTip } from '../IconTip'
import { OutlinedSelect } from '../OutlinedSelect'
import {
  AddModIcon,
  CheckUpdatesIcon,
  ClearFiltersIcon,
  DeleteFromCatalogIcon,
  DownloadIcon,
  OnlyInCatalogIcon,
  OnlyNeededIcon,
  OnlyNotInCatalogIcon,
  RemoveFromDiskIcon,
} from './ModsActionIcons'

interface FacetOptions {
  categories: string[]
  authors: string[]
}

const ONLY_NEEDED_TIP = 'Only mods required by the selected components'
const ONLY_IN_CATALOG_TIP_OFF =
  'Show only mods that have components in the component catalog'
const ONLY_IN_CATALOG_TIP_INCLUDE =
  'Showing only mods in the component catalog'
const ONLY_IN_CATALOG_TIP_EXCLUDE =
  'Showing only mods not in the component catalog'

interface Props {
  filters: ModsTableFilters
  onChange: (next: ModsTableFilters) => void
  facets: FacetOptions
  neededCodenames: string[]
  catalogComponentCodenames: string[]
  journeyLocked: boolean
  selectedCount: number
  visibleCount: number
  totalCount: number
  acquireLabel: string
  acquireDisabled: boolean
  jobRunning?: boolean
  /** When true, all mod action icons are disabled (install running). */
  actionsFrozen?: boolean
  canManageCatalog: boolean
  onAcquire: () => void
  onCheckUpdates: () => void
  checkUpdatesDisabled: boolean
  removeFromDiskDisabled: boolean
  onRemoveFromDisk: () => void
  onDeleteFromCatalog: () => void
  onAddMod: () => void
  requiredMods: ReturnType<typeof checkRequiredMods> | null
  installPhaseTitle?: string
  onProceedToInstall?: () => void
}

const ALL_STATUSES: DiskStatus[] = [
  'not_present',
  'present',
  'update_available',
  'busy',
]

type FacetId = 'category' | 'game' | 'author' | 'status'

export const MODS_SEARCH_ID = 'mods-search'

export function ModsToolbar({
  filters,
  onChange,
  facets,
  neededCodenames,
  catalogComponentCodenames,
  journeyLocked,
  selectedCount,
  visibleCount,
  totalCount,
  acquireLabel,
  acquireDisabled,
  jobRunning = false,
  actionsFrozen = false,
  canManageCatalog,
  onAcquire,
  onCheckUpdates,
  checkUpdatesDisabled,
  removeFromDiskDisabled,
  onRemoveFromDisk,
  onDeleteFromCatalog,
  onAddMod,
  requiredMods,
  installPhaseTitle,
  onProceedToInstall,
}: Props) {
  const bulkDisabled = selectedCount === 0
  const acquireBusy = jobRunning
  const onlyNeededActive = filters.requiredCodenames != null
  const catalogFilter = filters.catalogComponentFilter
  const onlyInCatalogActive = catalogFilter === 'include'
  const onlyNotInCatalogActive = catalogFilter === 'exclude'
  const catalogFilterActive = catalogFilter != null
  const hasFacetFilters =
    filters.categories.length > 0 ||
    filters.games.length > 0 ||
    filters.authors.length > 0 ||
    filters.statuses.length > 0 ||
    !!filters.search.trim() ||
    (onlyNeededActive && !journeyLocked) ||
    catalogFilterActive
  const [openFacet, setOpenFacet] = useState<FacetId | null>(null)

  function toggleOnlyNeeded() {
    if (journeyLocked) return
    if (onlyNeededActive) {
      onChange({ ...filters, requiredCodenames: null })
      return
    }
    if (neededCodenames.length === 0) return
    onChange({ ...filters, requiredCodenames: neededCodenames })
  }

  function toggleOnlyInCatalog() {
    if (catalogFilter === 'exclude') {
      onChange({
        ...filters,
        catalogComponentFilter: null,
        catalogComponentCodenames: null,
      })
      return
    }
    if (catalogFilter === 'include') {
      onChange({
        ...filters,
        catalogComponentFilter: 'exclude',
      })
      return
    }
    if (catalogComponentCodenames.length === 0) return
    onChange({
      ...filters,
      catalogComponentFilter: 'include',
      catalogComponentCodenames: catalogComponentCodenames,
    })
  }

  const onlyInCatalogTip = onlyNotInCatalogActive
    ? ONLY_IN_CATALOG_TIP_EXCLUDE
    : onlyInCatalogActive
      ? ONLY_IN_CATALOG_TIP_INCLUDE
      : ONLY_IN_CATALOG_TIP_OFF
  const onlyInCatalogAriaLabel = onlyNotInCatalogActive
    ? 'Only mods not in component catalog'
    : onlyInCatalogActive
      ? 'Only mods in component catalog'
      : 'Only mods in component catalog'

  function facetOpenChange(id: FacetId, open: boolean) {
    setOpenFacet(open ? id : null)
  }

  const onlyNeededButton = (
    <span className="mods-action-icon-wrap mods-only-needed has-icon-tip">
      <button
        type="button"
        className={`mods-action-icon-btn mods-only-needed-btn${
          onlyNeededActive ? ' active' : ''
        }`}
        aria-pressed={onlyNeededActive}
        aria-label={ONLY_NEEDED_TIP}
        disabled={
          journeyLocked ||
          (neededCodenames.length === 0 && !onlyNeededActive)
        }
        onClick={toggleOnlyNeeded}
      >
        <OnlyNeededIcon />
      </button>
      <IconTip>{ONLY_NEEDED_TIP}</IconTip>
    </span>
  )

  const onlyInCatalogButton = (
    <span className="mods-action-icon-wrap mods-only-in-catalog has-icon-tip">
      <button
        type="button"
        className={`mods-action-icon-btn mods-only-in-catalog-btn${
          onlyInCatalogActive ? ' active' : ''
        }${onlyNotInCatalogActive ? ' active inverted' : ''}`}
        aria-pressed={catalogFilterActive}
        aria-label={onlyInCatalogAriaLabel}
        disabled={
          catalogComponentCodenames.length === 0 && !catalogFilterActive
        }
        onClick={toggleOnlyInCatalog}
      >
        {onlyNotInCatalogActive ? (
          <OnlyNotInCatalogIcon />
        ) : (
          <OnlyInCatalogIcon />
        )}
      </button>
      <IconTip>{onlyInCatalogTip}</IconTip>
    </span>
  )

  return (
    <div className="mods-toolbar">
      <ModsJourneyBanner
        requiredMods={requiredMods}
        installPhaseTitle={installPhaseTitle}
        onProceedToInstall={onProceedToInstall}
      />

      <div className="mods-toolbar-row">
        <div className="mods-toolbar-actions">
          {canManageCatalog && (
            <span className="mods-action-icon-wrap has-icon-tip">
              <button
                type="button"
                className="mods-action-icon-btn primary"
                onClick={onAddMod}
                aria-label="Add mod"
              >
                <AddModIcon />
              </button>
              <IconTip>Add mod</IconTip>
            </span>
          )}
          <span className="mods-action-icon-wrap has-icon-tip">
            <button
              type="button"
              className="mods-action-icon-btn"
              disabled={actionsFrozen || bulkDisabled || removeFromDiskDisabled}
              onClick={onRemoveFromDisk}
              aria-label="Remove from disk"
            >
              <RemoveFromDiskIcon />
            </button>
            <IconTip>Remove from disk</IconTip>
          </span>
          {canManageCatalog && (
            <span className="mods-action-icon-wrap has-icon-tip">
              <button
                type="button"
                className="mods-action-icon-btn"
                disabled={bulkDisabled}
                onClick={onDeleteFromCatalog}
                aria-label="Remove from catalog"
              >
                <DeleteFromCatalogIcon />
              </button>
              <IconTip>Remove from catalog</IconTip>
            </span>
          )}
          <span className="mods-action-icon-wrap has-icon-tip">
            <button
              type="button"
              className="mods-action-icon-btn"
              disabled={actionsFrozen || checkUpdatesDisabled || acquireBusy}
              onClick={onCheckUpdates}
              aria-label="Check for updates"
            >
              <CheckUpdatesIcon />
            </button>
            <IconTip>Check for updates</IconTip>
          </span>
          <span className="mods-action-icon-wrap has-icon-tip">
            <button
              type="button"
              className="mods-action-icon-btn"
              disabled={
                actionsFrozen || bulkDisabled || acquireDisabled || acquireBusy
              }
              onClick={onAcquire}
              aria-label={acquireLabel}
            >
              <DownloadIcon />
            </button>
            <IconTip>{acquireLabel}</IconTip>
          </span>
          {onlyNeededButton}
          {onlyInCatalogButton}
        </div>
        <span className="mods-count" aria-live="polite">
          {visibleCount} of {totalCount} mods
          {selectedCount > 0 ? ` · ${selectedCount} selected` : ''}
        </span>
      </div>

      <div className="mods-facets">
          <label className="mods-search">
            <span className="visually-hidden">Search mods</span>
            <input
              id={MODS_SEARCH_ID}
              type="search"
              placeholder="Search..."
              value={filters.search}
              autoComplete="off"
              onChange={(e) =>
                onChange({ ...filters, search: e.target.value })
              }
            />
          </label>
          <OutlinedSelect
            label="Category"
            value={filters.categories[0] ?? ''}
            open={openFacet === 'category'}
            onOpenChange={(open) => facetOpenChange('category', open)}
            onChange={(next) =>
              onChange({
                ...filters,
                categories: next ? [next] : [],
              })
            }
            options={[
              { value: '', label: 'All' },
              ...facets.categories.map((c) => ({ value: c, label: c })),
            ]}
          />
          <OutlinedSelect
            label="Game"
            value={filters.games[0] ?? ''}
            open={openFacet === 'game'}
            onOpenChange={(open) => facetOpenChange('game', open)}
            onChange={(next) =>
              onChange({
                ...filters,
                games: next ? [next] : [],
              })
            }
            options={[
              { value: '', label: 'All' },
              ...GAME_FILTER_OPTIONS.map((g) => ({ value: g, label: g })),
            ]}
          />
          <OutlinedSelect
            label="Author"
            searchLabel="Search authors"
            value={filters.authors[0] ?? ''}
            open={openFacet === 'author'}
            onOpenChange={(open) => facetOpenChange('author', open)}
            onChange={(next) =>
              onChange({
                ...filters,
                authors: next ? [next] : [],
              })
            }
            options={[
              { value: '', label: 'All' },
              ...facets.authors.map((a) => ({ value: a, label: a })),
            ]}
          />
          <OutlinedSelect
            label="Status"
            value={filters.statuses[0] ?? ''}
            open={openFacet === 'status'}
            onOpenChange={(open) => facetOpenChange('status', open)}
            onChange={(next) =>
              onChange({
                ...filters,
                statuses: next ? [next as DiskStatus] : [],
              })
            }
            options={[
              { value: '', label: 'All' },
              ...ALL_STATUSES.map((s) => ({
                value: s,
                label: diskStatusLabel(s),
              })),
            ]}
          />
          {hasFacetFilters ? (
            <button
              type="button"
              className="filter-clear has-icon-tip mods-clear-filters"
              onClick={() =>
                onChange({
                  ...filters,
                  search: '',
                  categories: [],
                  games: [],
                  authors: [],
                  statuses: [],
                  requiredCodenames: null,
                  catalogComponentFilter: null,
                  catalogComponentCodenames: null,
                })
              }
              aria-label="Clear filters"
            >
              <ClearFiltersIcon />
              <span className="icon-tip" role="tooltip">
                Clear filters
              </span>
            </button>
          ) : null}
      </div>
    </div>
  )
}

export function ModsJourneyBanner({
  requiredMods,
  installPhaseTitle,
  onProceedToInstall,
}: Pick<Props, 'requiredMods' | 'installPhaseTitle' | 'onProceedToInstall'>) {
  if (!requiredMods) return null
  const ready = requiredMods.ready && !installPhaseTitle
  return (
    <div className="mods-journey-banner" role="status">
      <div className="mods-journey-banner-text">
        {ready ? (
          <>
            <p className="mods-journey-banner-title">All mods are ready</p>
            <p className="mods-journey-banner-body">
              Every required mod has been downloaded. You can proceed to
              installation or continue browsing.
            </p>
          </>
        ) : (
          <>
            <p className="mods-journey-banner-title">Installation blocked</p>
            {requiredMods.ready && <p className="mods-journey-banner-body">{installPhaseTitle}</p>}
            {!!requiredMods.missing.length && (
              <p className="mods-journey-banner-body">
                <strong>Missing from catalog ({requiredMods.missing.length})</strong> — {requiredMods.missing.join(', ')}.
                {' '}Restore the catalog entries or deselect the affected components.
              </p>
            )}
            {!!requiredMods.downloads.length && (
              <p className="mods-journey-banner-body">
                <strong>Download required ({requiredMods.downloads.length})</strong> — {requiredMods.downloads.join(', ')}
              </p>
            )}
          </>
        )}
      </div>
      <div className="mods-journey-banner-actions">
        {ready && onProceedToInstall ? (
          <button type="button" className="btn" onClick={onProceedToInstall}>
            Proceed to installation
          </button>
        ) : null}
      </div>
    </div>
  )
}

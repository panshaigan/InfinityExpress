import { modsCsv } from '../../lib/catalogSources'
import { editsSourceCatalog } from '../../lib/runtime'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  scrapeModPageMeta,
  type ModPageMeta,
} from '../../lib/desktop/modPageMeta'
import {
  supportsRepositoryTracking,
  normalizeDownload,
  normalizeTrack,
  type ModInfo,
} from '../../lib/mods/loadMods'
import {
  GAME_FORM_TOKENS,
  GAME_TOKENS,
  authorFromModUrl,
  joinGameTokens,
  splitGameTokens,
  withHtmlPreviewIfNeeded,
  type GameToken,
} from '../../lib/mods/modFieldParse'
import {
  provisionalCodenameFromUrl,
  type UserModInput,
} from '../../lib/mods/userCatalog'
import { isHttpUrl } from '../../lib/url'
import { useBackdropDismiss } from '../backdropDismiss'
import { OutlinedSelect, type OutlinedSelectOption } from '../OutlinedSelect'
import { OutlinedTextField } from '../OutlinedTextField'

export type ModEditorMode = 'create' | 'edit'

export interface ModEditorFacetOptions {
  categories: string[]
  types: string[]
  stabilities: string[]
}

interface Props {
  open: boolean
  mode: ModEditorMode
  initial: Partial<ModInfo> | null
  existingCodenames: ReadonlySet<string>
  facetOptions: ModEditorFacetOptions
  onSave: (input: UserModInput) => void | Promise<void>
  onCancel: () => void
}

const EMPTY: UserModInput = {
  codename: '',
  name: '',
  abbreviation: '',
  category: '',
  url: '',
  readme: '',
  game: '',
  track: '',
  download: '',
  release: '',
  version: '',
  sizeBytes: null,
  author: '',
  type: 'minor',
  stability: '',
}

type OpenSelect = 'category' | 'type' | 'stability' | 'track' | 'download' | null

type TrackMode = 'release' | 'main' | 'custom'

const TRACK_MODE_OPTIONS: OutlinedSelectOption[] = [
  { value: 'release', label: 'Release' },
  { value: 'main', label: 'Default branch' },
  { value: 'custom', label: 'Custom branch' },
]

const DOWNLOAD_OPTIONS: OutlinedSelectOption[] = [
  { value: '', label: 'Zipball' },
  { value: 'asset', label: 'Asset' },
]

function trackModeFromTrack(track: string): TrackMode {
  const t = normalizeTrack(track)
  if (!t) return 'release'
  if (t === 'main') return 'main'
  return 'custom'
}

function customBranchFromTrack(track: string): string {
  const t = normalizeTrack(track)
  if (!t || t === 'main') return ''
  return t
}

function toForm(initial: Partial<ModInfo> | null): UserModInput {
  if (!initial) return { ...EMPTY }
  const readme = initial.readme ?? ''
  const track = normalizeTrack(initial.track)
  return {
    codename: initial.codename ?? '',
    name: initial.name ?? '',
    abbreviation: initial.abbreviation ?? '',
    category: initial.category ?? '',
    url: initial.url ?? '',
    readme: readme ? withHtmlPreviewIfNeeded(readme) : '',
    game: initial.game ?? '',
    track,
    download: normalizeDownload(initial.download, track),
    release: initial.release ?? '',
    version: initial.version ?? '',
    sizeBytes: initial.sizeBytes ?? null,
    author: initial.author ?? '',
    type: initial.type ?? '',
    stability: initial.stability ?? '',
  }
}

function toSelectOptions(values: string[]): OutlinedSelectOption[] {
  return values.map((value) => ({ value, label: value }))
}

function withEmptyOption(
  values: string[],
  emptyLabel: string,
): OutlinedSelectOption[] {
  return [{ value: '', label: emptyLabel }, ...toSelectOptions(values)]
}

/** If both BG1 and BG2 are present, replace them with BG. */
function collapseGameTokens(tokens: string[]): string[] {
  const set = new Set(tokens)
  if (set.has('BG1') && set.has('BG2')) {
    set.delete('BG1')
    set.delete('BG2')
    set.add('BG')
  }
  return [...set]
}

function selectedGameTokens(game: string): Set<GameToken> {
  const selected = new Set<GameToken>()
  for (const token of splitGameTokens(game)) {
    if ((GAME_TOKENS as readonly string[]).includes(token)) {
      if (token === 'BG') {
        selected.add('BG1')
        selected.add('BG2')
      } else {
        selected.add(token as GameToken)
      }
    }
  }
  return selected
}

export function ModEditorDialog({
  open,
  mode,
  initial,
  existingCodenames,
  facetOptions,
  onSave,
  onCancel,
}: Props) {
  const titleId = useId()
  const gameFieldId = useId()
  const [form, setForm] = useState<UserModInput>(() => toForm(initial))
  const [error, setError] = useState<string | null>(null)
  const [openSelect, setOpenSelect] = useState<OpenSelect>(null)
  const [trackMode, setTrackModeUi] = useState<TrackMode>(() =>
    trackModeFromTrack(initial?.track ?? ''),
  )
  const [saving, setSaving] = useState(false)
  const [scraping, setScraping] = useState(false)
  const scrapeCacheRef = useRef<(ModPageMeta & { url: string }) | null>(null)
  const scrapePromiseRef = useRef<Map<string, Promise<ModPageMeta | null>>>(
    new Map(),
  )
  const originalCsv = useRef(modsCsv)
  const formRef = useRef(form)
  formRef.current = form
  const backdrop = useBackdropDismiss(onCancel)

  useEffect(() => {
    if (!open) return
    originalCsv.current = modsCsv
    setForm(toForm(initial))
    setTrackModeUi(trackModeFromTrack(initial?.track ?? ''))
    setError(null)
    setOpenSelect(null)
    setScraping(false)
    scrapeCacheRef.current = null
    scrapePromiseRef.current.clear()
  }, [open, initial])

  useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (openSelect) {
          setOpenSelect(null)
          return
        }
        onCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onCancel, openSelect])

  if (!open) return null

  function setField<K extends keyof UserModInput>(key: K, value: UserModInput[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function setTrackMode(mode: TrackMode) {
    setTrackModeUi(mode)
    setForm((prev) => {
      let track = ''
      if (mode === 'main') track = 'main'
      else if (mode === 'custom') {
        const prevCustom = customBranchFromTrack(prev.track)
        track = prevCustom || ''
      }
      return {
        ...prev,
        track,
        download: mode === 'release' ? prev.download : '',
      }
    })
  }

  function setCustomBranch(branch: string) {
    setTrackModeUi('custom')
    setForm((prev) => ({
      ...prev,
      track: branch,
      download: '',
    }))
  }

  function setDownloadMode(download: string) {
    setForm((prev) => ({
      ...prev,
      download: normalizeDownload(download, prev.track),
    }))
  }

  function toggleGameToken(token: GameToken, checked: boolean) {
    setForm((prev) => {
      const next = selectedGameTokens(prev.game)
      if (checked) next.add(token)
      else next.delete(token)
      return { ...prev, game: joinGameTokens([...next]) }
    })
  }

  async function fillEmptyFromUrl(
    url: string,
    current: UserModInput,
  ): Promise<UserModInput> {
    let next = { ...current }

    if (!next.author.trim()) {
      const fromHost = authorFromModUrl(url)
      if (fromHost) next = { ...next, author: fromHost }
    }

    const cached = scrapeCacheRef.current
    let meta: ModPageMeta | null = cached && cached.url === url ? cached : null

    if (!meta) {
      let pending = scrapePromiseRef.current.get(url)
      if (!pending) {
        setScraping(true)
        pending = scrapeModPageMeta(url)
          .then((scraped) => {
            if (!scraped) return null
            const result = {
              ...scraped,
              name: scraped.name.trim(),
              readme: scraped.readme.trim(),
              author: scraped.author.trim(),
              release: scraped.release.trim(),
            }
            scrapeCacheRef.current = { url, ...result }
            return result
          })
          .finally(() => {
            scrapePromiseRef.current.delete(url)
            setScraping(false)
          })
        scrapePromiseRef.current.set(url, pending)
      }
      meta = await pending
    }

    if (!meta) return next
    if (!next.name.trim() && meta.name) next = { ...next, name: meta.name }
    if (!next.author.trim() && meta.author) next = { ...next, author: meta.author }
    if (!next.readme.trim() && meta.readme) next = { ...next, readme: meta.readme }
    if (!next.release.trim() && meta.release) next = { ...next, release: meta.release }
    if (next.sizeBytes == null && meta.sizeBytes != null) {
      next = { ...next, sizeBytes: meta.sizeBytes }
    }
    return next
  }

  async function onUrlBlur() {
    const url = formRef.current.url.trim()
    if (!isHttpUrl(url)) return
    const current = formRef.current
    const next = await fillEmptyFromUrl(url, current)
    setForm(next)
  }

  function onReadmeBlur() {
    const raw = formRef.current.readme.trim()
    if (!raw) return
    const next = withHtmlPreviewIfNeeded(raw)
    if (next !== formRef.current.readme) {
      setField('readme', next)
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const url = form.url.trim()
    if (!url) {
      setError('URL is required')
      return
    }
    if (!isHttpUrl(url)) {
      setError('URL must be a valid http(s) address')
      return
    }

    const next = await fillEmptyFromUrl(url, form)

    const readmeRaw = next.readme.trim()
    const readme = readmeRaw ? withHtmlPreviewIfNeeded(readmeRaw) : ''
    if (readme && !isHttpUrl(readme)) {
      setError('Readme must be a valid http(s) address')
      setForm({ ...next, readme })
      return
    }

    let code = next.codename.trim()
    if (!code) {
      if (mode === 'create') {
        code = provisionalCodenameFromUrl(url, existingCodenames)
      } else {
        setError('Download ID is required')
        setForm(next)
        return
      }
    }

    const original = initial?.codename ?? ''
    if (
      (mode === 'create' || code !== original) &&
      existingCodenames.has(code)
    ) {
      setError(`Download ID "${code}" already exists`)
      setForm(next)
      return
    }

    let track = ''
    let download = ''
    if (supportsRepositoryTracking(url)) {
      if (trackMode === 'main') track = 'main'
      else if (trackMode === 'custom') {
        const branch = next.track.trim()
        if (!branch || branch.toLowerCase() === 'release') {
          setError('Custom branch name is required')
          setForm(next)
          return
        }
        track = branch
      }
      download = normalizeDownload(next.download, track)
    }

    setError(null)
    if (editsSourceCatalog && originalCsv.current !== modsCsv) {
      setError('mods.csv changed. Reopen the editor to review the latest data.')
      return
    }
    setSaving(true)
    try {
      await onSave({
        ...next,
        url,
        readme,
        game: joinGameTokens(collapseGameTokens(splitGameTokens(next.game))),
        codename: code,
        track,
        download,
        sizeBytes:
          next.sizeBytes != null && Number.isFinite(next.sizeBytes)
            ? Math.floor(next.sizeBytes)
            : null,
      })
    } catch (error) {
      setError(String(error))
    } finally {
      setSaving(false)
    }
  }

  const categoryOptions = withEmptyOption(facetOptions.categories, '—')
  const typeOptions = withEmptyOption(facetOptions.types, '—')
  const stabilityOptions = withEmptyOption(facetOptions.stabilities, 'Released')
  const games = selectedGameTokens(form.game)
  const showRepositorySource = supportsRepositoryTracking(form.url)
  const customBranch = form.track
  const downloadValue =
    trackMode === 'release' ? normalizeDownload(form.download, '') : ''

  return (
    <div
      className="confirm-dialog-backdrop"
      role="presentation"
      {...backdrop}
    >
      <div
        className="mod-editor-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(ev) => ev.stopPropagation()}
      >
        <div className="confirm-dialog-header mod-editor-header">
          <h2 id={titleId}>{mode === 'create' ? 'Add mod' : 'Edit mod'}</h2>
        </div>
        <form className="mod-editor-form" onSubmit={(e) => void handleSubmit(e)}>
          <OutlinedTextField
            className="mod-editor-span-2"
            label="URL"
            type="url"
            value={form.url}
            onChange={(v) => setField('url', v)}
            onBlur={() => void onUrlBlur()}
            required
            autoFocus
            placeholder="https://…"
            spellCheck={false}
            autoComplete="off"
          />
          <OutlinedTextField
            className="mod-editor-span-2"
            label="Readme"
            type="url"
            value={form.readme}
            onChange={(v) => setField('readme', v)}
            onBlur={onReadmeBlur}
            placeholder="https://…"
            spellCheck={false}
            autoComplete="off"
          />
          <OutlinedTextField
            label="Name"
            value={form.name}
            onChange={(v) => setField('name', v)}
            placeholder={scraping ? 'Looking up…' : undefined}
          />
          <OutlinedTextField
            label="Abbreviation"
            value={form.abbreviation}
            onChange={(v) => setField('abbreviation', v)}
          />
          <OutlinedTextField
            label="Author"
            value={form.author}
            onChange={(v) => setField('author', v)}
          />
          <OutlinedSelect
            className="outlined-field-wide"
            label="Stability"
            value={form.stability}
            options={stabilityOptions}
            emptyLabel="Released"
            open={openSelect === 'stability'}
            onOpenChange={(o) => setOpenSelect(o ? 'stability' : null)}
            onChange={(v) => setField('stability', v)}
          />
          <OutlinedSelect
            className="outlined-field-wide"
            label="Category"
            value={form.category}
            options={categoryOptions}
            emptyLabel="—"
            open={openSelect === 'category'}
            onOpenChange={(o) => setOpenSelect(o ? 'category' : null)}
            onChange={(v) => setField('category', v)}
          />
          <OutlinedSelect
            className="outlined-field-wide"
            label="Type"
            value={form.type}
            options={typeOptions}
            emptyLabel="—"
            open={openSelect === 'type'}
            onOpenChange={(o) => setOpenSelect(o ? 'type' : null)}
            onChange={(v) => setField('type', v)}
          />
          {showRepositorySource ? (
            <div className="mod-editor-repository-flags mod-editor-span-2">
              <OutlinedSelect
                className="mod-editor-source-select"
                label="Track"
                value={trackMode}
                options={TRACK_MODE_OPTIONS}
                emptyLabel="Release"
                open={openSelect === 'track'}
                onOpenChange={(o) => setOpenSelect(o ? 'track' : null)}
                onChange={(v) => setTrackMode(v as TrackMode)}
              />
              {trackMode === 'custom' ? (
                <OutlinedTextField
                  className="mod-editor-branch-field"
                  label="Branch"
                  value={customBranch}
                  onChange={setCustomBranch}
                  placeholder="branch-name"
                  spellCheck={false}
                  autoComplete="off"
                />
              ) : null}
              <OutlinedSelect
                className="mod-editor-source-select"
                label="Download"
                value={downloadValue}
                options={DOWNLOAD_OPTIONS}
                emptyLabel="Zipball"
                disabled={trackMode !== 'release'}
                open={openSelect === 'download'}
                onOpenChange={(o) => setOpenSelect(o ? 'download' : null)}
                onChange={setDownloadMode}
              />
            </div>
          ) : null}
          <fieldset className="mod-editor-check-group mod-editor-span-2">
            <legend id={gameFieldId}>Game</legend>
            <div
              className="mod-editor-check-row mod-editor-game-row"
              role="group"
              aria-labelledby={gameFieldId}
            >
              {GAME_FORM_TOKENS.map((token) => (
                <label key={token} className="mod-editor-check">
                  <input
                    type="checkbox"
                    checked={games.has(token)}
                    onChange={(e) => toggleGameToken(token, e.target.checked)}
                  />
                  {token}
                </label>
              ))}
            </div>
          </fieldset>
          {error ? <p className="mod-editor-error">{error}</p> : null}
          <div className="confirm-dialog-actions">
            <button type="button" className="btn secondary" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="btn" disabled={scraping || saving}>
              {mode === 'create' ? 'Add' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

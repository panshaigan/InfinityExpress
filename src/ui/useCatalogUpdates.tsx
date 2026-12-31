import { useEffect, useMemo, useRef, useState } from 'react'
import {
  applyCatalog, catalogChanges, checkCatalog, compatible, readCache, syncEnabled,
  type CatalogCache,
} from '../lib/catalogSync'

export function useCatalogUpdates(blocked: boolean, flush: () => Promise<void>) {
  const [cache, setCache] = useState<CatalogCache>(() => syncEnabled ? readCache() : {})
  const [checking, setChecking] = useState(false)
  const [applying, setApplying] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const busy = useRef(false)
  const { pending, syncedAt } = cache
  const changes = useMemo(() => pending && compatible(pending) ? catalogChanges(pending) : null, [pending])

  async function check(manual: boolean) {
    if (busy.current || dialog.current?.open) return
    busy.current = true
    setChecking(true)
    setMessage('')
    setError('')
    try {
      const result = await checkCatalog()
      setCache(result)
      if (manual) {
        if (result.pending) dialog.current?.showModal()
        else setMessage('Catalog is up to date.')
      }
    } catch (reason) {
      if (manual) setMessage('Catalog check failed. ' + String(reason))
    } finally {
      busy.current = false
      setChecking(false)
    }
  }

  useEffect(() => {
    if (!syncEnabled) return
    void check(false)
    const timer = window.setInterval(() => void check(false), 24 * 60 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [])

  async function apply() {
    if (!pending || blocked || busy.current) return
    busy.current = true
    setApplying(true)
    setError('')
    try {
      await flush()
      await applyCatalog(pending)
      window.location.reload()
    } catch (reason) {
      setError('Could not update the catalog. ' + String(reason))
      setApplying(false)
      busy.current = false
    }
  }

  if (!syncEnabled) return {}
  return {
    settings: <div>
      <button type="button" className="btn" disabled={checking || applying} onClick={() => void check(true)}>
        {checking ? 'Checking catalog…' : 'Check for catalog updates'}
      </button>
      <span role="status"> {message}</span>
    </div>,
    notice: <>
      {pending && <button type="button" className="catalog-notice" disabled={checking || applying}
        onClick={() => dialog.current?.showModal()}>
        Catalog update available · Review changes
      </button>}
      <dialog ref={dialog} className="catalog-review" aria-labelledby="catalog-review-title"
        onCancel={event => { if (applying) event.preventDefault() }}
        onKeyDown={event => event.stopPropagation()}>
        <h2 id="catalog-review-title">Catalog update</h2>
        {pending && <>
          <p>Last sync · {syncedAt ? new Date(syncedAt).toLocaleString() : 'Bundled catalog'}</p>
          <p>Available · {new Date(pending.date).toLocaleString()} · {pending.sha.slice(0, 8)}</p>
          {changes ? <>
            <table>
              <thead><tr><th>Catalog</th><th>Added</th><th>Modified</th><th>Removed</th></tr></thead>
              <tbody>{Object.entries(changes).map(([name, counts]) =>
                <tr key={name}><th scope="row">{name}</th><td>{counts.added}</td>
                  <td>{counts.modified}</td><td>{counts.removed}</td></tr>)}</tbody>
            </table>
            <p>InfinityExpress will save your session and reload. Projects refresh when opened.
              Older mods will be marked for update. No mod files will be downloaded.</p>
            {blocked && <p>Wait for the current operation to finish.</p>}
          </> : <p>Update InfinityExpress first. This catalog requires version {pending.minimumAppVersion} or later
            and catalog format {pending.schemaVersion}.</p>}
        </>}
        {error && <p role="alert">{error}</p>}
        <div className="confirm-dialog-actions">
          <button type="button" className="btn" disabled={applying} onClick={() => dialog.current?.close()}>Later</button>
          {changes && <button type="button" className="btn primary" disabled={blocked || applying || checking}
            onClick={() => void apply()}>{applying ? 'Saving…' : 'Update catalog'}</button>}
        </div>
      </dialog>
    </>,
  }
}

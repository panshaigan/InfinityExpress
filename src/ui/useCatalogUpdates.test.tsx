import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { mountReact } from '../test/react'
import { useCatalogUpdates } from './useCatalogUpdates'
import { applyCatalog, checkCatalog } from '../lib/catalogSync'

vi.mock('../lib/catalogSync', () => ({
  syncEnabled: true,
  readCache: () => ({ pending: { date: '2026-01-01', sha: '12345678' } }),
  checkCatalog: vi.fn().mockRejectedValue(Error('offline')),
  applyCatalog: vi.fn().mockRejectedValue(Error('disk full')),
  compatible: () => true,
  catalogChanges: () => ({ Mods: { added: 1, removed: 2, modified: 3 } }),
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps the offer after Later, offline checks and failed activation, and blocks busy updates', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const ui = mountReact()
  const flush = vi.fn().mockResolvedValue(undefined)
  function View({ busy }: { busy: boolean }) {
    const { notice, settings } = useCatalogUpdates(busy, flush)
    return <>{notice}{settings}</>
  }
  try {
    ui.render(<View busy />)
    await act(async () => {})
    const dialog = ui.container.querySelector('dialog')!
    dialog.showModal = () => { dialog.open = true }
    dialog.close = () => { dialog.open = false }
    const notice = () => ui.button('Catalog update available · Review changes')
    await ui.click(notice())
    expect(dialog.open).toBe(true)
    expect(ui.button('Update catalog').disabled).toBe(true)
    await ui.click(ui.button('Later'))
    expect(dialog.open).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(86400000) })
    expect(checkCatalog).toHaveBeenCalledTimes(2)
    ui.render(<View busy={false} />)
    await ui.click(ui.button('Check for catalog updates'))
    expect(ui.container.textContent).toContain('offline')
    await ui.click(notice())
    await ui.click(ui.button('Update catalog'))
    expect(flush).toHaveBeenCalledOnce()
    expect(applyCatalog).toHaveBeenCalledOnce()
    expect(dialog.textContent).toContain('disk full')
    expect(notice().disabled).toBe(false)
  } finally {
    ui.unmount()
  }
})

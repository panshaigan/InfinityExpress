import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { mountReact } from '../../test/react'
import { deriveInstallLock } from '../../lib/install/installLock'
import { modsByCodename } from '../../lib/catalogSources'
import { workingModsFromStore } from '../../lib/mods/userCatalog'
import { readDeveloperMode } from '../../lib/ui/developerMode'
import { parseInstallSequence } from '../../lib/xml/parseInstallSequence'
import { AboutDialog } from '../AboutDialog'
import { DeveloperModeProvider } from '../developerModeContext'
import { ToastProvider } from '../toasts/toastContext'
import { ModsStation } from './ModsStation'

it('shows catalog actions only while the shaigan toggle is on', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  localStorage.clear()
  const ui = mountReact()
  const noop = () => {}
  const mods = workingModsFromStore(null, modsByCodename).slice(0, 1)
  const toggle = async () => {
    await act(async () => {
      document.querySelector('.about-author-secret')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, ctrlKey: true }),
      )
    })
  }
  const actions = () => [...ui.container.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Add mod"], [aria-label="Remove from catalog"]',
  )]
  try {
    ui.render(
      <ToastProvider>
        <DeveloperModeProvider>
          <AboutDialog open onClose={noop} onBeforeInstallUpdate={async () => {}} />
          <ModsStation
            model={parseInstallSequence('<installSequence/>').model}
            selectedIds={new Set()} mods={mods} neededCodenames={[]}
            journey={null} routeComplete={false} visible
            detailCollapsed={false} detailWidth={350}
            onDetailWidthChange={noop} onToggleDetailCollapsed={noop}
            onAddMod={noop} onEditMod={noop} onDeleteMods={noop}
            onSetDiskStatus={noop} onApplyAcquireSuccess={noop}
            onRefreshDiskStatus={async () => {}}
            onRemoveFromDisk={async () => ({ removed: [], errors: [] })}
            onOpenSettings={noop} onOpenComponentBrowser={noop}
            installLock={deriveInstallLock(null)}
          />
        </DeveloperModeProvider>
      </ToastProvider>,
    )
    const row = ui.container.querySelector<HTMLElement>('tbody tr')!
    row.scrollIntoView = noop
    await ui.click(row)
    await ui.click(ui.container.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!)
    expect(actions()).toHaveLength(0)
    await toggle()
    expect(readDeveloperMode()).toBe(true)
    expect(actions()).toHaveLength(3)
    expect(actions().every(button => !button.disabled)).toBe(true)
    await toggle()
    expect(readDeveloperMode()).toBe(false)
    expect(actions()).toHaveLength(0)
  } finally {
    ui.unmount()
    localStorage.clear()
    vi.unstubAllGlobals()
  }
})

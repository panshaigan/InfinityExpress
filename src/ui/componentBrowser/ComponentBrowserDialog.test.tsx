import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { mountReact } from '../../test/react'
import { ComponentBrowserDialog } from './ComponentBrowserDialog'

vi.mock('../../lib/desktop/modFs', () => ({
  listSubdirNames: async () => ['example'],
}))
vi.mock('../../lib/desktop/weiduInstall', () => ({
  discoverModTp2Candidates: async () => [{ relativePath: 'example.tp2', weiduId: 'example' }],
  listModWeiduLanguages: async () => [{ index: 0, name: 'English' }],
  listModWeiduComponents: async () => [
    { index: 0, number: 10, name: 'Option 10', label: ['first'], group: ['Z'], subgroup: 'Option' },
    { index: 1, number: 2, name: 'Option 2', label: ['second'], group: ['A'], subgroup: 'Option' },
    { index: 2, number: 1, name: 'Add-on', label: [], group: ['M'], conditions: ['Game: EET'] },
  ],
}))
vi.mock('../../lib/ui/appDirPrefs', () => ({
  readAppDirPaths: () => ({ modsDownloadDir: '/data/mods' }),
}))
vi.mock('../../lib/ui/weiduPrefs', () => ({
  readWeiduPath: () => '/weidu',
}))
vi.mock('../toasts/toastContext', () => ({
  useToast: () => ({ pushToast: vi.fn() }),
}))

afterEach(() => vi.unstubAllGlobals())

it('sorts filtered rows while keeping bulk selection and copied XML in WeiDU order', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }))
  const ui = mountReact()

  try {
    await act(async () => {
      ui.render(
        <ComponentBrowserDialog
          open
          mods={[]}
          existingComponentIds={new Set()}
          packageValues={[]}
          conditionOptions={[]}
          initialTarget={{ modId: 'example' }}
          onClose={vi.fn()}
        />,
      )
    })

    const rowNumbers = () =>
      [...ui.container.querySelectorAll('tbody .component-browser-number')].map((cell) => cell.textContent)
    const [number, name, label, group] = ui.container.querySelectorAll<HTMLButtonElement>('thead button')
    expect(rowNumbers()).toEqual(['10', '2', '1'])
    await ui.click(number)
    expect(rowNumbers()).toEqual(['1', '2', '10'])
    expect(number.closest('th')?.getAttribute('aria-sort')).toBe('ascending')
    await ui.click(number)
    expect(rowNumbers()).toEqual(['10', '2', '1'])
    expect(number.closest('th')?.getAttribute('aria-sort')).toBe('descending')
    await ui.click(number)
    expect(ui.container.querySelector('[aria-sort]')).toBeNull()

    await ui.click(label)
    expect(rowNumbers()).toEqual(['1', '10', '2'])
    await ui.click(group)
    expect(rowNumbers()).toEqual(['2', '1', '10'])
    await ui.click(name)
    expect(rowNumbers()).toEqual(['1', '2', '10'])

    const filter = ui.container.querySelector<HTMLInputElement>('input[placeholder^="Number, name"]')!
    const filterId = filter.id.replaceAll(':', '\\:')
    await ui.input(filterId, 'eet')
    expect(rowNumbers()).toEqual(['1'])
    expect(ui.container.querySelector('tbody')?.textContent).toContain('Game: EET')
    await ui.input(filterId, 'option')
    expect(rowNumbers()).toEqual(['2', '10'])
    await ui.click(ui.container.querySelector<HTMLInputElement>('thead input')!)
    expect(ui.container.querySelector('tbody input:checked')?.getAttribute('aria-label'))
      .toBe('Choose alternative 10: Option 10')

    await ui.input(filterId, '')
    await ui.click(ui.container.querySelector<HTMLInputElement>('thead input')!)
    await ui.click(ui.button('Copy separate (2)'))
    expect(writeText.mock.calls[0][0].match(/id="[^"]+"/g)).toEqual(['id="first"', 'id="example:1"'])
  } finally {
    ui.unmount()
  }
})

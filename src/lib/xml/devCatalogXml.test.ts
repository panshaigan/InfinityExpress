import { expect, it } from 'vitest'
import { removeModComponents } from '../../../devCatalogXml'
import xml from '../../data/InstallSequence.xml?raw'

it('removes direct and inherited components while preserving overrides and surrounding XML', () => {
  const source = '\uFEFF<?xml version="1.0"?>\r\n<installSequence>\r\n  <base>\r\n'
    + '    <mod id="OTHER"><component id="direct" modid="a&amp;b"/></mod>\r\n'
    + '    <mod id="A&amp;B">\r\n'
    + '      <!-- keep this comment -->\r\n'
    + '      <group><component id="inherited"/></group>\r\n'
    + '      <component id="keep" modId="other"/>\r\n'
    + '    </mod>\r\n'
    + '    <component id="A&amp;B" />\r\n'
    + '  </base>\r\n</installSequence>\r\n'
  expect(removeModComponents(source, ['a&b'])).toBe(
    source.replace('    <mod id="OTHER"><component id="direct" modid="a&amp;b"/></mod>\r\n', '')
      .replace('      <group><component id="inherited"/></group>\r\n', '')
      .replace('    <component id="A&amp;B" />\r\n', ''),
  )
})

it('removes components from the curated sequence and rejects malformed XML', () => {
  const updated = removeModComponents(xml, ['EEex', 'IE-Snippets'])
  expect(updated).not.toContain('id="EEex:0"')
  expect(updated).not.toContain('modId="IE-Snippets"')
  expect(updated).toContain('id="EET:0"')
  expect(removeModComponents(updated, ['EEex', 'IE-Snippets'])).toBe(updated)
  expect(() => removeModComponents('<installSequence><base></installSequence>', ['EEex'])).toThrow()
})

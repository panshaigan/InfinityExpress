import { expect, it } from 'vitest'
import { parseInstallSequence } from '../xml/parseInstallSequence'
import { alternativesLabel } from './treeAncestry'

it('shows enclosing alternatives labels in tree order and skips unnamed groups', () => {
  const { model } = parseInstallSequence(`<installSequence><base>
    <component id="demo:0" />
    <alternatives label="Rules">
      <component id="demo:1" />
      <group label="Custom">
        <alternatives label=" ">
          <alternatives label="Difficulty">
            <component id="demo:2" />
          </alternatives>
        </alternatives>
      </group>
    </alternatives>
  </base></installSequence>`)

  expect(model.componentsInOrder.map(node => alternativesLabel(model, node)))
    .toEqual(['', 'Rules', 'Rules › Difficulty'])
})

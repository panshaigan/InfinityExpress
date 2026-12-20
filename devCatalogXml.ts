import { SaxesParser } from 'saxes'

interface Removal {
  start: number
  end: number
}

export function removeModComponents(xml: string, codenames: Iterable<string>): string {
  const deleted = new Set([...codenames].map(code => code.trim().toLowerCase()))
  const parser = new SaxesParser()
  const stack: { start: number; contentStart: number; modId?: string; firstRemoval: number }[] = []
  const removals: Removal[] = []
  let start = 0

  parser.on('opentagstart', () => {
    start = xml.lastIndexOf('<', parser.position - 1)
  })
  parser.on('opentag', tag => {
    if (!stack.length && tag.name !== 'installSequence') {
      throw new Error('Expected an <installSequence> root.')
    }
    const explicit = tag.attributes.modId ?? tag.attributes.modid
    stack.push({
      start,
      contentStart: parser.position,
      modId: tag.name === 'mod' ? tag.attributes.id ?? explicit : stack.at(-1)?.modId,
      firstRemoval: removals.length,
    })
  })
  parser.on('closetag', tag => {
    const element = stack.pop()!
    const explicit = tag.attributes.modId ?? tag.attributes.modid
    const owner = (explicit || element.modId)?.trim() || tag.attributes.id?.trim()
    const matches = tag.name === 'component' && owner && deleted.has(owner.toLowerCase())
    const children = removals.slice(element.firstRemoval)
    // Prune newly empty groups while keeping stations, comments and surviving overrides.
    let cursor = element.contentStart
    const closingStart = xml.lastIndexOf('<', parser.position - 1)
    const emptied = stack.length > 1 && children.length > 0 && children.every(child => {
      const blank = !xml.slice(cursor, child.start).trim()
      cursor = child.end
      return blank
    }) && !xml.slice(cursor, closingStart).trim()
    if (matches || emptied) {
      removals.splice(element.firstRemoval, children.length, { start: element.start, end: parser.position })
    }
  })
  parser.write(xml).close()

  let result = ''
  let cursor = 0
  for (const { start, end } of removals) {
    const lineStart = xml.lastIndexOf('\n', start - 1) + 1
    const newline = xml.indexOf('\n', end)
    const wholeLine = lineStart >= cursor && !xml.slice(lineStart, start).trim()
      && !xml.slice(end, newline < 0 ? xml.length : newline).trim()
    result += xml.slice(cursor, wholeLine ? lineStart : start)
    cursor = wholeLine ? (newline < 0 ? xml.length : newline + 1) : end
  }
  return result + xml.slice(cursor)
}

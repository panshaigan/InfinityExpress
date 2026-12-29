import type { WeiduComponentInfo } from '../install/types'

// Keep strings opaque so commented-out flags and embedded scripts cannot add requirements.
function tokenize(source: string) {
  const tokens: { text: string; newLine: boolean }[] = []
  const pattern = /\/\/[^\r\n]*|\/\*|~~~~~[\s\S]*?~~~~~|~[^~]*~|"[^"]*"|%[^%\r\n]*%|[\w@#-]+|&&|\|\||!=|==|>=|<=|[^\s]/g
  let end = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source))) {
    const text = match[0]
    if (text.startsWith('//')) continue
    if (text === '/*') {
      const markers = /\/\*|\*\//g
      markers.lastIndex = match.index + 2
      let depth = 1
      while (depth) {
        const marker = markers.exec(source)
        if (!marker) return []
        depth += marker[0] === '/*' ? 1 : -1
      }
      pattern.lastIndex = markers.lastIndex
      continue
    }
    tokens.push({ text, newLine: /[\r\n]/.test(source.slice(end, match.index)) })
    end = match.index + text.length
  }
  return tokens
}

const flag = /^(BEGIN|DESIGNATED|LABEL|GROUP|(?:FORCED_)?SUBCOMPONENT|REQUIRE_PREDICATE|REQUIRE_COMPONENT|FORBID_COMPONENT|INSTALL_BY_DEFAULT|DEPRECATED|NO_LOG_RECORD)$/i
const stringToken = /^(?:[~"%]|[@#]-?\d+)/
const unquote = (text: string) => text.replace(/^([~"%])([\s\S]*)\1$/, '$2')

function continuesPredicate(previous: string, current: string, penultimate: string) {
  const operator = /^(AND|OR|&&|\|\|)$/i
  return operator.test(current) || operator.test(previous) ||
    /^(NOT|!|GAME_IS|ENGINE_IS|MOD_IS_INSTALLED|FILE_EXISTS|FILE_EXISTS_IN_GAME)$/i.test(previous) ||
    /^MOD_IS_INSTALLED$/i.test(penultimate)
}

/** Source hints only. Never infer new components or evaluate predicates against a game. */
export function withTp2Conditions(components: WeiduComponentInfo[], source: string | null) {
  if (!source) return components
  const tokens = tokenize(source)
  const blocks: { number?: number; deprecated?: boolean; conditions: string[] }[] = []
  const at = (i: number) => tokens[i]?.text ?? ''
  for (let i = 0; i < tokens.length; i++) {
    const key = at(i).toUpperCase()
    if (key === 'BEGIN' && stringToken.test(at(i + 1))) {
      blocks.push({ conditions: [] })
      continue
    }
    const block = blocks.at(-1)
    if (!block) continue
    if (key === 'DEPRECATED') block.deprecated = true
    if (key === 'DESIGNATED') block.number = Number(unquote(at(i + 1)))
    if (key === 'REQUIRE_COMPONENT' || key === 'FORBID_COMPONENT') {
      const action = key === 'REQUIRE_COMPONENT' ? 'Requires' : 'Forbids'
      block.conditions.push(action + ' ' + unquote(at(i + 1)) + ' #' + unquote(at(i + 2)))
      continue
    }
    const group = /^(GROUP|(?:FORCED_)?SUBCOMPONENT)$/.test(key)
    if (group && at(i + 2).toUpperCase() !== 'IF') continue
    if (!group && key !== 'REQUIRE_PREDICATE') continue

    const start = i + (group ? 3 : 1)
    let depth = 0
    let j = start
    for (; j < tokens.length; j++) {
      if (j > start && !depth) {
        if (flag.test(at(j))) break
        if (tokens[j].newLine && !continuesPredicate(at(j - 1), at(j), at(j - 2))) break
      }
      if (at(j) === '(') depth++
      if (at(j) === ')') depth--
    }
    const expr = tokens.slice(start, j).map((token) => token.text)
    // Drop a recognizable failure message, keeping ambiguous operands verbatim.
    const last = expr.at(-1) ?? ''
    const before = expr.at(-2) ?? ''
    if (!group && stringToken.test(last) &&
      (/^[@#]/.test(last) || before === ')' || /^\d+$/.test(before) ||
        (stringToken.test(before) && !/^MOD_IS_INSTALLED$/i.test(expr.at(-3) ?? '')))) {
      expr.pop()
    }
    if (!expr.length) continue
    const predicate = expr.join(' ').replace(/\( /g, '(').replace(/ \)/g, ')')
    const simple = predicate.match(/^(?:(?:!|NOT)\s*)?\(?\s*(GAME_IS|ENGINE_IS)\s+(?:([~"%])([\w\s]+)\2|(\w+))\s*\)?$/i)
    let hint = predicate
    if (simple) {
      const kind = simple[1].toUpperCase() === 'GAME_IS' ? 'Game' : 'Engine'
      const excluded = /^(?:!|NOT)/i.test(predicate)
      const values = (simple[3] ?? simple[4]).trim().toUpperCase().split(/\s+/)
      hint = kind + (excluded ? ' excluded: ' : ': ') + values.join(', ')
    }
    block.conditions.push((group ? key + ' IF ' : '') + hint)
  }
  // WeiDU omits deprecated components but keeps their positions in the source index.
  // Only trust implicit numbers when the full source span and explicit anchors agree.
  const aligned = blocks.filter((block) => !block.deprecated).length === components.length
    && components.every(({ index, number }) => {
      const block = blocks[index]
      return block && !block.deprecated && (block.number === undefined || block.number === number)
    })
  return components.map((component) => {
    const block = blocks[component.index]
    if (!block || block.deprecated || (!aligned && block.number !== component.number)) return component
    return { ...component, conditions: block.conditions }
  })
}

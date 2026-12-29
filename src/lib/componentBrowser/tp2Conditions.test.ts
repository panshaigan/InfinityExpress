import { expect, it } from 'vitest'
import { withTp2Conditions } from './tp2Conditions'

const rows = [
  { index: 0, number: 10, name: 'Core', label: [] },
  { index: 1, number: 30, name: 'Extra', label: [] },
]

it('matches translated and literal components by WeiDU index and validates their numbers', () => {
  const result = withTp2Conditions([...rows].reverse(), `
    /* BEGIN @10 /* nested */ REQUIRE_COMPONENT ~old~ 2 @1 */
    BEGIN @1 DESIGNATED 10
    require_predicate GAME_IS ~bgee bg2ee eet~ @2 // FORBID_COMPONENT ~foo~ 1 @3
    REQUIRE_PREDICATE (ENGINE_IS "bgee") ~EE only~
    ACTION_IF GAME_IS ~eet~ BEGIN
      PRINT ~BEGIN @1 REQUIRE_PREDICATE GAME_IS "bg2"~
    END
    BEGIN ~Second~ DESIGNATED 30
    REQUIRE_COMPONENT ~setup-core.tp2~ 10 @3
    FORBID_COMPONENT "old.tp2" ~0~ @4
    REQUIRE_PREDICATE (GAME_IS ~eet~ OR
      NOT MOD_IS_INSTALLED ~other.tp2~ 2) @5
  `)
  expect(result[1].conditions).toEqual(['Game: BGEE, BG2EE, EET', 'Engine: BGEE'])
  expect(result[0].conditions).toEqual([
    'Requires setup-core.tp2 #10', 'Forbids old.tp2 #0',
    '(GAME_IS ~eet~ OR NOT MOD_IS_INSTALLED ~other.tp2~ 2)',
  ])
})

it('matches sparse WeiDU indices across deprecated Stratagems components', () => {
  const listing = [rows[0], { ...rows[1], index: 2 }]
  const result = withTp2Conditions(listing, `
    BEGIN @1 DESIGNATED 10
    REQUIRE_PREDICATE !GAME_IS ~iwdee~ @1098
    BEGIN @2 DESIGNATED 20 GROUP @4 DEPRECATED @50013
    BEGIN @3 DESIGNATED 30
    REQUIRE_PREDICATE GAME_IS iwdee @1099
    BEGIN @4 DEPRECATED @50013
  `)
  expect(result[0].conditions).toEqual(['Game excluded: IWDEE'])
  expect(result[1].conditions).toEqual(['Game: IWDEE'])
})

it('retains independently verified rows when another designated number differs', () => {
  const result = withTp2Conditions(rows, 'BEGIN @1 DESIGNATED 10 BEGIN @2 DESIGNATED 20')
  expect(result[0].conditions).toEqual([])
  expect(result[1].conditions).toBeUndefined()
})

it('keeps multiline operands and does not treat action checks as conditions', () => {
  const result = withTp2Conditions(rows, `
    BEGIN @1
    REQUIRE_PREDICATE NOT MOD_IS_INSTALLED
      ~core.tp2~
      ~10~
      @3
    BEGIN @2
    ACTION_IF GAME_IS ~eet~ BEGIN PRINT @4 END
  `)
  expect(result[0].conditions).toEqual(['NOT MOD_IS_INSTALLED ~core.tp2~ ~10~'])
  expect(result[1].conditions).toEqual([])
})

it('distinguishes no detected conditions from unavailable source', () => {
  expect(withTp2Conditions(rows, 'BEGIN @1 BEGIN @2')[0].conditions).toEqual([])
  for (const source of [null, 'BEGIN @1', 'BEGIN @1 DESIGNATED 20 BEGIN @2']) {
    expect(withTp2Conditions(rows, source)).toEqual(rows)
  }
})

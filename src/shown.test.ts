import { rmSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { ruleKey } from "./shown.ts"
import { freeze } from "./batch.ts"
import { frozenDir } from "./frozen.ts"
import { encodePng } from "./png.ts"
import type { Card } from "./types.ts"

const image = encodePng({ width: 1, height: 1, rgba: new Uint8Array([0, 0, 0, 255]) })

const base: Card = {
  job: "A button that saves the form",
  context: "On a light page",
  rules: [
    { id: "r1", rule: "Is the label readable?" },
    { id: "r2", rule: "Is it clear?", when: "there is text" },
    { id: "r3", rule: "Is it small?", settledBy: "m" },
  ],
  measures: [{ id: "m", what: "width", max: 10, unit: "px" }],
}

const shownTo = (card: Card, id: string): string => {
  const dir = frozenDir("shown")
  try {
    const rule = card.rules.find((each) => each.id === id)
    if (rule === undefined) return "no such rule"
    const frozen = freeze(dir, { pictures: [{ unit: { id: "u" }, card, digest: `sha256:${"0".repeat(64)}`, image, rules: [rule] }] })
    return `${frozen.batch.brief}\n${JSON.stringify(frozen.batch.asks)}`
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const keyOf = (card: Card, id: string): string => {
  const rule = card.rules.find((each) => each.id === id)
  return rule === undefined ? "no such rule" : ruleKey(card, rule)
}

type Change = readonly [string, (card: Card) => Card]

const rule = (card: Card, index: number, change: Record<string, unknown>): Card => ({
  ...card,
  rules: card.rules.map((each, at) => (at === index ? ({ ...each, ...change } as Card["rules"][number]) : each)),
})

const changes: readonly Change[] = [
  ["job", (card) => ({ ...card, job: "A button that deletes the account" })],
  ["context changed", (card) => ({ ...card, context: "On a dark page" })],
  ["context removed", ({ context: _context, ...card }) => card],
  ["rule words", (card) => rule(card, 0, { rule: "Is the label legible?" })],
  ["rule when", (card) => rule(card, 1, { when: "there is a label" })],
  ["rule when removed", (card) => ({ ...card, rules: card.rules.map(({ when: _when, ...each }) => each) })],
  ["rule when added", (card) => rule(card, 0, { when: "it has a label" })],
  ["rule settledBy", (card) => rule(card, 2, { settledBy: "n" })],
  ["measure limit", (card) => ({ ...card, measures: [{ id: "m", what: "width", max: 100, unit: "px" }] })],
  ["measure words", (card) => ({ ...card, measures: [{ id: "m", what: "the width", max: 10, unit: "pt" }] })],
  ["rules reordered", (card) => ({ ...card, rules: [...card.rules].reverse() })],
  ["another rule added", (card) => ({ ...card, rules: [...card.rules, { id: "r4", rule: "Is it aligned?" }] })],
  ["key order", (card) => ({ measures: card.measures, rules: card.rules.map((each) => Object.fromEntries(Object.entries(each).reverse()) as Card["rules"][number]), ...(card.context === undefined ? {} : { context: card.context }), job: card.job })],
  ["whitespace in job and context", (card) => ({ ...card, job: `  ${card.job.replaceAll(" ", "\n  ")} `, context: `${card.context ?? ""}\t` })],
  ["whitespace in rule and when", (card) => rule(rule(card, 0, { rule: "Is the label\n readable? " }), 1, { when: " there  is text" })],
]

describe("what a judge is shown for a rule is what keys its answer", () => {
  it("asks again whenever a card change changes what the judge is shown, and only then", () => {
    for (const [name, change] of changes) {
      const card = change(base)
      for (const id of ["r1", "r2"]) {
        const shownChanged = shownTo(card, id) !== shownTo(base, id)
        const keyChanged = keyOf(card, id) !== keyOf(base, id)
        expect(keyChanged, `${name}, rule ${id}: the judge's brief ${shownChanged ? "changed" : "did not change"}`).toBe(shownChanged)
      }
    }
  })

  it("shows the judge the context, and not the order or spacing of the card", () => {
    const shown = (name: string): boolean => {
      const change = changes.find(([each]) => each === name)?.[1] as Change[1]
      return shownTo(change(base), "r1") !== shownTo(base, "r1") || shownTo(change(base), "r2") !== shownTo(base, "r2")
    }
    expect(shown("context changed")).toBe(true)
    expect(shown("job")).toBe(true)
    expect(shown("key order")).toBe(false)
    expect(shown("whitespace in job and context")).toBe(false)
    expect(shown("whitespace in rule and when")).toBe(false)
    expect(shown("rules reordered")).toBe(false)
    expect(shown("measure limit")).toBe(false)
  })
})

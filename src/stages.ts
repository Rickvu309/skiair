import { digest, type Digest } from "./digest.ts"
import { findingsOutside } from "./gold.ts"
import { findingOf } from "./card.ts"
import { outside } from "./measure.ts"
import { shownCard, shownFaults, shownRule } from "./shown.ts"
import type { Result } from "./run.ts"
import type { Card, Finding, Measure, Rule, Unit } from "./types.ts"

export type Stage = "draw" | "card" | "findings" | "measures"

export type Break = {
  readonly measure: string
  readonly problem?: "not measured" | "not a number" | "empty" | "not checked"
  readonly value?: number
  readonly index?: number
  readonly min?: number
  readonly max?: number
  readonly unit?: string
}

export type LookFailure = {
  readonly look: string
  readonly case?: string
  readonly error?: string
  readonly findings?: readonly Finding[]
  readonly breaks?: readonly Break[]
}

export type Cheap =
  | { readonly unit: Unit; readonly status: "no card"; readonly all: readonly Result[] }
  | {
      readonly unit: Unit
      readonly status: "failed"
      readonly stage: Stage
      readonly looks: readonly LookFailure[]
      readonly problems: readonly string[]
      readonly all: readonly Result[]
      readonly card?: Card
    }
  | {
      readonly unit: Unit
      readonly status: "ready"
      readonly all: readonly Result[]
      readonly card: Card
      readonly results: readonly Result[]
      readonly measures: readonly string[]
      readonly settled: readonly string[]
      readonly asks: readonly Rule[]
    }

const lookOf = (result: Result): { look: string; case?: string } => ({
  look: result.look,
  ...(result.case === undefined ? {} : { case: result.case }),
})

const limits = (measure: Measure): Omit<Break, "measure" | "value" | "index"> => ({
  ...(measure.min === undefined ? {} : { min: measure.min }),
  ...(measure.max === undefined ? {} : { max: measure.max }),
  ...(measure.unit === undefined ? {} : { unit: measure.unit }),
})

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)

export const breaksOf = (card: Card, result: Result): Break[] =>
  card.measures.flatMap((measure): Break[] => {
    const value: unknown = result.measures?.[measure.id]
    if (value === undefined) return [{ measure: measure.id, problem: "not measured", ...limits(measure) }]
    if (Array.isArray(value)) {
      if (value.length === 0 && (measure.min !== undefined || measure.max !== undefined)) return [{ measure: measure.id, problem: "empty", ...limits(measure) }]
      const wrong = value.flatMap((each: unknown, index) => (isNumber(each) ? [] : [{ measure: measure.id, problem: "not a number" as const, index, ...limits(measure) }]))
      if (wrong.length > 0) return wrong
    } else if (!isNumber(value)) return [{ measure: measure.id, problem: "not a number", ...limits(measure) }]
    const checked = value as number | readonly number[]
    return outside(measure, checked).map((index) => {
      const each = typeof checked === "number" ? checked : (checked[index] as number)
      return { measure: measure.id, value: each, ...(typeof checked === "number" ? {} : { index }), ...limits(measure) }
    })
  })

export type FindingRule = "gold" | "refuse" | "accepting"

const settling = (card: Card | undefined): Set<string> =>
  new Set((card?.rules ?? []).flatMap((rule) => (rule.settledBy === undefined ? [] : [findingOf(rule.settledBy)]).filter((code) => code !== undefined)))

const blocking = (result: Result, rule: FindingRule, settles: ReadonlySet<string>): readonly Finding[] =>
  rule === "refuse"
    ? result.findings
    : findingsOutside(result.findings, result.goldFindings).filter((finding) => rule === "gold" || settles.has(finding.code))

const uncheckedOf = (card: Card, result: Result): Break[] =>
  [...new Set(card.rules.flatMap((rule) => (rule.settledBy === undefined ? [] : [findingOf(rule.settledBy)]).filter((code) => code !== undefined)))]
    .filter((code) => !(result.checked ?? []).includes(code))
    .map((code) => ({ measure: `finding:${code}`, problem: "not checked" }))

export const cheapStages = (unit: Unit, card: Card | undefined, results: readonly Result[], problems: readonly string[] = [], rule: FindingRule = "refuse"): Cheap => {
  const failed = (stage: Stage, looks: readonly LookFailure[], why: readonly string[] = []): Cheap => ({
    unit,
    status: "failed",
    stage,
    looks,
    problems: why,
    all: results,
    ...(card === undefined ? {} : { card }),
  })
  if (problems.length > 0) return failed("card", [], problems)
  const drawn = results.filter((result) => result.status !== "gone")
  const errors = drawn.filter((result) => result.status === "error")
  if (errors.length > 0) return failed("draw", errors.map((result) => ({ ...lookOf(result), error: result.error ?? "" })))
  const settles = settling(card)
  const found = drawn.map((result) => ({ ...lookOf(result), findings: blocking(result, rule, settles) })).filter((look) => look.findings.length > 0)
  if (found.length > 0) return failed("findings", found)
  if (card === undefined) return { unit, status: "no card", all: results }
  const broken = drawn.map((result) => ({ ...lookOf(result), breaks: [...breaksOf(card, result), ...uncheckedOf(card, result)] })).filter((look) => look.breaks.length > 0)
  if (broken.length > 0) return failed("measures", broken)
  return {
    unit,
    status: "ready",
    all: results,
    card,
    results: drawn,
    measures: card.measures.map((measure) => measure.id),
    settled: card.rules.filter((rule) => rule.settledBy !== undefined).map((rule) => rule.id),
    asks: card.rules.filter((rule) => rule.settledBy === undefined),
  }
}

const byId = <T extends { readonly id: string }>(items: readonly T[]): T[] => [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

export const cardDigest = (card: Card): Digest =>
  digest({
    ...shownCard(card),
    rules: byId(card.rules).map((rule) => ({ ...shownRule(rule), settledBy: rule.settledBy ?? null })),
    measures: byId(card.measures).map((measure) => ({ id: measure.id, min: measure.min ?? null, max: measure.max ?? null })),
    ...(card.faults === undefined || card.faults.length === 0 ? {} : { faults: shownFaults(card) }),
  })

const number = (value: number): string => String(Math.round(value * 1000) / 1000)

export const breakText = (each: Break): string => {
  const name = `${each.measure}${each.index === undefined ? "" : `[${String(each.index)}]`}`
  const range = [
    each.min === undefined ? undefined : `min ${number(each.min)}`,
    each.max === undefined ? undefined : `max ${number(each.max)}`,
  ]
    .filter((part) => part !== undefined)
    .join(", ")
  const unit = each.unit === undefined ? "" : ` ${each.unit}`
  if (each.problem === "not checked") {
    const code = each.measure.slice("finding:".length)
    return `${name} did not run: the drawing's checked does not list ${code}, so it cannot settle a rule; return checked: [${JSON.stringify(code)}] from draw when the project checks it, or ask judges the rule`
  }
  if (each.problem === "not measured") return `${name} not measured: the drawing's measures() returns no ${each.measure}; limit ${range}${unit}`
  if (each.problem === "empty") return `${name} is an empty list, so no value meets the limit ${range}${unit}; return the values, or drop the measure from the card`
  if (each.problem === "not a number" || each.value === undefined) return `${name} is not a number; measures() must return finite numbers, limit ${range}${unit}`
  const side = each.min !== undefined && each.value < each.min ? "below" : "above"
  return `${name} = ${number(each.value)}${unit}, ${side} the limit ${range}`
}

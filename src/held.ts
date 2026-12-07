import { SetupError } from "./config.ts"
import { digest } from "./digest.ts"
import type { Config, Rule } from "./types.ts"

export const defaultHeldShare = 0.2

export const heldShareOf = (config: Config, file: string): number => {
  const share = config.heldShare ?? defaultHeldShare
  if (typeof share !== "number" || !(share >= 0 && share < 1)) throw new SetupError(`${file}: heldShare must be a number from 0 up to, not including, 1`)
  return share
}

export const heldRules = (asks: readonly Rule[], share: number): Set<string> => {
  const count = Math.round(asks.length * share)
  const ranked = asks.map((rule) => ({ id: rule.id, key: digest(rule.id) })).sort((a, b) => a.key.localeCompare(b.key) || a.id.localeCompare(b.id))
  return new Set(ranked.slice(0, count).map((rule) => rule.id))
}

export const splitHeld = (asks: readonly Rule[], share: number): { shown: Rule[]; held: Rule[] } => {
  const held = heldRules(asks, share)
  return { shown: asks.filter((rule) => !held.has(rule.id)), held: asks.filter((rule) => held.has(rule.id)) }
}

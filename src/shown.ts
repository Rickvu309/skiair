import { digest, type Digest } from "./digest.ts"
import type { Card, Rule } from "./types.ts"

const line = (text: string): string => text.replace(/\s+/g, " ").trim()

export type ShownCard = { readonly job: string; readonly context: string | null }
export type ShownRule = { readonly id: string; readonly rule: string; readonly when: string | null }

export const shownCard = (card: Pick<Card, "job" | "context">): ShownCard => ({ job: line(card.job), context: card.context === undefined ? null : line(card.context) })

export const shownRule = (rule: Pick<Rule, "id" | "rule" | "when">): ShownRule => ({ id: rule.id, rule: line(rule.rule), when: rule.when === undefined ? null : line(rule.when) })

export const ruleKey = (card: Pick<Card, "job" | "context">, rule: Pick<Rule, "id" | "rule" | "when">): Digest => digest({ ...shownCard(card), ...shownRule(rule) })

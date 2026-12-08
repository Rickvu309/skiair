import type { Stored } from "./answers.ts"
import { legacyNote } from "./fault.ts"
import type { Judge } from "./types.ts"

export type PairState = "pass" | "provisional" | "no" | "unanswered"

export type Given = { readonly judge: string; readonly vendor: string; readonly answer?: Stored }

export const blocks = (answer: Pick<Stored, "answer" | "fault"> | undefined): boolean => answer?.answer === "no" && answer.fault !== undefined

export const noteOf = (answer: Pick<Stored, "answer" | "fault" | "note"> | undefined): string | undefined =>
  answer?.answer !== "no" || answer.fault !== undefined ? undefined : (answer.note ?? legacyNote)

export const fromBefore = (answer: Pick<Stored, "answer" | "fault" | "note"> | undefined): boolean => answer?.answer === "no" && answer.fault === undefined && answer.note === undefined

export const pairState = (given: readonly Given[], minVendors: number): PairState => {
  const answered = given.flatMap((each) => (each.answer === undefined ? [] : [{ ...each, answer: each.answer }]))
  if (answered.some((each) => blocks(each.answer))) return "no"
  if (answered.length < given.length) return "unanswered"
  return new Set(answered.map((each) => each.vendor)).size >= minVendors ? "pass" : "provisional"
}

export const failing = (state: PairState): boolean => state === "no" || state === "unanswered"

export const givenBy = (judges: readonly Judge[], answerOf: (judge: Judge) => Stored | undefined): Given[] =>
  judges.map((judge) => {
    const answer = answerOf(judge)
    return { judge: judge.id, vendor: judge.vendor, ...(answer === undefined ? {} : { answer }) }
  })

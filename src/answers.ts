import { SetupError } from "./config.ts"
import { readText, shownPath } from "./files.ts"
import { besideGold, updateBeside, type Held } from "./gold.ts"
import type { Digest } from "./digest.ts"
import type { Answer, Fault } from "./types.ts"

export type Stored = Omit<Answer, "fault"> & {
  readonly rule: string
  readonly at: string
  readonly round: number
  readonly vendor?: string
  readonly model?: string
  readonly fault?: Fault
  readonly note?: string
}
type Rules = Readonly<Record<string, Stored>>
type Looks = Readonly<Record<string, Rules>>
export type Book = { readonly unit: string; readonly round: number; readonly answers: Readonly<Record<string, Looks>> }

export const marker = "answers 1"

export const answersFile = (goldFile: string): string => besideGold(goldFile, "answers")

export const personId = (by: string): string => `person.${by.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "anonymous"}`

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

const digestShape = /^sha256:[0-9a-f]{64}$/
const allowed = new Set(["yes", "no", "n/a"])
const written = new Set(["rule", "answer", "evidence", "at", "round", "vendor", "model", "fault", "note"])

const faultShape = (value: unknown): boolean => {
  if (!isRecord(value) || typeof value["kind"] !== "string" || value["kind"] === "" || !isRecord(value["at"])) return false
  const at = Object.entries(value["at"])
  return Object.keys(value).length === 2 && at.length === 1 && ["layer", "text", "region"].includes(at[0]?.[0] ?? "") && typeof at[0]?.[1] === "string" && at[0][1] !== ""
}

const problemOf = (parsed: unknown, unit: string): string | undefined => {
  if (!isRecord(parsed)) return "it is not a JSON object"
  if (parsed["skiair"] !== marker) return `it has no "skiair": "${marker}" line, so skiair did not write it`
  if (parsed["unit"] !== unit) return `it holds the answers of ${JSON.stringify(parsed["unit"])}, not ${unit}`
  const round = parsed["round"]
  if (!Number.isInteger(round) || (round as number) < 0) return '"round" must be a whole number'
  const extra = Object.keys(parsed).filter((key) => !["skiair", "unit", "round", "answers"].includes(key))
  if (extra.length > 0) return `it has a key skiair does not write: ${extra[0] as string}`
  if (!isRecord(parsed["answers"])) return '"answers" must be an object'
  for (const [judge, looks] of Object.entries(parsed["answers"])) {
    if (!isRecord(looks)) return `the answers of ${judge} must be an object`
    for (const [look, rules] of Object.entries(looks)) {
      if (!digestShape.test(look) || !isRecord(rules)) return `${judge} holds ${JSON.stringify(look)}, which is not a picture digest`
      for (const [key, stored] of Object.entries(rules)) {
        const where = `${judge}'s answer ${key.slice(0, 19)} on ${look.slice(0, 19)}`
        if (!digestShape.test(key) || !isRecord(stored)) return `${where} is not an answer`
        if (typeof stored["rule"] !== "string" || stored["rule"] === "") return `${where} names no rule`
        if (typeof stored["answer"] !== "string" || !allowed.has(stored["answer"])) return `${where} is not yes, no or n/a`
        if (typeof stored["evidence"] !== "string" || stored["evidence"].trim().split(/\s+/).length < 5) return `${where} has evidence of fewer than five words`
        if (typeof stored["at"] !== "string") return `${where} has no date`
        const at = stored["round"]
        if (!Number.isInteger(at) || (at as number) < 0 || (at as number) > (round as number)) return `${where} has a round the file does not count`
        for (const name of ["vendor", "model"]) if (stored[name] !== undefined && (typeof stored[name] !== "string" || stored[name] === "")) return `${where} has a ${name} that is not text`
        if (stored["fault"] !== undefined && (stored["answer"] !== "no" || !faultShape(stored["fault"]))) return `${where} has a fault that is not a kind and a place on a no`
        if (stored["note"] !== undefined && (stored["answer"] !== "no" || typeof stored["note"] !== "string" || stored["note"] === "" || stored["fault"] !== undefined)) return `${where} has a note that is not the reason a no is a note`
        if (Object.keys(stored).some((name) => !written.has(name))) return `${where} has a key skiair does not write`
      }
    }
  }
  return undefined
}

const bookIn = (file: string, text: string | undefined, unit: string, root: string): Book => {
  if (text === undefined) return { unit, round: 0, answers: {} }
  const shown = shownPath(root, file) || file
  const fix = `restore it with \`git checkout -- ${shown}\`, or fix it`
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    const conflict = /^(<{7}|={7}|>{7})/m.test(text)
    throw new SetupError(
      conflict
        ? `${shown} holds a merge conflict; answers are keyed by judge, picture and rule, so keeping both sides loses nothing: keep every entry under "answers" from both sides and the larger "round", then run the command again`
        : `${shown} is not JSON; ${fix}, then run the command again`,
    )
  }
  const problem = problemOf(parsed, unit)
  if (problem !== undefined) throw new SetupError(`${shown} is not a skiair answer file: ${problem}; ${fix}, then run the command again`)
  const book = parsed as Book
  return { unit, round: book.round, answers: book.answers }
}

export const readBook = (goldFile: string, unit: string, root: string): Book => {
  const file = answersFile(goldFile)
  return bookIn(file, readText(root, file), unit, root)
}

export type Answerer = { readonly id: string; readonly vendor: string; readonly model?: string }

export const answeredBy = (stored: Stored, judge: Answerer): boolean => stored.vendor === judge.vendor && stored.model === judge.model

export const storedAnswer = (book: Book, judge: Answerer, look: Digest, rule: Digest): Stored | undefined => {
  const stored = book.answers[judge.id]?.[look]?.[rule]
  return stored !== undefined && answeredBy(stored, judge) ? stored : undefined
}

const sortedRecord = <T>(record: Readonly<Record<string, T>>, each: (value: T) => unknown): Record<string, unknown> =>
  Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, each(record[key] as T)]),
  )

export const bookText = (book: Book): string =>
  `${JSON.stringify(
    {
      skiair: marker,
      unit: book.unit,
      round: book.round,
      answers: sortedRecord(book.answers, (looks) =>
        sortedRecord(looks, (rules) => sortedRecord(rules, ({ rule, answer, evidence, at, round, vendor, model, fault, note }) => ({
          rule,
          answer,
          evidence,
          ...(fault === undefined ? {} : { fault: { kind: fault.kind, at: fault.at } }),
          ...(note === undefined ? {} : { note }),
          at,
          round,
          ...(vendor === undefined ? {} : { vendor }),
          ...(model === undefined ? {} : { model }),
        }))),
      ),
    },
    null,
    2,
  )}\n`

export type Fresh = { readonly judge: string; readonly look: Digest; readonly rule: Digest; readonly stored: Stored }

export type Keep = (judge: string, look: string, rule: string) => boolean

const merged = (book: Book, fresh: readonly Fresh[], keep?: Keep): Book => {
  const answers: Record<string, Record<string, Record<string, Stored>>> = {}
  for (const [judge, looks] of Object.entries(book.answers)) {
    for (const [look, rules] of Object.entries(looks)) {
      for (const [rule, stored] of Object.entries(rules)) {
        if (keep === undefined || keep(judge, look, rule)) ((answers[judge] ??= {})[look] ??= {})[rule] = stored
      }
    }
  }
  for (const { judge, look, rule, stored } of fresh) ((answers[judge] ??= {})[look] ??= {})[rule] = stored
  return { ...book, answers }
}

export const updateBook = (goldFile: string, unit: string, root: string, next: (book: Book) => Book | undefined, held?: Held): Book => {
  const file = answersFile(goldFile)
  let book: Book = { unit, round: 0, answers: {} }
  updateBeside(
    root,
    goldFile,
    file,
    (before) => {
      const old = bookIn(file, before, unit, root)
      const made = next(old)
      book = made ?? old
      return made === undefined ? undefined : bookText(made)
    },
    held,
  )
  return book
}

export const saveAnswers = (goldFile: string, unit: string, root: string, fresh: readonly Fresh[], keep?: Keep): Book =>
  updateBook(goldFile, unit, root, (book) => {
    const next = merged(book, fresh, keep)
    return bookText(next) === bookText(book) ? undefined : next
  })

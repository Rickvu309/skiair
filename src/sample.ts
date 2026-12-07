import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { answeredBy, personId, saveAnswers, type Stored } from "./answers.ts"
import { ruleKey } from "./shown.ts"
import { cachedImage } from "./cache.ts"
import { parseCard } from "./card.ts"
import { allUnits, columns, emit, type Context } from "./commands.ts"
import { SetupError } from "./config.ts"
import type { Digest } from "./digest.ts"
import { goldFile, today } from "./gold.ts"
import { judgesOf } from "./judging.ts"
import { seeded, shuffled } from "./rand.ts"
import { bookOf } from "./rounds.ts"
import { selectUnits } from "./select.ts"
import type { Card, Rule, Unit } from "./types.ts"

export type Read = (prompt: string) => Promise<string>
export type SampleOptions = { readonly units: readonly string[]; readonly size: number; readonly by: string; readonly seed: number }

type Item = { readonly unit: Unit; readonly card: Card; readonly look: Digest; readonly rule: Rule; readonly answers: ReadonlyMap<string, Stored> }

const answersOf = { yes: "yes", y: "yes", no: "no", n: "no", "n/a": "n/a", na: "n/a" } as const

const itemsOf = (context: Context, units: readonly Unit[]): Item[] => {
  const { root, config } = context.project
  const { judges } = judgesOf(context)
  return units.flatMap((unit) => {
    const card = parseCard(unit, config.adapter.card?.(unit))
    if (card === undefined) return []
    const gold = goldFile(root, config.adapter, unit)
    const byKey = new Map(card.rules.map((rule) => [ruleKey(card, rule), rule] as const))
    const found = new Map<string, { look: Digest; rule: Rule; answers: Map<string, Stored> }>()
    const book = bookOf(gold, unit.id, root)
    for (const judge of judges) {
      for (const [look, rules] of Object.entries(book.answers[judge.id] ?? {})) {
        for (const [key, stored] of Object.entries(rules)) {
          const rule = byKey.get(key as Digest)
          if (rule === undefined || !answeredBy(stored, judge) || cachedImage(root, look as Digest) === undefined) continue
          const item = found.get(`${look} ${key}`) ?? { look: look as Digest, rule, answers: new Map<string, Stored>() }
          item.answers.set(judge.id, stored)
          found.set(`${look} ${key}`, item)
        }
      }
    }
    return [...found.keys()].sort().map((key) => ({ unit, card, ...(found.get(key) as { look: Digest; rule: Rule; answers: Map<string, Stored> }) }))
  })
}

export const sampleCheck = async (context: Context, options: SampleOptions, read: Read): Promise<number> => {
  if (!Number.isInteger(options.size) || options.size < 1) throw new SetupError("--sample takes a whole number of at least 1")
  if (options.by.trim() === "") throw new SetupError("eval --sample needs --by <name>, the person who answers")
  const { root, config } = context.project
  const units = selectUnits(await allUnits(context.project), options.units)
  const pool = itemsOf(context, units)
  if (pool.length === 0) throw new SetupError("no stored judge answer with a cached picture to sample; run `skiair eval <units>` first")
  const picked = shuffled(pool, seeded(options.seed)).slice(0, options.size)
  const dir = path.join(root, ".skiair", "sample")
  mkdirSync(dir, { recursive: true })
  const person = personId(options.by)
  const at = today(context.now())
  const given: { item: Item; answer: Stored["answer"] | "skip" }[] = []
  for (const [index, item] of picked.entries()) {
    const file = path.join(dir, `${String(index + 1)}.png`)
    writeFileSync(file, cachedImage(root, item.look) as Uint8Array)
    const prompt = [
      `${String(index + 1)} of ${String(picked.length)}  ${item.unit.id}  ${file}`,
      `  job: ${item.card.job}`,
      `  question: ${item.rule.rule}`,
      ...(item.rule.when === undefined ? [] : [`  n/a only when: ${item.rule.when}`]),
      "yes, no, n/a or skip? ",
    ].join("\n")
    let answer: Stored["answer"] | "skip" | undefined
    while (answer === undefined) {
      const typed = (await read(prompt)).trim().toLowerCase()
      answer = typed === "skip" || typed === "s" ? "skip" : answersOf[typed as keyof typeof answersOf]
    }
    given.push({ item, answer })
  }
  for (const [unit, group] of Map.groupBy(given.filter((each) => each.answer !== "skip"), (each) => each.item.unit)) {
    const fresh = group.map(({ item, answer }) => ({
      judge: person,
      look: item.look,
      rule: ruleKey(item.card, item.rule),
      stored: { rule: item.rule.id, answer: answer as Stored["answer"], evidence: `answered by ${options.by} in a person check`, at, round: 0 },
    }))
    saveAnswers(goldFile(root, config.adapter, unit), unit.id, root, fresh)
  }
  const answered = given.filter((each) => each.answer !== "skip")
  const agreement = judgesOf(context).judges.map((judge) => {
    const both = answered.filter((each) => each.item.answers.has(judge.id))
    const agreed = both.filter((each) => each.item.answers.get(judge.id)?.answer === each.answer).length
    return { judge: judge.id, vendor: judge.vendor, agreed, of: both.length }
  })
  emit(context, { seed: options.seed, by: options.by, asked: picked.length, answered: answered.length, agreement }, () => [
    `${options.by} answered ${String(answered.length)} of ${String(picked.length)} (seed ${String(options.seed)}):`,
    ...columns(
      agreement.map((each) => [
        each.judge,
        `(${each.vendor})`,
        `agreed ${String(each.agreed)} of ${String(each.of)}`,
        each.of === 0 ? "" : `${String(Math.round((100 * each.agreed) / each.of))}%`,
      ]),
    ),
  ])
  return 0
}

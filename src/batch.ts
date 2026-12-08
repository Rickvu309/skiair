import { writeFileSync } from "node:fs"
import path from "node:path"
import type { Digest } from "./digest.ts"
import { asked, evidenceProblems, tampered, writeImages, type Hashes } from "./frozen.ts"
import { shownCard, shownFaults, shownRule } from "./shown.ts"
import { defaultFaults, regions } from "./fault.ts"
import type { Answer, Answers, Ask, Card, Judge, Rule, Unit } from "./types.ts"

export type Picture = {
  readonly unit: Unit
  readonly card: Card
  readonly digest: Digest
  readonly image: Uint8Array
  readonly rules: readonly Rule[]
}

export type Planned = { readonly pictures: readonly Picture[] }

export const defaultMaxImages = 30

export const planBatches = (pictures: readonly Picture[], most: number): Planned[] => {
  const batches: Picture[][] = []
  let current: Picture[] = []
  const flush = (): void => {
    if (current.length > 0) batches.push(current)
    current = []
  }
  for (const group of Map.groupBy(pictures, (picture) => picture.unit).values()) {
    if (group.length > most) {
      flush()
      for (let start = 0; start < group.length; start += most) batches.push(group.slice(start, start + most))
      continue
    }
    if (current.length + group.length > most) flush()
    current.push(...group)
  }
  flush()
  return batches.map((each) => ({ pictures: each }))
}

const name = (index: number, total: number): string => `image-${String(index + 1).padStart(String(total).length, "0")}`

const cell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ")

export type Frozen = { readonly batch: { dir: string; brief: string; asks: readonly Ask[] }; readonly names: readonly string[]; readonly hashes: Hashes }

const briefOf = (planned: Planned, names: readonly string[], asks: readonly Ask[]): string => {
  const sections = [...Map.groupBy(planned.pictures.map((picture, index) => ({ picture, name: names[index] as string })), ({ picture }) => picture.unit).values()]
  return [
    `# ${String(asks.length)} answers expected`,
    "",
    "Answer every question below for each image it lists. The images are PNG files in images/. Do not change them.",
    "",
    'Return JSON shaped as {"<image>": {"<rule>": {"answer": "yes" | "no" | "n/a", "evidence": "<what you see>", "fault": {"kind": "<kind>", "at": {"layer": "<name>"} | {"text": "<words>"} | {"region": "<region>"}}}}}, one answer per image and rule listed. Give "fault" only with "no".',
    "",
    '- "n/a" is allowed only on a rule with an "only when" condition, and only when that condition does not hold for the image.',
    "- Evidence is at least five words about what you see in that image. Never repeat evidence word for word across images.",
    `- A "no" blocks only when it names a fault you can point at: its kind from the list below, and where it is: a layer's name ({"layer": "..."}), a label's words as the image shows them ({"text": "..."}), or a region of the image ({"region": "top left"}; the regions are ${regions.join(", ")}). For something missing, give the words it should show or the layer it belongs in.`,
    '- A preference is a note, not a fault: a choice a designer could make either way, such as other wording or another layout. Answer "no" without "fault" to leave it as a note. A note is kept and shown, and it does not block.',
    "- Fault kinds:",
    ...defaultFaults.map((fault) => `  - ${fault.kind}: ${fault.what}`),
    ...sections.flatMap((section) => {
      const card = shownCard(section[0]?.picture.card as Card)
      const extra = shownFaults(section[0]?.picture.card as Card)
      const rules = [...new Map(section.flatMap(({ picture }) => picture.rules.map((rule) => [rule.id, shownRule(rule)] as const))).values()]
      return [
        "",
        `## ${section.map((each) => each.name).join(", ")}`,
        "",
        `Job: ${card.job}`,
        ...(card.context === null ? [] : ["", `Context: ${card.context}`]),
        ...(extra.length === 0 ? [] : ["", "This card adds fault kinds:", ...extra.map((fault) => `  - ${fault.kind}: ${fault.what}`)]),
        "",
        "| rule | question | only when | images |",
        "| --- | --- | --- | --- |",
        ...rules.map(
          (rule) =>
            `| ${cell(rule.id)} | ${cell(rule.rule)} | ${cell(rule.when ?? "")} | ${section
              .filter(({ picture }) => picture.rules.some((each) => each.id === rule.id))
              .map((each) => each.name)
              .join(", ")} |`,
        ),
      ]
    }),
    "",
  ].join("\n")
}

export const freeze = (dir: string, planned: Planned): Frozen => {
  const names = planned.pictures.map((_, index) => name(index, planned.pictures.length))
  const hashes = writeImages(
    dir,
    planned.pictures.map((picture, index) => [names[index] as string, picture.image] as const),
  )
  const asks: Ask[] = planned.pictures.flatMap((picture, index) =>
    picture.rules.map(shownRule).map((rule) => ({ image: names[index] as string, rule: rule.id, question: rule.rule, ...(rule.when === null ? {} : { when: rule.when }) })),
  )
  const brief = briefOf(planned, names, asks)
  writeFileSync(path.join(dir, "brief.md"), brief)
  writeFileSync(path.join(dir, "asks.json"), `${JSON.stringify(asks, null, 2)}\n`)
  return { batch: { dir, brief, asks }, names, hashes }
}

const allowed = new Set(["yes", "no", "n/a"])

export const answerProblems = (asks: readonly Ask[], answers: unknown): string[] => {
  if (typeof answers !== "object" || answers === null) return ["the judge returned no answers object"]
  const problems: string[] = []
  const evidence: { where: string; group: string; evidence: unknown }[] = []
  for (const ask of asks) {
    const where = `${ask.image} ${ask.rule}`
    const given = (answers as Record<string, Record<string, Partial<Answer>> | undefined>)[ask.image]?.[ask.rule]
    if (given === undefined) {
      problems.push(`${where}: no answer`)
      continue
    }
    if (typeof given.answer !== "string" || !allowed.has(given.answer)) {
      problems.push(`${where}: answer must be yes, no or n/a, not ${JSON.stringify(given.answer)}`)
    } else if (given.answer === "n/a" && ask.when === undefined) {
      problems.push(`${where}: n/a is allowed only on a rule with when`)
    }
    evidence.push({ where, group: ask.image, evidence: given.evidence })
  }
  return [...problems, ...evidenceProblems(evidence)]
}

export type Outcome = { readonly answers: Answers; readonly problems: readonly [] } | { readonly problems: readonly string[] }

export const runBatch = async (judge: Judge, frozen: Frozen): Promise<Outcome> => {
  const result = await asked(() => judge.run(frozen.batch))
  if ("problems" in result) return result
  const problems = [...tampered(frozen.hashes), ...answerProblems(frozen.batch.asks, result.given)]
  return problems.length > 0 ? { problems } : { answers: result.given, problems: [] }
}

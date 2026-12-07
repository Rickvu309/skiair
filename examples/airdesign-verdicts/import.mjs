import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { parseArgs } from "node:util"
import { gunzipSync } from "node:zlib"
import { pairState, ruleKey, saveAnswers } from "../../dist/index.js"

const { values } = parseArgs({
  options: {
    verdicts: { type: "string" },
    cards: { type: "string" },
    gold: { type: "string" },
    cache: { type: "string" },
    out: { type: "string" },
    "min-vendors": { type: "string", default: "2" },
    json: { type: "boolean", default: false },
  },
})
const missing = ["verdicts", "cards", "gold", "cache", "out"].filter((name) => values[name] === undefined)
if (missing.length > 0) {
  console.error(
    `missing --${missing.join(", --")}\nusage: node import.mjs --verdicts <dir> --cards <dir> --gold <adapter gold dir> --cache <adapter .skiair/cache> --out <dir>`,
  )
  process.exit(2)
}

const styles = ["clinical", "consulting", "editorial", "midnight", "neutral", "technical"]
const dropped = new Set(["when", "exceptVariants", "variants", "scope"])

const sorted = (value) =>
  Array.isArray(value)
    ? value.map(sorted)
    : typeof value === "object" && value !== null
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted(value[key])]),
        )
      : value
const airDigest = (value) => `sha256:${createHash("sha256").update(JSON.stringify(sorted(value))).digest("hex")}`

const cards = new Map(
  readdirSync(values.cards)
    .filter((file) => file.endsWith(".json"))
    .map((file) => [file.slice(0, -".json".length), JSON.parse(readFileSync(path.join(values.cards, file), "utf8"))]),
)
const ruleOf = (block, id) => {
  const own = cards.get(block)?.rules.find((rule) => rule.id === id)
  if (own !== undefined) return { card: block, rule: own }
  for (const [name, card] of cards) {
    if (card.kind !== "part") continue
    const found = card.rules.find((rule) => rule.id === id)
    if (found !== undefined) return { card: name, rule: found }
  }
  return undefined
}

const dataCache = new Map()
const cached = (digest) => {
  if (!dataCache.has(digest)) {
    const file = path.join(values.cache, `${digest.slice("sha256:".length)}.json.gz`)
    dataCache.set(digest, existsSync(file) ? JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) : undefined)
  }
  return dataCache.get(digest)
}

const groupsOf = (gold) => [
  ...(Object.keys(gold.looks ?? {}).length > 0 ? [{ case: undefined, looks: gold.looks }] : []),
  ...Object.entries(gold.cases ?? {}).map(([name, looks]) => ({ case: name, looks })),
]

const permutations = (items) =>
  items.length <= 1 ? [items] : items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]))

const askedOf = (block, ids) =>
  ids.map((id) => {
    const { card, rule } = ruleOf(block, id)
    return Object.fromEntries(Object.entries({ card, ...rule }).filter(([key]) => !dropped.has(key)))
  })

const checklistOrders = (block, variant, answered) => {
  const own = (cards.get(block)?.rules ?? []).filter((rule) => variant === undefined || !Object.hasOwn(rule.exceptVariants ?? {}, variant)).map((rule) => rule.id)
  const byPart = Map.groupBy(
    [...answered].filter((id) => !own.includes(id)),
    (id) => ruleOf(block, id).card,
  )
  const inCardOrder = (part) => cards.get(part).rules.map((rule) => rule.id).filter((id) => byPart.get(part).includes(id))
  const partNames = [...byPart.keys()]
  if (partNames.length > 7) return []
  return permutations(partNames).map((order) => [...own, ...order.flatMap(inCardOrder)])
}

const answeredByBlock = new Map()
for (const block of readdirSync(values.verdicts)) {
  for (const file of readdirSync(path.join(values.verdicts, block)).filter((name) => name.endsWith(".json"))) {
    const verdict = JSON.parse(readFileSync(path.join(values.verdicts, block, file), "utf8"))
    const key = `${verdict.block}\0${verdict.variant ?? ""}\0${verdict.format ?? ""}`
    const ids = answeredByBlock.get(key) ?? new Set()
    for (const rules of Object.values(verdict.answers)) for (const id of Object.keys(rules)) ids.add(id)
    answeredByBlock.set(key, ids)
  }
}
const verified = new Map()
const checklistMatches = (verdict) => {
  const key = `${verdict.block}\0${verdict.variant ?? ""}\0${verdict.format ?? ""}`
  if (!verified.has(key)) {
    const answered = answeredByBlock.get(key)
    const digests = [...answered].every((id) => ruleOf(verdict.block, id) !== undefined)
      ? new Set(checklistOrders(verdict.block, verdict.variant, answered).map((ids) => airDigest(askedOf(verdict.block, ids))))
      : new Set()
    verified.set(key, digests)
  }
  return verified.get(key).has(verdict.checklist)
}

const counts = { files: 0, answers: 0, mapped: 0, partRules: 0 }
const unmapped = new Map()
const skip = (reason, total) => unmapped.set(reason, (unmapped.get(reason) ?? 0) + total)
const fresh = new Map()
const vendors = new Map()

for (const block of readdirSync(values.verdicts).sort()) {
  for (const file of readdirSync(path.join(values.verdicts, block)).filter((name) => name.endsWith(".json")).sort()) {
    const verdict = JSON.parse(readFileSync(path.join(values.verdicts, block, file), "utf8"))
    const total = Object.values(verdict.answers).reduce((sum, rules) => sum + Object.keys(rules).length, 0)
    counts.files++
    counts.answers += total
    const goldPath = path.join(values.gold, "block", `${verdict.block}.gold.json`)
    if (!existsSync(goldPath)) {
      skip("no gold file for the block", total)
      continue
    }
    const gold = JSON.parse(readFileSync(goldPath, "utf8"))
    const format = verdict.format ?? "wide"
    let uncached = false
    const match = groupsOf(gold).find((group) => {
      const digests = styles.map((style) => group.looks[`${style}.${format}`]?.data)
      const drawings = digests.map((digest) => (digest === undefined ? undefined : cached(digest)))
      if (drawings.some((drawing) => drawing === undefined)) {
        uncached = true
        return false
      }
      return airDigest(styles.map((style, index) => [style, drawings[index]])) === verdict.definition
    })
    if (match === undefined) {
      skip(
        uncached
          ? "the gold drawings are not all in the cache, so AirDesign's definition cannot be recomputed"
          : "AirDesign's definition (one digest over all six styles) matches no case in gold: the verdict judged other drawings",
        total,
      )
      continue
    }
    const order = [...new Set(Object.values(verdict.answers).flatMap((rules) => Object.keys(rules)))]
    if (order.some((id) => ruleOf(verdict.block, id) === undefined)) {
      skip("a rule id the verdict answers is on no card today", total)
      continue
    }
    if (!checklistMatches(verdict)) {
      skip("AirDesign's checklist digest does not match today's rule text, so the questions judged are unknown", total)
      continue
    }
    const judge = verdict.judge.model
    vendors.set(judge, verdict.judge.vendor)
    const key = `block/${verdict.block}\0${judge}`
    const list = fresh.get(key) ?? []
    for (const [style, answers] of Object.entries(verdict.answers)) {
      const look = match.looks[`${style}.${format}`]?.data
      for (const [id, given] of Object.entries(answers)) {
        const { card, rule } = ruleOf(verdict.block, id)
        if (card !== verdict.block) counts.partRules++
        const asked = { id, rule: rule.rule, ...(rule.when === undefined ? {} : { when: rule.when }) }
        list.push({ judge, look, rule: ruleKey({ job: cards.get(verdict.block).job }, asked), stored: { rule: id, answer: given.answer, evidence: given.evidence, at: verdict.date, round: 0, vendor: verdict.judge.vendor, model: verdict.judge.model } })
        counts.mapped++
      }
    }
    fresh.set(key, list)
  }
}

const pairs = new Map()
const units = new Set()
for (const [key, list] of fresh) {
  const [unit, judge] = key.split("\0")
  saveAnswers(path.join(values.out, `${unit}.gold.json`), unit, values.out, list)
  units.add(unit)
  for (const { look, rule, stored } of list) {
    const pair = `${unit}\0${look}\0${rule}`
    pairs.set(pair, [...(pairs.get(pair) ?? []), { judge, vendor: vendors.get(judge), answer: stored }])
  }
}
const minVendors = Number(values["min-vendors"])
const tally = {}
const failing = []
for (const [pair, given] of pairs) {
  const state = pairState(given, minVendors)
  tally[state] = (tally[state] ?? 0) + 1
  if (state === "no" || state === "split") failing.push({ unit: pair.split("\0")[0], rule: given[0].answer.rule, state, answers: given.map((each) => `${each.judge} ${each.answer.answer}`) })
}
const report = {
  files: counts.files,
  answers: counts.answers,
  mapped: counts.mapped,
  mappedPartRules: counts.partRules,
  unmapped: Object.fromEntries(unmapped),
  filesWritten: units.size,
  pairs: pairs.size,
  tally,
  failing,
}
if (values.json) console.log(JSON.stringify(report, null, 2))
else {
  console.log(`${String(counts.files)} verdict files, ${String(counts.answers)} answers`)
  console.log(`mapped ${String(counts.mapped)} answers (${String(counts.partRules)} on part rules) into ${String(units.size)} answer files under ${values.out}`)
  for (const [reason, total] of unmapped) console.log(`not mapped ${String(total)}: ${reason}`)
  console.log(`${String(pairs.size)} pairs: ${Object.entries(tally).map(([state, total]) => `${String(total)} ${state}`).join(", ")}`)
  for (const each of failing.slice(0, 20)) console.log(`  ${each.state}  ${each.unit}  ${each.rule}  ${each.answers.join(", ")}`)
  if (failing.length > 20) console.log(`  and ${String(failing.length - 20)} more`)
}

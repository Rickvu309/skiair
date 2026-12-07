import { execFile } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { shownPath } from "./files.ts"
import { cachedData, cachedImage } from "./cache.ts"
import { SetupError, type Project } from "./config.ts"
import { changes } from "./diff.ts"
import type { Crew } from "./crew.ts"
import type { Want } from "./draw.ts"
import { defaultGold, goldEntries, goldFiles, goldMarker, strayGold } from "./gold.ts"
import { checkedLooks, drawUnits, type Only, type Result, type Sheet, type Status } from "./run.ts"
import { changedScope, selectUnits, type Scope } from "./select.ts"
import { parseCard } from "./card.ts"
import { cardDigest } from "./stages.ts"
import type { Look, Unit } from "./types.ts"

export type Io = { readonly out: (line: string) => void; readonly err: (line: string) => void }
export type Context = {
  readonly project: Project
  readonly cwd: string
  readonly io: Io
  readonly json: boolean
  readonly now: () => Date
  readonly jobs?: number
  readonly crew?: Crew
}

const shown = 20

const short = (digest: string | undefined): string => (digest === undefined ? "-" : digest.slice(0, 19))

const arg = (word: string): string => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)

export const quoted = (ids: readonly string[]): string => ids.map(arg).join(" ")

const value = (item: unknown): string => (item === undefined ? "(none)" : JSON.stringify(item))

export const plain = (result: Result) => ({
  unit: result.unit.id,
  look: result.look,
  ...(result.case === undefined ? {} : { case: result.case }),
  status: result.status,
  ...(result.digest === undefined ? {} : { digest: result.digest }),
  ...(result.gold === undefined ? {} : { gold: result.gold }),
  ...(result.findings.length === 0 ? {} : { findings: result.findings }),
  ...(result.error === undefined ? {} : { error: result.error }),
})

export const emit = (context: Context, data: unknown, lines: () => readonly string[], warnings?: ReadonlySet<string>): void => {
  const warned = [...(warnings ?? [])]
  if (context.json) {
    const object = typeof data === "object" && data !== null && !Array.isArray(data)
    context.io.out(JSON.stringify(object && warned.length > 0 ? { ...data, warnings: warned } : data, null, 2))
  } else for (const line of lines()) context.io.out(line)
  for (const line of warned) context.io.err(`warning: ${line}`)
}

export const allUnits = async (project: Project): Promise<readonly Unit[]> => {
  let units: readonly Unit[]
  try {
    units = await project.config.adapter.units()
  } catch (error) {
    throw new SetupError(`the adapter's units() failed: ${error instanceof Error ? error.message : String(error)}; fix it in ${project.file}`)
  }
  const seen = new Set<string>()
  for (const unit of units) {
    if (seen.has(unit.id)) throw new SetupError(`the adapter lists unit ${unit.id} twice; unit ids must be unique`)
    seen.add(unit.id)
  }
  goldFiles(project.root, project.config.adapter, units, project.config.gold)
  return units
}

export const columns = (rows: readonly (readonly string[])[]): string[] => {
  const widths = rows.reduce<number[]>((max, row) => row.map((cell, index) => Math.max(max[index] ?? 0, cell.length)), [])
  return rows.map((row) =>
    row
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd(),
  )
}

export const named = (result: Result): string[] => (result.case === undefined ? [result.look] : [result.look, result.case])

const flags = (result: Result): string => ` --look ${arg(result.look)}${result.case === undefined ? "" : ` --case ${arg(result.case)}`}`

const outBase = (out: string, result: Result): string =>
  path.join(out, result.unit.id, ...(result.case === undefined ? [] : [result.case]), result.look)

export const drawn = (context: Context, units: readonly Unit[], only: Only, want: Want, warnings?: Set<string>): Promise<Sheet[]> =>
  drawUnits(context.project, units, {
    only,
    want,
    warn: (line) => warnings?.add(line),
    ...(context.jobs === undefined ? {} : { jobs: context.jobs }),
    ...(context.crew === undefined ? {} : { crew: context.crew }),
  })

const unique = (items: readonly (string | undefined)[]): string[] => [...new Set(items.filter((item) => item !== undefined))]

const results = (sheets: readonly Sheet[]): Result[] => sheets.flatMap((sheet) => sheet.results)

const count = (items: readonly Result[], status: Status): number => items.filter((item) => item.status === status).length

const unitsWith = (items: readonly Result[], statuses: readonly Status[]): string[] => [
  ...new Set(items.filter((item) => statuses.includes(item.status)).map((item) => item.unit.id)),
]

export const list = async (context: Context): Promise<number> => {
  const { adapter } = context.project.config
  const units = await allUnits(context.project)
  const failed: { unit: Unit; error: string }[] = []
  const rows = units.flatMap((unit) => {
    let looks: readonly Look[]
    try {
      looks = adapter.looks(unit)
    } catch (error) {
      failed.push({ unit, error: `looks() failed: ${error instanceof Error ? error.message : String(error)}` })
      return []
    }
    checkedLooks(unit, looks)
    return [{ unit, drawings: looks.length, looks: unique(looks.map((look) => look.id)), cases: unique(looks.map((look) => look.case)) }]
  })
  emit(
    context,
    [
      ...rows.map(({ unit, drawings, looks, cases }) => ({ ...unit, looks, ...(cases.length === 0 ? {} : { cases }), drawings })),
      ...failed.map(({ unit, error }) => ({ ...unit, error })),
    ],
    () => [
      ...columns(
        rows.map(({ unit, looks, cases }) => [unit.id, unit.kind ?? "", looks.join(", "), cases.length === 0 ? "" : `cases: ${cases.join(", ")}`]),
      ),
      ...failed.map(({ unit, error }) => `${unit.id}  error: ${error}`),
      `${String(units.length)} units, ${String(rows.reduce((sum, row) => sum + row.drawings, 0))} drawings`,
      ...(failed.length > 0 ? [`fix the adapter, then run: skiair list`] : []),
    ],
  )
  return failed.length > 0 ? 1 : 0
}

const writeOut = (file: string, content: string | Uint8Array): string => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

const findingLines = (result: Result): string[] =>
  result.findings.map((finding) => `  ${finding.code}  ${finding.message}${finding.at === undefined ? "" : ` (at ${finding.at})`}`)

export type DrawOptions = Only & { readonly units: readonly string[]; readonly out?: string }

export const draw = async (context: Context, options: DrawOptions): Promise<number> => {
  if (options.units.length === 0) throw new SetupError("draw needs a unit id or glob; run `skiair list` to see the units")
  const units = selectUnits(await allUnits(context.project), options.units)
  const out = options.out === undefined ? undefined : path.resolve(options.out)
  const warnings = new Set<string>()
  const found = results(await drawn(context, units, options, { data: true, images: out === undefined ? "none" : "all" }, warnings)).filter(
    (result) => result.status !== "gone",
  )
  const written = new Map<Result, string[]>()
  if (out !== undefined) {
    for (const result of found) {
      if (result.digest === undefined) continue
      const base = outBase(out, result)
      written.set(result, [
        writeOut(`${base}.json`, `${JSON.stringify(result.data, null, 2)}\n`),
        ...(result.image === undefined ? [] : [writeOut(`${base}.png`, result.image)]),
      ])
    }
  }
  emit(
    context,
    found.map((result) => ({ ...plain(result), data: result.data, files: written.get(result) ?? [] })),
    () =>
      found.flatMap((result) => [
        columns([[result.unit.id, ...named(result), short(result.digest), result.status, result.error ?? ""]])[0] ?? "",
        ...findingLines(result),
        ...(written.get(result) ?? []).map((file) => `  wrote ${shownPath(context.cwd, file) || file}`),
      ]),
    warnings,
  )
  const failed = unitsWith(found, ["error"])
  if (!context.json) for (const line of fixLines(found, (ids) => `draw ${quoted(ids)}`)) context.io.err(line.replace(/: skiair (.*)$/, " `skiair $1`"))
  return failed.length > 0 ? 1 : 0
}

export const fixLines = (found: readonly Result[], command: (ids: readonly string[]) => string): string[] => {
  const gold = unitsWith(found.filter((result) => result.fault === "gold"), ["error"])
  const adapter = unitsWith(found.filter((result) => result.fault === undefined), ["error"])
  return [
    ...(adapter.length > 0 ? [`fix the adapter, then run: skiair ${command(adapter)}`] : []),
    ...(gold.length > 0 ? [`fix the gold file, then run: skiair ${command(gold)}`] : []),
  ]
}

export const strays = (project: Project, all: readonly Unit[]): { file: string; unit: string; results: Result[] }[] =>
  strayGold(project.root, new Set(goldFiles(project.root, project.config.adapter, all, project.config.gold).values()), project.config.gold).map(({ file, gold, error }) => {
    const shown = shownPath(project.root, file)
    if (gold === undefined) return { file, unit: shown, results: [{ unit: { id: shown }, look: "*", status: "error", findings: [], error: error ?? "", fault: "gold" }] }
    const unit = { id: gold.unit }
    const entries = goldEntries(gold)
    return {
      file,
      unit: gold.unit,
      results: (entries.length === 0 ? [{ look: { id: "*" } as Look, data: undefined }] : entries.map((entry) => ({ look: entry.look, data: entry.gold.data }))).map(
        ({ look, data }): Result => ({ unit, look: look.id, ...(look.case === undefined ? {} : { case: look.case }), status: "gone", ...(data === undefined ? {} : { gold: data }), findings: [] }),
      ),
    }
  })

export const strayLine = (project: Project, stray: { file: string; unit: string }): string =>
  `${shownPath(project.root, stray.file)} holds the gold of ${stray.unit}, which units() no longer lists; drop it with: skiair accept ${arg(stray.unit)}`

const narrowing = (only: Only): string =>
  `${only.look === undefined ? "" : ` --look ${arg(only.look)}`}${only.case === undefined ? "" : ` --case ${arg(only.case)}`}`

const scoped = (ids: readonly string[], options: CheckOptions, whole: string): string =>
  ids.length <= 10
    ? ` ${quoted(ids)}`
    : options.changed
      ? ` --changed${options.base === "HEAD" ? "" : ` --base ${arg(options.base)}`}`
      : options.units.length > 0
        ? ` ${quoted(options.units)}`
        : whole

const scopeLines = (scope: Scope | undefined, units: number, changed: number): string[] =>
  scope === undefined || scope.files.length === 0
    ? []
    : scope.note !== undefined
      ? [scope.note]
      : scope.named === undefined
        ? []
        : [
            `reach named ${String(units - (scope.gold ?? 0))} units${scope.gold ? ` and ${String(scope.gold)} more had a changed gold file` : ""}; ${String(changed)} of them changed`,
          ]

const cardResults = (context: Context, sheets: readonly Sheet[]): Result[] =>
  sheets.flatMap((sheet): Result[] => {
    if (sheet.gold === undefined || sheet.results.some((result) => result.status === "error")) return []
    let raw: unknown
    try {
      raw = context.project.config.adapter.card?.(sheet.unit)
    } catch (error) {
      return [{ unit: sheet.unit, look: "*", status: "error", findings: [], error: `card() failed: ${error instanceof Error ? error.message : String(error)}` }]
    }
    const card = parseCard(sheet.unit, raw)
    const now = card === undefined ? undefined : cardDigest(card)
    return now === sheet.gold.card ? [] : [{ unit: sheet.unit, look: "*", status: "card", findings: [] }]
  })

const goldOutsideGlobs = (project: Project): Promise<string[]> =>
  new Promise((done) => {
    execFile("git", ["grep", "-l", "-F", `"skiair": "${goldMarker}"`, "--", "*.json"], { cwd: project.root, encoding: "utf8" }, (error, stdout) => {
      const globs = project.config.gold ?? defaultGold
      done(error === null ? stdout.split("\n").filter((file) => file !== "" && !globs.some((glob) => path.posix.matchesGlob(file, glob))) : [])
    })
  })

export type CheckOptions = Only & { readonly units: readonly string[]; readonly changed: boolean; readonly base: string }

export const check = async (context: Context, options: CheckOptions): Promise<number> => {
  const { project } = context
  const all = await allUnits(project)
  const chosen = selectUnits(all, options.units)
  const scope = options.changed ? await changedScope(project, all, chosen, options.base) : undefined
  const units = scope?.units ?? chosen
  const warnings = new Set<string>()
  const only = { ...(options.look === undefined ? {} : { look: options.look }), ...(options.case === undefined ? {} : { case: options.case }) }
  const full = options.units.length === 0 && options.look === undefined && options.case === undefined
  const drawing = drawn(context, units, only, { data: false, images: "none" }, warnings)
  const unlisted = full ? goldOutsideGlobs(project) : Promise.resolve([])
  const lost = full ? strays(project, all) : []
  const sheets = await drawing
  const found = [...results(sheets), ...cardResults(context, sheets), ...lost.flatMap((stray) => stray.results)]
  const acting = found.filter((result) => result.status !== "same")
  const changed = unitsWith(found, ["changed", "new", "gone", "card"])
  const fresh = unitsWith(found, ["changed", "new", "card"])
  const gone = unitsWith(found, ["gone"]).filter((id) => !fresh.includes(id))
  const summary = (["same", "changed", "new", "gone", "card", "error"] as const)
    .map((status) => [status, count(found, status)] as const)
    .filter(([, total]) => total > 0)
  const counted = units.length + new Set(lost.map((stray) => stray.unit)).size
  const reachLines = scopeLines(scope, units.length, unitsWith(found, ["changed", "new", "gone"]).length)
  const outside = await unlisted
  if (outside.length > 0) {
    warnings.add(
      `${outside.slice(0, 3).join(", ")}${outside.length > 3 ? ` and ${String(outside.length - 3)} more` : ""} ${outside.length === 1 ? "holds" : "hold"} skiair gold outside the gold globs (${(project.config.gold ?? defaultGold).join(", ")}), so check cannot see ${outside.length === 1 ? "it" : "them"}; add ${outside.length === 1 ? "its" : "their"} folder to gold in the config, or delete ${outside.length === 1 ? "it" : "them"}`,
    )
  }
  emit(
    context,
    {
      ...(scope === undefined ? {} : { files: scope.files }),
      ...(scope === undefined || scope.files.length === 0 ? {} : { reach: scope.named === undefined ? { note: scope.note } : { named: units.length, changed: changed.length } }),
      results: found.map(plain),
      summary: Object.fromEntries(summary),
    },
    () => [
      ...columns(acting.map((result) => (result.status === "card" ? ["card", result.unit.id, "its card changed since the gold"] : [result.status, result.unit.id, ...named(result), result.error ?? ""]))),
      scope !== undefined && counted === 0
        ? `no unit reached by ${String(scope.files.length)} changed files`
        : `${String(found.filter((result) => result.status !== "card").length)} drawings in ${String(counted)} units: ${acting.length === 0 ? "all same as gold" : summary.map(([status, total]) => `${String(total)} ${status === "card" ? "card changed" : status}`).join(", ")}`,
      ...reachLines,
      ...unitsWith(found, ["changed"])
        .slice(0, 1)
        .map((id) => `see what changed: skiair show ${arg(id)}`),
      ...(fresh.length > 0 ? [`make it gold: skiair accept${scoped(fresh, options, " --all")}${narrowing(options)}`] : []),
      ...(gone.length > 0 ? [`drop the gold of what is gone: skiair accept ${quoted(gone)}`] : []),
      ...fixLines(found, (ids) => `check${scoped(ids, options, "")}`),
    ],
    warnings,
  )
  return acting.length > 0 ? 1 : 0
}

export type ShowOptions = Only & { readonly unit: string | undefined; readonly out?: string }

const showLines = (
  context: Context,
  result: Result,
  diff: ReturnType<typeof changes> | undefined,
  written: readonly string[],
): string[] => {
  const head = [result.unit.id, ...named(result)].join("  ")
  const id = arg(result.unit.id)
  switch (result.status) {
    case "same":
      return [`${head}  same as gold`, ...written]
    case "new":
      return [`${head}  new, no gold yet`, ...written, `make it gold: skiair accept ${id}`]
    case "gone":
      return [`${head}  gone, the gold has a look the adapter no longer draws; drop it with: skiair accept ${id}`]
    case "error":
      return [`${head}  error: ${result.error ?? ""}`, `fix the ${result.fault === "gold" ? "gold file" : "adapter"}, then run: skiair show ${id}`]
    case "changed":
      break
  }
  const lines = [`${head}  changed  ${short(result.gold)} -> ${short(result.digest)}`]
  if (diff === undefined) {
    return [
      ...lines,
      ...written,
      `  the gold drawing is not in ${path.join(context.project.root, ".skiair", "cache")}; to cache it, check out the commit that accepted it and run: skiair draw ${id}`,
    ]
  }
  return [
    ...lines,
    ...diff.slice(0, shown).map((change) => `  ${change.path}: ${value(change.before)} -> ${value(change.after)}`),
    ...(diff.length > shown ? [`  and ${String(diff.length - shown)} more`] : []),
    ...written,
    `make it gold: skiair accept ${id}${flags(result)}`,
  ]
}

export const show = async (context: Context, options: ShowOptions): Promise<number> => {
  if (options.unit === undefined) throw new SetupError("show needs one unit id; run `skiair check` to find the units that changed")
  const { root } = context.project
  const units = selectUnits(await allUnits(context.project), [options.unit])
  const out = options.out === undefined ? undefined : path.resolve(options.out)
  const warnings = new Set<string>()
  const warn = (line: string): void => void warnings.add(line)
  const found = results(await drawn(context, units, options, { data: true, images: out === undefined ? "none" : "unless-same" }, warnings))
  const reports = found.map((result) => {
    const before = result.gold === undefined || result.status !== "changed" ? undefined : cachedData(root, result.gold, warn)
    const diff = result.status === "changed" && before !== undefined ? changes(before, result.data) : undefined
    const files: string[] = []
    const notes: string[] = []
    if (out !== undefined && result.digest !== undefined && result.status !== "same") {
      const base = outBase(out, result)
      if (result.image === undefined) notes.push("  the adapter draws no image for this unit")
      else files.push(writeOut(`${base}.after.png`, result.image))
      const old = result.gold === undefined ? undefined : cachedImage(root, result.gold, warn)
      if (old !== undefined && result.status === "changed") files.push(writeOut(`${base}.before.png`, old))
      else if (result.status === "changed" && result.image !== undefined) {
        notes.push(
          `  no image of the gold drawing is cached; draw it on the commit that accepted it: skiair draw ${arg(result.unit.id)}${flags(result)} --out <dir>, or accept with --images`,
        )
      }
    }
    return { result, diff, files, notes }
  })
  emit(
    context,
    reports.map(({ result, diff, files }) => ({
      ...plain(result),
      ...(result.status === "changed" ? { cached: diff !== undefined, changes: diff ?? [] } : {}),
      files,
    })),
    () =>
      reports.flatMap(({ result, diff, files, notes }) => [
        ...showLines(context, result, diff, [...files.map((file) => `  wrote ${file}`), ...notes]),
      ]),
    warnings,
  )
  return found.some((result) => result.status !== "same") ? 1 : 0
}

export const order = (items: Result[]): Result[] =>
  items.sort((a, b) => a.unit.id.localeCompare(b.unit.id) || (a.case ?? "").localeCompare(b.case ?? "") || a.look.localeCompare(b.look))

export type ReachOptions = { readonly units: readonly string[]; readonly base: string; readonly verify: boolean }

export const reach = async (context: Context, options: ReachOptions): Promise<number> => {
  const { project } = context
  const all = await allUnits(project)
  const chosen = selectUnits(all, options.units)
  const scope = await changedScope(project, all, chosen, options.base, "reach")
  const reached = scope.units.map((unit) => unit.id)
  const head = [`${String(scope.files.length)} changed files`, ...(scope.note === undefined ? [`reach named ${String(reached.length)} units: ${reached.join(", ")}`] : [scope.note])]
  if (!options.verify) {
    emit(context, { files: scope.files, named: scope.named ?? null, units: reached, ...(scope.note === undefined ? {} : { note: scope.note }) }, () => head)
    return 0
  }
  const warnings = new Set<string>()
  const found = results(await drawn(context, chosen, {}, { data: false, images: "none" }, warnings))
  const moved = unitsWith(found, ["changed", "new", "gone"])
  const missed = moved.filter((id) => !reached.includes(id))
  emit(
    context,
    { files: scope.files, named: scope.named ?? null, changed: moved, missed },
    () => [
      ...head,
      moved.length === 0
        ? "no unit changed, so there is nothing to verify; make a change reach should see, then run it again"
        : scope.named === undefined
          ? "reach named no list, so every unit counts as reached; that proves nothing about how sharp reach is: fix reach, then run it again"
          : missed.length === 0
          ? `reach named every unit that changed: ${moved.join(", ")}`
          : `reach missed ${String(missed.length)} of the ${String(moved.length)} units that changed: ${missed.join(", ")}`,
    ],
    warnings,
  )
  return missed.length > 0 || (scope.named === undefined && moved.length > 0) ? 1 : 0
}

import { existsSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { Config } from "./types.ts"

export const configNames = ["skiair.config.mjs", "skiair.config.js", "skiair.config.ts"] as const

export class SetupError extends Error {}

export type Project = { readonly root: string; readonly file: string; readonly config: Config }

export const commandWords =
  (commands: Config["commands"]) =>
  (line: string): string =>
    commands === undefined
      ? line
      : line.replace(/(?<![\w./-])skiair (list|draw|check|show|accept|reach|eval|compare)\b/g, (whole, name: string) => {
          const named = commands[name as keyof typeof commands]
          return named ?? (commands.skiair === undefined ? whole : `${commands.skiair} ${name}`)
        })

const typeScriptRule =
  "A .ts config or adapter loads through Node's own type stripping (Node 24 or newer): use only erasable syntax (no enum, namespace or constructor parameter properties) and import other .ts files with their .ts extension. Otherwise compile the adapter and write skiair.config.mjs that imports the compiled file."

export const findConfig = (start: string): string | undefined => {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    const found = configNames.map((name) => path.join(dir, name)).find((file) => existsSync(file))
    if (found !== undefined) return found
    if (path.dirname(dir) === dir) return undefined
  }
}

const isFunction = (value: unknown): boolean => typeof value === "function"

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

const withoutNulls = (record: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(record).filter(([key, value]) => !(value === null && keys.includes(key))))

const optionalTop = ["judges", "minVendors", "heldShare", "plants", "concurrency", "jobs", "cacheMegabytes", "timeoutSeconds", "gold", "findings", "commands"]

export const commandNames = ["list", "draw", "check", "show", "accept", "reach", "eval", "compare"] as const
const optionalAdapter = ["goldPath", "card", "reach"]
const optionalJudge = ["maxImages", "loop", "compare", "model"]

const parseConfig = (file: string, loaded: unknown): Config => {
  const exported = (loaded as { default?: unknown }).default
  const rawAdapter = isRecord(exported) ? exported["adapter"] : undefined
  const missing = ["units", "looks", "draw"].filter((name) => !isRecord(rawAdapter) || !isFunction(rawAdapter[name]))
  if (!isRecord(exported) || !isRecord(rawAdapter) || missing.length > 0) {
    throw new SetupError(
      `${file} must default-export { adapter } whose adapter has the functions units, looks and draw; missing: ${missing.join(", ")}`,
    )
  }
  const adapter = withoutNulls(rawAdapter, optionalAdapter)
  for (const name of optionalAdapter) {
    if (adapter[name] !== undefined && !isFunction(adapter[name])) throw new SetupError(`${file}: the adapter's ${name} must be a function, or left out`)
  }
  const config: Record<string, unknown> = { ...withoutNulls(exported, optionalTop), adapter }
  for (const name of ["concurrency", "jobs", "cacheMegabytes"] as const) {
    const value = config[name]
    if (value !== undefined && (!Number.isInteger(value) || (value as number) < 1)) {
      throw new SetupError(`${file}: ${name} must be a whole number of at least 1`)
    }
  }
  const seconds = config["timeoutSeconds"]
  if (seconds !== undefined && (typeof seconds !== "number" || !(seconds > 0) || !Number.isFinite(seconds))) {
    throw new SetupError(`${file}: timeoutSeconds must be a number of seconds above 0`)
  }
  const gold = config["gold"]
  if (gold !== undefined && (!Array.isArray(gold) || gold.length === 0 || gold.some((glob) => typeof glob !== "string" || glob === "" || path.isAbsolute(glob)))) {
    throw new SetupError(`${file}: gold must be a list of globs relative to the root, such as ["skiair/**/*.gold.json"]`)
  }
  const leaving = (gold as readonly string[] | undefined)?.find((glob) => glob.split(/[\\/]/).includes(".."))
  if (leaving !== undefined) throw new SetupError(`${file}: the gold glob ${leaving} holds "..", so it can reach outside the root; name the folders inside the root where gold lives`)
  const findings = config["findings"]
  if (findings !== undefined && findings !== "gold" && findings !== "refuse") {
    throw new SetupError(`${file}: findings must be "gold", which keeps a look's findings in its gold, or "refuse", which refuses every finding; got ${JSON.stringify(findings)}`)
  }
  const commands = config["commands"]
  if (commands !== undefined) {
    const names: readonly string[] = ["skiair", ...commandNames]
    if (!isRecord(commands)) throw new SetupError(`${file}: commands must be an object such as { accept: "pnpm skiair:accept" }`)
    for (const [name, words] of Object.entries(commands)) {
      if (!names.includes(name)) throw new SetupError(`${file}: commands names ${name}, which is not ${names.join(", ")}`)
      if (typeof words !== "string" || words.trim() === "" || words.includes("\n")) throw new SetupError(`${file}: commands.${name} must be the words a person types on one line, such as "pnpm skiair:${name}"; got ${JSON.stringify(words)}`)
    }
  }
  const plants = config["plants"]
  if (plants !== undefined && (!Array.isArray(plants) || plants.some((plant) => !isRecord(plant) || typeof plant["id"] !== "string" || plant["id"] === "" || !isFunction(plant["damage"])))) {
    throw new SetupError(`${file}: plants must be a list of { id, damage }, each damage a function`)
  }
  const judges = config["judges"]
  if (judges !== undefined) {
    if (!Array.isArray(judges)) throw new SetupError(`${file}: judges must be a list of { id, vendor, run }`)
    config["judges"] = judges.map((judge: unknown) => (isRecord(judge) ? withoutNulls(judge, optionalJudge) : judge))
  }
  return config as unknown as Config
}

export type Place = { readonly root: string; readonly file: string }

export const configName = (place: Place): string => {
  const inside = path.relative(place.root, place.file)
  return inside === "" || inside.startsWith("..") || path.isAbsolute(inside) ? place.file : inside.split(path.sep).join("/")
}

export const locateProject = (options: { readonly root?: string; readonly config?: string; readonly cwd: string }): Place => {
  const file =
    options.config !== undefined
      ? path.resolve(options.cwd, options.config)
      : findConfig(path.resolve(options.cwd, options.root ?? "."))
  if (file === undefined || !existsSync(file)) {
    throw new SetupError(
      `no ${configNames.join(", ")} found${file === undefined ? ` from ${path.resolve(options.cwd, options.root ?? ".")} up` : ` at ${file}`}; write one whose default export is { adapter }, or pass --config <file>`,
    )
  }
  return { root: options.root !== undefined ? path.resolve(options.cwd, options.root) : path.dirname(file), file }
}

export const loadAt = async (place: Place): Promise<Project> => {
  let loaded: unknown
  try {
    loaded = await import(pathToFileURL(place.file).href)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const typeScript = place.file.endsWith(".ts") || /\.ts\b|TypeScript/.test(reason)
    throw new SetupError(`could not load ${configName(place)}: ${reason}${typeScript ? `\n${typeScriptRule}` : ""}`)
  }
  return { ...place, config: parseConfig(configName(place), loaded) }
}

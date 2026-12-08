import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { threadId } from "node:worker_threads"
import type { Warn } from "./cache.ts"

export type Record = { readonly unit: string; readonly files: readonly string[]; readonly hashes: Readonly<Partial<globalThis.Record<string, string>>> }

const folder = (root: string): string => path.join(root, ".skiair", "reads")

const fileOf = (root: string, unit: string): string => path.join(folder(root), `${createHash("sha256").update(unit).digest("hex").slice(0, 32)}.json`)

export const inRoot = (root: string, file: string): string => path.relative(root, path.resolve(root, file)).split(path.sep).join("/")

const hashOf = (root: string, file: string): string => {
  try {
    return createHash("sha256").update(readFileSync(path.resolve(root, file))).digest("hex")
  } catch {
    return "missing"
  }
}

const changedSince = (root: string, file: string, since: number): boolean => {
  try {
    return statSync(path.resolve(root, file)).mtimeMs >= since
  } catch {
    return false
  }
}

let temporary = 0

export const keepReads = (root: string, unit: string, files: readonly string[] | undefined, since: number, warn?: Warn): void => {
  const target = fileOf(root, unit)
  try {
    if (files === undefined || files.some((file) => changedSince(root, file, since))) {
      rmSync(target, { force: true })
      return
    }
    const sorted = [...new Set(files)].sort()
    const text = `${JSON.stringify({ unit, files: sorted, hashes: Object.fromEntries(sorted.map((file) => [file, hashOf(root, file)])) })}\n`
    try {
      if (readFileSync(target, "utf8") === text) return
    } catch {
      mkdirSync(folder(root), { recursive: true })
    }
    const temp = `${target}.${String(process.pid)}.${String(threadId)}.${String(temporary++)}.tmp`
    writeFileSync(temp, text)
    renameSync(temp, target)
  } catch (error) {
    warn?.(`could not keep what ${unit}'s drawings read in ${folder(root)}: ${error instanceof Error ? error.message : String(error)}; check --changed asks reach for it instead`)
  }
}

export const readsOf = (root: string, unit: string): Record | undefined => {
  try {
    const parsed = JSON.parse(readFileSync(fileOf(root, unit), "utf8")) as Partial<Record>
    if (parsed.unit !== unit || !Array.isArray(parsed.files) || typeof parsed.hashes !== "object" || parsed.hashes === null) return undefined
    return parsed as Record
  } catch {
    return undefined
  }
}

export const staleReads = (root: string, record: Record, seen: Map<string, string>): boolean =>
  record.files.some((file) => {
    const hash = seen.get(file) ?? hashOf(root, file)
    seen.set(file, hash)
    return record.hashes[file] !== hash
  })

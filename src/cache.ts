import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import path from "node:path"
import { threadId } from "node:worker_threads"
import { gunzipSync, gzipSync } from "node:zlib"
import { digestOf, type Digest } from "./digest.ts"

export type Warn = (line: string) => void

export const cacheDir = (root: string): string => path.join(root, ".skiair", "cache")

export const defaultCacheMegabytes = 256

const fileOf = (root: string, digest: Digest, extension: string): string =>
  path.join(cacheDir(root), `${digest.slice("sha256:".length)}.${extension}`)

const reason = (error: unknown): string => (error as { code?: string }).code ?? (error instanceof Error ? error.message : String(error))

const named = (digest: Digest): string => digest.slice(0, 19)

let temporary = 0

const keep = (file: string, content: () => string | Uint8Array, warn: Warn | undefined): boolean => {
  const temp = `${file}.${String(process.pid)}.${String(threadId)}.${String(temporary++)}.tmp`
  try {
    if (existsSync(file)) {
      const now = new Date()
      utimesSync(file, now, now)
      return false
    }
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(temp, content())
    renameSync(temp, file)
    return true
  } catch (error) {
    discard(temp)
    if (existsSync(file)) return false
    warn?.(`could not write the cache in ${path.dirname(file)}: ${reason(error)}; answers are not affected`)
    return false
  }
}

export const keepData = (root: string, digest: Digest, canonicalText: string, warn?: Warn): boolean =>
  keep(fileOf(root, digest, "json.gz"), () => gzipSync(canonicalText, { level: 6 }), warn)

export const keepImage = (root: string, digest: Digest, png: Uint8Array, warn?: Warn): boolean =>
  keep(fileOf(root, digest, "png"), () => png, warn)

const discard = (file: string): void => {
  try {
    rmSync(file, { force: true })
  } catch {
    return
  }
}

export const cachedData = (root: string, digest: Digest, warn?: Warn): unknown => {
  const file = fileOf(root, digest, "json.gz")
  let text: string
  try {
    if (!existsSync(file)) return undefined
    text = gunzipSync(readFileSync(file)).toString("utf8")
  } catch (error) {
    warn?.(`the cached drawing ${named(digest)} could not be read (${reason(error)}), so it was removed`)
    discard(file)
    return undefined
  }
  if (digestOf(text) !== digest) {
    warn?.(`the cached drawing ${named(digest)} does not match its digest, so it was removed`)
    discard(file)
    return undefined
  }
  return JSON.parse(text) as unknown
}

export const cachedImage = (root: string, digest: Digest, warn?: Warn): Uint8Array | undefined => {
  const file = fileOf(root, digest, "png")
  try {
    return existsSync(file) ? readFileSync(file) : undefined
  } catch (error) {
    warn?.(`the cached image ${named(digest)} could not be read (${reason(error)})`)
    return undefined
  }
}

export const pruneCache = (
  root: string,
  megabytes: number,
  needed: ReadonlySet<Digest> = new Set(),
  warn?: Warn,
): { readonly bytes: number; readonly removed: number } => {
  const dir = cacheDir(root)
  try {
    if (!existsSync(dir)) return { bytes: 0, removed: 0 }
    const files = readdirSync(dir).flatMap((name) => {
      if (name.endsWith(".tmp")) return []
      const file = path.join(dir, name)
      try {
        const { size, mtimeMs } = statSync(file)
        return [{ file, size, mtimeMs, digest: `sha256:${name.slice(0, name.indexOf("."))}` as Digest }]
      } catch {
        return []
      }
    })
    let bytes = files.reduce((sum, file) => sum + file.size, 0)
    let removed = 0
    for (const file of files.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (bytes <= megabytes * 1024 * 1024) break
      if (needed.has(file.digest)) continue
      rmSync(file.file, { force: true })
      bytes -= file.size
      removed++
    }
    return { bytes, removed }
  } catch (error) {
    warn?.(`could not trim the cache in ${dir}: ${reason(error)}; answers are not affected`)
    return { bytes: 0, removed: 0 }
  }
}

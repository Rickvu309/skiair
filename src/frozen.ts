import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

export const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

export const frozenDir = (kind: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), `skiair-${kind}-`))
  mkdirSync(path.join(dir, "images"))
  return dir
}

export type Hashes = ReadonlyMap<string, string>

export const writeImages = (dir: string, images: readonly (readonly [string, Uint8Array])[]): Hashes => {
  const hashes = new Map<string, string>()
  for (const [name, bytes] of images) {
    const file = path.join(dir, "images", `${name}.png`)
    writeFileSync(file, bytes)
    hashes.set(file, sha(bytes))
  }
  return hashes
}

export const tampered = (hashes: Hashes): string[] =>
  [...hashes].flatMap(([file, hash]) => {
    try {
      return sha(readFileSync(file)) === hash ? [] : [`${path.basename(file)} changed while the judge ran`]
    } catch {
      return [`${path.basename(file)} is gone after the judge ran`]
    }
  })

const words = (text: string): string[] => text.trim().split(/\s+/).filter((word) => word !== "")

export type Evidence = { readonly where: string; readonly group: string; readonly evidence: unknown }

export const evidenceProblems = (items: readonly Evidence[]): string[] => {
  const seen = new Map<string, string>()
  return items.flatMap(({ where, group, evidence }) => {
    const said = typeof evidence === "string" ? words(evidence) : []
    if (said.length < 5) return [`${where}: evidence needs at least five words`]
    const text = said.join(" ").toLowerCase()
    const first = seen.get(text)
    if (first !== undefined && first !== group) return [`${where}: evidence repeats ${first} word for word`]
    if (first === undefined) seen.set(text, group)
    return []
  })
}

export const asked = async <T>(work: () => Promise<T>): Promise<{ readonly given: T } | { readonly problems: string[] }> => {
  try {
    return { given: await work() }
  } catch (error) {
    return { problems: [`the judge threw: ${error instanceof Error ? error.message : String(error)}`] }
  }
}

const signature = [137, 80, 78, 71, 13, 10, 26, 10]

export const isPng = (bytes: Uint8Array): boolean => signature.every((byte, index) => bytes[index] === byte)

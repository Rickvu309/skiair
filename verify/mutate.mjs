import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

const swap = (file, from, to) => {
  const at = path.join(import.meta.dirname, "..", "src", file)
  const text = readFileSync(at, "utf8")
  if (!text.includes(from)) throw new Error(`${file} does not hold: ${from}`)
  writeFileSync(at, text.replace(from, to))
  console.log(`mutated ${file}: ${from} -> ${to}`)
}

const mutants = {
  noop: () => swap("lock.ts", "(windows ? takeHandle(lock) : takeLock(lock, me))", "(windows ? true : takeLock(lock, me))"),
  noretry: () => swap("files.ts", "if (!held(error) || waited > limit) throw error", "throw error"),
  noprove: () => swap("lock.ts", "  if (alone) return\n", "  if (alone || lock !== '') return\n"),
}

mutants[process.argv[2]]()

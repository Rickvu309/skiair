import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const repo = path.resolve(import.meta.dirname, "..")
const bin = path.join(repo, "bin", "skiair.js")
const times = Number(process.argv[2] ?? "3")

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=speed", "-c", "user.email=speed@example.com", ...args], { cwd })

const timed = (label, run) => {
  const seconds = []
  for (let round = 0; round < times; round++) {
    const start = performance.now()
    run()
    seconds.push((performance.now() - start) / 1000)
  }
  console.log(`${label}: ${seconds.map((each) => each.toFixed(2)).join(", ")} s`)
}

const skiair = (cwd, ...args) => {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8" })
  if (result.status !== 0 && result.status !== 1) throw new Error(`skiair ${args.join(" ")} exited ${String(result.status)}\n${result.stdout}\n${result.stderr}`)
  return result
}

const copy = (example) => {
  const dir = mkdtempSync(path.join(tmpdir(), "skiair-speed-"))
  cpSync(path.join(repo, "examples", example), dir, { recursive: true })
  writeFileSync(path.join(dir, ".gitignore"), ".skiair\n")
  git(dir, "init", "-q", "-b", "main")
  return dir
}

console.log(`${process.platform} ${process.arch}, Node ${process.version}`)
timed("spawn node -e \"\"", () => spawnSync(process.execPath, ["-e", ""]))
timed("spawn git --version", () => spawnSync("git", ["--version"]))

const synthetic = copy("synthetic")
skiair(synthetic, "accept", "--all")
git(synthetic, "add", "-A")
git(synthetic, "commit", "-qm", "gold")
timed("check, synthetic, 3,000 drawings", () => {
  const result = skiair(synthetic, "check")
  if (result.status !== 0) throw new Error(result.stdout)
})

const shapes = copy("shapes")
writeFileSync(
  path.join(shapes, "skiair.config.mjs"),
  `import { adapter } from "./adapter.ts"
const judge = (id, vendor) => ({ id, vendor, run: async () => ({}), compare: async (batch) => Object.fromEntries(batch.pairs.map((pair) => [pair.pair, { pick: "left", evidence: id + " looked at " + pair.pair + " with care" }])) })
export default { adapter, judges: [judge("a", "v1"), judge("b", "v2")] }
`,
)
skiair(shapes, "accept", "--all")
git(shapes, "add", "-A")
git(shapes, "commit", "-qm", "gold")
const unit = path.join(shapes, "units", "button.json")
writeFileSync(unit, readFileSync(unit, "utf8").replace('"#3b82f6"', '"#60a5fa"'))
timed("compare, shapes, base drawn in a scratch checkout", () => {
  const result = skiair(shapes, "compare", "shapes/button", "--seed", "1")
  if (!/0 from the cache, [1-9]\d* drawn in a scratch checkout/.test(result.stdout)) throw new Error(result.stdout)
})

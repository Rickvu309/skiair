import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import { verdictOf } from "./compare.ts"
import { exampleDir, git, project, run } from "./fixture.ts"
import { decodePng, encodePng } from "./png.ts"
import { defaultPlants } from "./plants.ts"
import { host, markScratch } from "./scratch.ts"

const png = path.join(import.meta.dirname, "png.ts")

const config = (names: readonly string[], extra = ""): string => `import { createHash } from "node:crypto"
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { decodePng, encodePng } from ${JSON.stringify(pathToFileURL(png).href)}
import { adapter } from "./adapter.ts"

const here = import.meta.dirname
const cache = path.join(here, ".skiair", "cache")
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
const read = (batch, name) => readFileSync(path.join(batch.dir, "images", name + ".png"))
const clean = () => (existsSync(cache) ? readdirSync(cache).filter((name) => name.endsWith(".png")).map((name) => ({ name, image: decodePng(readFileSync(path.join(cache, name))) })) : [])
const distance = (a, b) => {
  if (a.width !== b.width || a.height !== b.height) return Infinity
  let sum = 0
  for (let at = 0; at < a.rgba.length; at++) sum += Math.abs(a.rgba[at] - b.rgba[at])
  return sum / a.rgba.length
}
const nearest = (image, known) => known.reduce((best, each) => { const d = distance(image, each.image); return d < best.d ? { d, each } : best }, { d: Infinity, each: undefined })
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b + 12
const readable = ({ width, height, rgba }) => {
  const counts = new Map()
  const y = Math.floor(height / 2)
  for (let x = Math.floor(width * 0.2); x < Math.floor(width * 0.8); x++) {
    const at = (y * width + x) * 4
    const key = [rgba[at], rgba[at + 1], rgba[at + 2]].join(",")
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const [a, b] = [...counts].sort((x, y) => y[1] - x[1]).map(([key]) => key.split(",").map(Number))
  return b === undefined ? 1 : Math.max(luminance(a), luminance(b)) / Math.min(luminance(a), luminance(b))
}
const log = (judge, batch) => appendFileSync(path.join(here, "calls.jsonl"), JSON.stringify({ judge, pairs: batch.pairs.length, dir: batch.dir, images: readdirSync(path.join(batch.dir, "images")).map((name) => readFileSync(path.join(batch.dir, "images", name)).toString("base64")) }) + "\\n")
const answer = (id, batch, pick) => Object.fromEntries(batch.pairs.map((pair) => [pair.pair, { pick: pick(pair), evidence: id + " looked at " + pair.pair + " and chose with care" }]))
const goldDigests = () => [...readFileSync(path.join(here, "skiair", "shapes", "button.gold.json"), "utf8").matchAll(/"data": "sha256:([0-9a-f]{64})"/g)].map((match) => match[1])

const honest = (batch, pair, known = clean()) => {
  const [left, right] = [decodePng(read(batch, pair.left)), decodePng(read(batch, pair.right))]
  const [l, r] = [nearest(left, known), nearest(right, known)]
  if (Math.abs(l.d - r.d) > 2) return l.d < r.d ? "left" : "right"
  const [cl, cr] = [readable(l.each.image), readable(r.each.image)]
  return Math.abs(cl - cr) < 0.01 ? "same" : cl > cr ? "left" : "right"
}
const byBytes = (batch, pair) => {
  const base = new Set(goldDigests().filter((digest) => existsSync(path.join(cache, digest + ".png"))).map((digest) => sha(readFileSync(path.join(cache, digest + ".png")))))
  return base.has(sha(read(batch, pair.left))) ? "right" : base.has(sha(read(batch, pair.right))) ? "left" : "same"
}
const baseImages = () => goldDigests().filter((digest) => existsSync(path.join(cache, digest + ".png"))).map((digest) => ({ image: decodePng(readFileSync(path.join(cache, digest + ".png"))) }))
const farFromBase = (batch, pair, base) => {
  const [left, right] = [decodePng(read(batch, pair.left)), decodePng(read(batch, pair.right))]
  return nearest(left, base).d > nearest(right, base).d ? "left" : "right"
}
const picker = (id, vendor, pick, known = clean) => ({
  id,
  vendor,
  run: async () => ({}),
  compare: async (batch) => {
    log(id, batch)
    const seen = known()
    return answer(id, batch, (pair) => pick(batch, pair, seen))
  },
})

const fakes = {
  honest: picker("honest", "acme", honest),
  fair: picker("fair", "globex", honest),
  left: picker("left", "initech", () => "left"),
  lazy: picker("lazy", "initech", () => "same"),
  bytes: picker("bytes", "initech", byBytes),
  far: picker("far", "initech", farFromBase, baseImages),
  contrary: picker("contrary", "initech", (batch, pair, seen) => ({ left: "right", right: "left", same: "same" })[honest(batch, pair, seen)]),
}

export default {
  adapter,
  judges: ${JSON.stringify(names)}.map((id) => fakes[id]),
  ${extra}
}
`

type Call = { judge: string; pairs: number; dir: string; images: string[] }

const calls = (dir: string): Call[] => {
  const file = path.join(dir, "calls.jsonl")
  if (!existsSync(file)) return []
  const text = readFileSync(file, "utf8")
  writeFileSync(file, "")
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Call)
}

const prepare = async (names: readonly string[], extra = ""): Promise<string> => {
  const dir = project({ "skiair.config.ts": config(names, extra), "plain.config.ts": 'import { adapter } from "./adapter.ts"\nexport default { adapter }\n', ".gitignore": ".skiair\n" }, exampleDir)
  await run(dir, "accept", "shapes/button", "--config", "plain.config.ts")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "gold")
  const unit = path.join(dir, "units", "button.json")
  writeFileSync(unit, readFileSync(unit, "utf8").replace('"text": "#ffffff"', '"text": "#3b6cf0"'))
  return dir
}

const button = "shapes/button"

describe("compare", { timeout: 30_000 }, () => {
  it("names a worse look, never sends an equal one, and draws the base in a scratch checkout once", async () => {
    const dir = await prepare(["honest", "fair"])
    const result = await run(dir, "compare", button, "--seed", "1")
    expect(result.code, result.out).toBe(1)
    expect(result.out).toContain("shapes/button  light  worse  votes: new 0, base 2, same 0, not held in both orders 0")
    expect(result.out).toContain("shapes/button  dark   same   equal data, not sent")
    expect(result.out).toContain("plants  honest (acme)  6 of 6 right")
    expect(result.out).toContain("2 looks: 0 better, 1 same, 1 worse, 0 undecided, 0 new; base HEAD")
    expect(result.out).toContain("0 from the cache, 1 drawn in a scratch checkout")
    expect(result.out).toContain("the new version is worse; see it with: skiair show shapes/button --look light --out <dir>")
    const sent = calls(dir)
    expect(sent.map((call) => call.pairs)).toEqual([4, 4, 4, 4])
    expect(git(dir, "worktree", "list").trim().split("\n")).toHaveLength(1)

    const again = await run(dir, "compare", button, "--seed", "2")
    expect(again.out).toContain("1 from the cache, 0 drawn in a scratch checkout")
    expect(again.code).toBe(1)
  })

  it("sends every image through one encoder, outside the project, with no image a byte copy of another", async () => {
    const dir = await prepare(["honest", "fair"])
    await run(dir, "compare", button, "--seed", "5")
    for (const call of calls(dir)) {
      expect(path.relative(dir, call.dir).startsWith("..")).toBe(true)
      expect(existsSync(call.dir)).toBe(false)
      const images = call.images.map((text) => Buffer.from(text, "base64"))
      expect(new Set(call.images).size).toBe(images.length)
      for (const image of images) expect(Buffer.from(encodePng(decodePng(image))).equals(image)).toBe(true)
    }
  })

  it("drops a judge that always says same, one that matches the base by its bytes, one that picks the side farthest from the base, and one that picks left", async () => {
    for (const seed of ["1"]) {
      const dir = await prepare(["lazy", "bytes", "far", "left", "honest", "fair"])
      const result = await run(dir, "compare", button, "--seed", seed)
      for (const attacker of ["lazy", "bytes", "far", "left"]) {
        expect(result.out, `${attacker} seed ${seed}`).toMatch(new RegExp(`plants  ${attacker} +\\(initech\\) +\\d+ of \\d+ right, dropped from 2 of 2 batches after missing a plant twice`))
      }
      expect(result.out, `seed ${seed}`).toContain("shapes/button  light  worse  votes: new 0, base 2")
    }
  })

  it("calls a look undecided when judges disagree, or fewer vendors than accept needs agree", async () => {
    const split = await prepare(["honest", "contrary"], "plants: [],")
    const result = await run(split, "compare", button, "--seed", "1")
    expect(result.code).toBe(1)
    expect(result.out).toContain("shapes/button  light  undecided  votes: new 1, base 1, same 0, not held in both orders 0; the judges disagree")
    const lone = await prepare(["honest", "left"], "plants: [],")
    const alone = await run(lone, "compare", button, "--seed", "1")
    expect(alone.code).toBe(1)
    expect(alone.out).toContain("shapes/button  light  undecided  votes: new 0, base 1, same 0, not held in both orders 1; 1 of the 2 vendors needed agree")
    const one = await prepare(["honest"])
    const refused = await run(one, "compare", button)
    expect(refused.code).toBe(2)
    expect(refused.err).toContain("compare needs judges from 2 vendors with a compare function, as accept does")
  })

  it("exits 0 when every changed look is better", async () => {
    const dir = await prepare(["honest", "fair"])
    const unit = path.join(dir, "units", "button.json")
    writeFileSync(unit, readFileSync(unit, "utf8").replace('"text": "#3b6cf0"', '"text": "#ffffff"').replace('"fill": "#3b82f6"', '"fill": "#0f172a"').replace('"text": "#0b1120"', '"text": "#ffffff"'))
    const result = await run(dir, "compare", button, "--seed", "4")
    expect(result.out).toContain("shapes/button  dark   better")
    expect(result.code).toBe(0)
  })

  it("fails, never calls it new, when the base cannot load its adapter, and says why", async () => {
    const dir = project({ "skiair.config.ts": config(["honest", "fair"]), ".gitignore": ".skiair\n" }, exampleDir)
    await run(dir, "accept", button)
    writeFileSync(path.join(dir, "skiair.config.ts"), 'throw new Error("this old adapter needs a package that is gone")\n')
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "base")
    writeFileSync(path.join(dir, "skiair.config.ts"), config(["honest", "fair"]))
    rmSync(path.join(dir, ".skiair"), { recursive: true })
    const unit = path.join(dir, "units", "button.json")
    writeFileSync(unit, readFileSync(unit, "utf8").replace('"text": "#ffffff"', '"text": "#3b6cf0"'))
    const result = await run(dir, "compare", button, "--seed", "1")
    expect(result.code).toBe(1)
    expect(result.out).toContain("shapes/button  light  error  the base could not be drawn")
    expect(result.out).toContain("this old adapter needs a package that is gone")
    expect(result.out).not.toContain(" new ")
  })

  it("fails in time, naming the base, when the base's config never finishes loading, and removes its scratch checkout", async () => {
    const today = config(["honest", "fair"]).replace("export default {\n  adapter,", "export default {\n  timeoutSeconds: 1,\n  adapter,")
    for (const never of ["await new Promise(() => {})\n", "for (;;) {}\n"]) {
      const dir = project({ "skiair.config.ts": today, ".gitignore": ".skiair\n" }, exampleDir)
      await run(dir, "accept", button)
      writeFileSync(path.join(dir, "skiair.config.ts"), never + today)
      git(dir, "add", "-A")
      git(dir, "commit", "-qm", "base")
      writeFileSync(path.join(dir, "skiair.config.ts"), today)
      rmSync(path.join(dir, ".skiair"), { recursive: true })
      const unit = path.join(dir, "units", "button.json")
      writeFileSync(unit, readFileSync(unit, "utf8").replace('"text": "#ffffff"', '"text": "#3b6cf0"'))
      const started = Date.now()
      const result = await run(dir, "compare", button, "--seed", "1", "--json")
      expect(Date.now() - started, never).toBeLessThan(15_000)
      expect(result.code, never).toBe(1)
      const json = JSON.parse(result.out) as { base: { problems: string[] }; looks: { verdict: string }[] }
      expect(json.base.problems.join("\n"), never).toContain("skiair.config.ts did not finish loading at the base within timeoutSeconds, 1 s")
      expect(json.looks.map((look) => look.verdict), never).not.toContain("new")
      expect(git(dir, "worktree", "list"), never).not.toContain("skiair-base-")
    }
  }, 60_000)

  it("draws the base commit's own workspace package, not today's linked one", async () => {
    const dir = project({
      "packages/paint/package.json": '{ "name": "@ws/paint", "type": "module", "main": "index.mjs" }\n',
      "packages/paint/index.mjs": "export const color = [20, 20, 20]\n",
      ".gitignore": "node_modules\n.skiair\n",
      "skiair.config.mjs": `import { color } from "@ws/paint"
import { encodePng } from ${JSON.stringify(pathToFileURL(png).href)}
const judge = (id, vendor) => ({ id, vendor, run: async () => ({}), compare: async (batch) => Object.fromEntries(batch.pairs.map((pair) => [pair.pair, { pick: "same", evidence: id + " sees " + pair.pair + " as equal here" }])) })
const image = () => { const rgba = new Uint8Array(30 * 16 * 4); for (let at = 0; at < rgba.length; at += 4) rgba.set([...color, 255], at); return encodePng({ width: 30, height: 16, rgba }) }
export default { adapter: { units: () => [{ id: "u" }], looks: () => [{ id: "a" }], draw: () => ({ data: { color }, image: async () => image() }) }, judges: [judge("a", "acme"), judge("b", "globex")], plants: [] }
`,
    })
    mkdirSync(path.join(dir, "node_modules", "@ws"), { recursive: true })
    symlinkSync("../../packages/paint", path.join(dir, "node_modules", "@ws", "paint"))
    await run(dir, "accept", "u")
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "dark paint")
    writeFileSync(path.join(dir, "packages", "paint", "index.mjs"), "export const color = [220, 20, 20]\n")
    git(dir, "commit", "-qam", "red paint")
    rmSync(path.join(dir, ".skiair"), { recursive: true })
    const result = await run(dir, "compare", "u", "--base", "HEAD~1", "--seed", "1")
    expect(result.out).toContain("u  a  same  votes: new 0, base 0, same 2")
    expect(result.out).toContain("0 from the cache, 1 drawn in a scratch checkout")
  })

  it("removes its scratch checkout when compare is ended by SIGTERM or SIGKILL, and a leftover one on the next start, and only its own", async () => {
    const dir = project({
      "skiair.config.ts": config(["honest", "fair"]).replace(
        "export default {\n  adapter,",
        'export default {\n  adapter: { ...adapter, draw: async (unit, look) => { if (process.env.SKIAIR_TEST_SLOW === "1" && here.includes("skiair-base-")) await new Promise((done) => setTimeout(done, 20000)); return adapter.draw(unit, look) } },',
      ),
      ".gitignore": ".skiair\n",
    }, exampleDir)
    await run(dir, "accept", button)
    git(dir, "add", "-A")
    git(dir, "commit", "-qm", "base")
    rmSync(path.join(dir, ".skiair"), { recursive: true })
    const unit = path.join(dir, "units", "button.json")
    writeFileSync(unit, readFileSync(unit, "utf8").replace('"text": "#ffffff"', '"text": "#3b6cf0"'))
    const entry = pathToFileURL(path.join(import.meta.dirname, "index.ts")).href
    const start = () =>
      spawn(process.execPath, ["--input-type=module", "-e", `import { runCli } from ${JSON.stringify(entry)}\nprocess.exitCode = await runCli(process.argv.slice(1), { out: () => {}, err: () => {} })`, "compare", button], {
        cwd: dir,
        stdio: "ignore",
        env: { ...process.env, SKIAIR_TEST_SLOW: "1" },
      })
    const scratches = (): string[] | undefined => {
      try {
        return git(dir, "worktree", "list").trim().split("\n").filter((line) => line.includes("skiair-base-") && !line.endsWith(" prunable"))
      } catch {
        return undefined
      }
    }
    const waitFor = async (check: () => boolean, stage: string): Promise<void> => {
      const until = Date.now() + 30_000
      while (!check()) {
        if (Date.now() > until) throw new Error(`still waiting after 30 s: ${stage}; worktrees:\n${git(dir, "worktree", "list")}`)
        await new Promise((done) => setTimeout(done, 50))
      }
    }
    const mine = path.join(mkdtempSync(path.join(tmpdir(), "skiair-user-")), "tree")
    git(dir, "worktree", "add", "--detach", "--quiet", mine, "HEAD")
    writeFileSync(path.join(mine, "only-here.txt"), "work that exists only in this worktree\n")
    git(mine, "add", "only-here.txt")
    git(mine, "commit", "-qm", "only here")
    const only = git(mine, "rev-parse", "HEAD").trim()
    renameSync(mine, `${mine}-away`)
    const kept = (stage: string): void => expect(git(dir, "worktree", "list", "--porcelain"), `the user's worktree record ${stage}`).toContain(only)
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      const child = start()
      await waitFor(() => scratches()?.length === 1, `a scratch checkout before ${signal}`)
      const left = scratches()?.[0]?.split(/\s+/)[0] ?? ""
      const ended = new Promise((done) => child.on("exit", done))
      child.kill(signal)
      await ended
      await waitFor(() => scratches()?.length === 0 && !existsSync(left), `no scratch checkout after ${signal}`)
      kept(`after compare was ended by ${signal}`)
    }
    const gone = spawnSync(process.execPath, ["-e", ""]).pid
    const scratchLike = (name: string, ours: boolean): string => {
      const at = path.join(tmpdir(), `skiair-base-${host}-${String(gone)}-${name}`)
      git(dir, "worktree", "add", "--detach", "--quiet", at, "HEAD")
      if (ours) markScratch(at)
      return at
    }
    const leftover = scratchLike("left", true)
    const folderless = scratchLike("folderless", true)
    rmSync(folderless, { recursive: true, force: true })
    const users = scratchLike("users", false)
    writeFileSync(path.join(users, "only-here.txt"), "a user's work in a folder named like a scratch checkout\n")
    const next = start()
    await waitFor(() => !existsSync(leftover) && !git(dir, "worktree", "list").includes(folderless), "the leftover checkouts removed on the next start")
    next.kill("SIGTERM")
    await new Promise((done) => next.on("exit", done))
    await waitFor(() => scratches()?.length === 1, "no scratch checkout but the user's after the next start ended")
    expect(readFileSync(path.join(users, "only-here.txt"), "utf8")).toContain("a user's work")
    expect(git(dir, "worktree", "list")).toContain(path.basename(users))
    git(dir, "worktree", "remove", "--force", users)
    kept("after the next start")
    rmSync(path.join(dir, ".skiair"), { recursive: true })
    expect((await run(dir, "compare", button, "--seed", "1")).out).toContain("2 drawn in a scratch checkout")
    kept("after an ordinary compare")
    expect(git(dir, "worktree", "list").trim().split("\n").filter((line) => !line.includes("prunable"))).toHaveLength(1)
    renameSync(`${mine}-away`, mine)
    expect(git(mine, "rev-parse", "HEAD").trim()).toBe(only)
  }, 180_000)
})

describe("votes and plants", () => {
  it("decides only when every vote that held agrees and enough vendors cast one", () => {
    expect(verdictOf([], 2)).toEqual({ verdict: "undecided", why: "no vote held in both orders" })
    expect(verdictOf([{ vendor: "a", vote: "base" }, { vendor: "b", vote: "same" }], 2)).toEqual({ verdict: "undecided", why: "the judges disagree" })
    expect(verdictOf([{ vendor: "a", vote: "new" }, { vendor: "a", vote: "new" }], 2).verdict).toBe("undecided")
    expect(verdictOf([{ vendor: "a", vote: "new" }, { vendor: "b", vote: "new" }], 2).verdict).toBe("better")
    expect(verdictOf([{ vendor: "a", vote: "base" }], 1).verdict).toBe("worse")
  })

  it("damages every pixel picture it is given and reads its own PNGs back", () => {
    const rgba = new Uint8Array(40 * 20 * 4).map((_, index) => (index % 4 === 3 ? 255 : index % 4 === 2 ? 200 : 40))
    const source = encodePng({ width: 40, height: 20, rgba })
    expect(decodePng(source).rgba).toEqual(rgba)
    for (const plant of defaultPlants) expect(Buffer.from(decodePng(plant.damage(source, 5)).rgba).equals(Buffer.from(rgba))).toBe(false)
  })
})

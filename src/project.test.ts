import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { node, project, run } from "./fixture.ts"

const adapter = `
import { readFileSync } from "node:fs"
const units = [{ id: "a/ok" }, { id: "a/broken" }, { id: "b/ok" }]
const looks = () => JSON.parse(readFileSync(new URL("looks.json", import.meta.url), "utf8"))
export default {
  adapter: {
    units: () => units,
    looks,
    draw: async (unit, look) => {
      if (unit.id === "a/broken" && look.id === "two") throw new Error("ran out of ink")
      return { data: { unit: unit.id, look: look.id } }
    },
    goldPath: (unit) => \`gold/\${unit.id.replace("/", "-")}.json\`,
  },
  concurrency: 2,
  gold: ["gold/*.json"],
}
`

const looks = JSON.stringify([{ id: "one" }, { id: "two" }])

describe("a project", () => {
  it("reports an adapter error for one unit and draws the others", async () => {
    const dir = project({ "skiair.config.mjs": adapter, "looks.json": looks })
    const checked = await run(dir, "check")
    expect(checked.code).toBe(1)
    expect(checked.out).toContain("error  a/broken  two  ran out of ink")
    expect(checked.out).toContain("6 drawings in 3 units: 5 new, 1 error")
    expect(checked.out).toContain("fix the adapter, then run: skiair check a/broken")

    const accepted = await run(dir, "accept", "a/*")
    expect(accepted.code).toBe(1)
    expect(accepted.out).toContain("2 looks accepted, 1 gold files written")
    const gold = JSON.parse(readFileSync(path.join(dir, "gold", "a-ok.json"), "utf8")) as { looks: Record<string, unknown> }
    expect(Object.keys(gold.looks)).toEqual(["one", "two"])
  })

  it("drops a look the adapter no longer draws when accepted", async () => {
    const dir = project({ "skiair.config.mjs": adapter, "looks.json": looks })
    await run(dir, "accept", "b/ok")
    writeFileSync(path.join(dir, "looks.json"), JSON.stringify([{ id: "one" }]))
    const checked = await run(dir, "check", "b/ok", "--config", "skiair.config.mjs")
    expect(checked.out).toContain("gone  b/ok  two")
    await run(dir, "accept", "b/ok")
    expect((await run(dir, "check", "b/ok")).code).toBe(0)
  })

  it("says what to do when the config cannot load", async () => {
    const missing = await run(project({ "README.md": "" }), "list")
    expect(missing.code).toBe(2)
    expect(missing.err).toContain("write one whose default export is { adapter }, or pass --config <file>")

    const typescript = node(project({ "skiair.config.ts": "enum Look { A }\nexport default { adapter: Look }\n" }), "list")
    expect(typescript.code).toBe(2)
    expect(typescript.err).toContain("could not load")
    expect(typescript.err).toContain("use only erasable syntax")

    const shapeless = await run(project({ "skiair.config.mjs": "export default { adapter: { units: () => [] } }\n" }), "list")
    expect(shapeless.err).toContain("missing: looks, draw")
  })

  it("loads a TypeScript config with types", async () => {
    const dir = project({
      "skiair.config.ts": `import type { Unit } from "skiair"\nconst unit: Unit = { id: "t" }\nexport default { adapter: { units: () => [unit], looks: () => [{ id: "x" }], draw: () => ({ data: 1 }) } }\n`,
    })
    expect(node(dir, "list", "--json")).toMatchObject({ code: 0, out: expect.stringContaining('"id": "t"') as unknown })
  })
})

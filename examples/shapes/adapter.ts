import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import type { Adapter, Card, Finding, Look, Unit } from "skiair"
import { glyphHeight, glyphWidth, inked } from "./font.ts"
import { png, rgba, type Rgba } from "./png.ts"

type Shape = {
  readonly kind: string
  readonly label: string
  readonly width: number
  readonly height: number
  readonly radius: number
  readonly looks: Readonly<Record<string, { readonly page: string; readonly fill: string; readonly text: string }>>
}

const folder = path.join(import.meta.dirname, "units")
const cards = path.join(import.meta.dirname, "cards")
const glyph = 7
const padding = 12
const margin = 12
const scale = 2

const shapeOf = (unit: Unit): Shape =>
  JSON.parse(readFileSync(path.join(folder, `${unit.id.slice("shapes/".length)}.json`), "utf8")) as Shape

const inside = (shape: Shape, x: number, y: number): boolean => {
  const r = shape.radius
  const cx = Math.min(Math.max(x, r), shape.width - r)
  const cy = Math.min(Math.max(y, r), shape.height - r)
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
}

const picture = (shape: Shape, page: Rgba, fill: Rgba, text: Rgba): Uint8Array => {
  const left = (shape.width - shape.label.length * glyph + (glyph - glyphWidth)) / 2
  const top = (shape.height - glyphHeight) / 2
  const letter = (x: number, y: number): boolean => {
    const column = Math.floor(x - left)
    const index = Math.floor(column / glyph)
    return y >= top && y < top + glyphHeight && column >= 0 && index < shape.label.length && inked(shape.label[index] ?? " ", column % glyph, Math.floor(y - top))
  }
  return png((shape.width + 2 * margin) * scale, (shape.height + 2 * margin) * scale, (px, py) => {
    const x = px / scale - margin
    const y = py / scale - margin
    if (!inside(shape, x + 0.25, y + 0.25)) return page
    return letter(x, y) ? text : fill
  })
}

export const adapter: Adapter = {
  units: () =>
    readdirSync(folder)
      .filter((file) => file.endsWith(".json"))
      .sort()
      .map((file) => ({ id: `shapes/${file.slice(0, -".json".length)}`, kind: "component" })),
  looks: (unit: Unit): Look[] => Object.keys(shapeOf(unit).looks).map((id) => ({ id })),
  draw: (unit, look) => {
    const shape = shapeOf(unit)
    const colors = shape.looks[look.id]
    if (colors === undefined) throw new Error(`${unit.id} has no look ${look.id}`)
    const textWidth = shape.label.length * glyph
    const findings: Finding[] =
      textWidth > shape.width - 2 * padding
        ? [{ code: "overflow", message: `label needs ${String(textWidth)}px, the box gives ${String(shape.width - 2 * padding)}px`, at: "label" }]
        : []
    return {
      data: {
        box: { width: shape.width, height: shape.height, radius: shape.radius },
        page: colors.page,
        fill: colors.fill,
        label: { text: shape.label, color: colors.text, width: textWidth },
      },
      findings,
      image: async () => picture(shape, rgba(colors.page), rgba(colors.fill), rgba(colors.text)),
      measures: () => ({ "label-room": shape.width - 2 * padding - textWidth, corners: [shape.radius, shape.radius, shape.radius, shape.radius] }),
    }
  },
  card: (unit) => {
    const file = path.join(cards, `${unit.id.slice("shapes/".length)}.json`)
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Card) : undefined
  },
  reach: (files) => {
    const ids: string[] = []
    for (const file of files) {
      const match = /(?:^|\/)(?:units|cards)\/([^/]+)\.json$/.exec(file)
      if (match === null) return undefined
      ids.push(`shapes/${match[1] ?? ""}`)
    }
    return ids
  },
}

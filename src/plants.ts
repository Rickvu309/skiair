import { decodePng, encodePng, type Pixels } from "./png.ts"
import { seeded } from "./rand.ts"
import type { Plant } from "./types.ts"

const changed = (png: Uint8Array, each: (pixels: Pixels, out: Uint8Array) => void): Uint8Array => {
  const pixels = decodePng(png)
  const out = new Uint8Array(pixels.rgba)
  each(pixels, out)
  return encodePng({ ...pixels, rgba: out })
}

const band: Plant = {
  id: "band",
  damage: (png, seed) =>
    changed(png, ({ width, height, rgba }, out) => {
      const random = seeded(seed)
      const top = Math.floor(height * (0.3 + 0.2 * random()))
      const rows = Math.max(2, Math.floor(height * 0.2))
      const shift = Math.max(4, Math.floor(width * (0.12 + 0.08 * random())))
      for (let y = top; y < Math.min(height, top + rows); y++) {
        for (let x = 0; x < width; x++) {
          const from = x - shift
          const at = (y * width + x) * 4
          if (from < 0) out.set([0, 0, 0, 0], at)
          else out.set(rgba.subarray((y * width + from) * 4, (y * width + from) * 4 + 4), at)
        }
      }
    }),
}

const crop: Plant = {
  id: "crop",
  damage: (png, seed) =>
    changed(png, ({ width, height }, out) => {
      const keep = Math.floor(width * (0.6 + 0.15 * seeded(seed)()))
      for (let y = 0; y < height; y++) out.fill(0, (y * width + keep) * 4, (y + 1) * width * 4)
    }),
}

const rotate = (r: number, g: number, b: number, turn: number): [number, number, number] => {
  const cos = Math.cos(turn)
  const sin = Math.sin(turn)
  const m = (a: number, c: number, d: number): number => Math.min(255, Math.max(0, Math.round(a * r + c * g + d * b)))
  const k = 1 / 3
  const s = Math.sqrt(k)
  return [
    m(cos + (1 - cos) * k, k * (1 - cos) - s * sin, k * (1 - cos) + s * sin),
    m(k * (1 - cos) + s * sin, cos + k * (1 - cos), k * (1 - cos) - s * sin),
    m(k * (1 - cos) - s * sin, k * (1 - cos) + s * sin, cos + k * (1 - cos)),
  ]
}

const hue: Plant = {
  id: "hue",
  damage: (png, seed) =>
    changed(png, ({ rgba }, out) => {
      const turn = Math.PI * (0.6 + 0.8 * seeded(seed)())
      for (let at = 0; at < rgba.length; at += 4) {
        out.set(rotate(rgba[at] ?? 0, rgba[at + 1] ?? 0, rgba[at + 2] ?? 0, turn), at)
      }
    }),
}

export const defaultPlants: readonly Plant[] = [band, crop, hue]

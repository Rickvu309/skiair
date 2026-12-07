import { crc32, deflateSync, inflateSync } from "node:zlib"

export type Pixels = { readonly width: number; readonly height: number; readonly rgba: Uint8Array }

const signature = [137, 80, 78, 71, 13, 10, 26, 10]
const channelsOf: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

export const decodePng = (bytes: Uint8Array): Pixels => {
  const data = Buffer.from(bytes)
  if (!signature.every((byte, index) => data[index] === byte)) throw new Error("not a PNG")
  let width = 0
  let height = 0
  let depth = 0
  let type = 0
  let interlace = 0
  let palette: Buffer | undefined
  let alpha: Buffer | undefined
  const parts: Buffer[] = []
  for (let at = 8; at < data.length; ) {
    const length = data.readUInt32BE(at)
    const kind = data.toString("latin1", at + 4, at + 8)
    const body = data.subarray(at + 8, at + 8 + length)
    if (kind === "IHDR") {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      depth = body[8] ?? 0
      type = body[9] ?? 0
      interlace = body[12] ?? 0
    } else if (kind === "PLTE") palette = body
    else if (kind === "tRNS") alpha = body
    else if (kind === "IDAT") parts.push(body)
    at += 12 + length
  }
  const channels = channelsOf[type]
  if (depth !== 8 || interlace !== 0 || channels === undefined) throw new Error(`only 8-bit, non-interlaced PNGs are read; this one has depth ${String(depth)}, type ${String(type)}`)
  const raw = inflateSync(Buffer.concat(parts))
  const stride = width * channels
  const rows = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0
    if (filter > 4) throw new Error(`row ${String(y)} has filter ${String(filter)}, which PNG does not define`)
    const from = y * (stride + 1) + 1
    const at = y * stride
    for (let x = 0; x < stride; x++) {
      const value = raw[from + x] ?? 0
      const left = x >= channels ? (rows[at + x - channels] ?? 0) : 0
      const up = y > 0 ? (rows[at - stride + x] ?? 0) : 0
      const add =
        filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, x >= channels && y > 0 ? (rows[at - stride + x - channels] ?? 0) : 0)
      rows[at + x] = (value + add) & 255
    }
  }
  const rgba = new Uint8Array(width * height * 4)
  if (type === 6) rgba.set(rows.subarray(0, width * height * 4))
  else {
    for (let index = 0; index < width * height; index++) {
      const at = index * channels
      const out = index * 4
      const v = rows[at] ?? 0
      if (type === 3) {
        rgba[out] = palette?.[v * 3] ?? 0
        rgba[out + 1] = palette?.[v * 3 + 1] ?? 0
        rgba[out + 2] = palette?.[v * 3 + 2] ?? 0
        rgba[out + 3] = alpha?.[v] ?? 255
      } else {
        const color = type === 2
        rgba[out] = v
        rgba[out + 1] = color ? (rows[at + 1] ?? 0) : v
        rgba[out + 2] = color ? (rows[at + 2] ?? 0) : v
        rgba[out + 3] = type === 4 ? (rows[at + 1] ?? 0) : 255
      }
    }
  }
  return { width, height, rgba }
}

const chunk = (kind: string, body: Uint8Array): Buffer => {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(kind, 4, "latin1")
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
  return Buffer.concat([head, body, tail])
}

export const encodePng = ({ width, height, rgba }: Pixels): Uint8Array => {
  const rows = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from(signature), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())])
}

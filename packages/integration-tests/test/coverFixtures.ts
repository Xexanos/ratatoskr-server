import { crc32, deflateSync } from 'node:zlib'

// Cover artwork for the live cover-scaling test: encode an image of a chosen size to upload to ABS,
// and read the size of what comes back. Hand-rolled because only the dimensions matter here, which
// does not justify an image library.

export interface ImageSize {
  width: number
  height: number
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(typeAndData))
  return Buffer.concat([length, typeAndData, checksum])
}

// A single-color 8-bit PNG: opaque black RGB, or fully transparent RGBA.
export function solidPng({ width, height }: ImageSize, { transparent = false } = {}): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = transparent ? 6 : 2 // color type: RGBA or RGB
  const scanlines = Buffer.alloc(height * (1 + width * (transparent ? 4 : 3))) // filter byte + pixels, all zero
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

// The size of a WebP as ABS's scaler writes it. Read here independently of the server's own reader, so
// the test does not grade the server with the server's code. Throws on anything else, so a change of
// upstream format reads as that and not as a wrong size.
export function webpSize(image: Buffer): ImageSize {
  const container = `${image.toString('latin1', 0, 4)}${image.toString('latin1', 8, 16)}`
  // Artwork with transparency comes in the extended container: 24-bit dimensions, stored minus one.
  if (container === 'RIFFWEBPVP8X') return { width: image.readUIntLE(24, 3) + 1, height: image.readUIntLE(27, 3) + 1 }
  if (container !== 'RIFFWEBPVP8 ') {
    throw new Error(`expected a lossy WebP, got header ${image.toString('hex', 0, 16)}`)
  }
  // The frame header's 14-bit dimensions; the top two bits are an upscaling hint.
  return { width: image.readUInt16LE(26) & 0x3fff, height: image.readUInt16LE(28) & 0x3fff }
}

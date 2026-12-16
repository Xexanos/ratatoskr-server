// The arithmetic behind getItemCover's height limit: reading the size of a cover ABS has scaled, and
// deriving from it the width to ask for instead. Pure, no I/O.

export interface ImageSize {
  width: number
  height: number
}

// ABS's own cap on a requested dimension. Versions before the cap existed would try anything, and a
// width beyond what WebP can hold fails there.
const MAX_WIDTH = 4096

// The size of a WebP image, or undefined if the bytes are not one ABS's scaler writes: plain lossy
// (VP8), or the extended container (VP8X) it uses for artwork with transparency.
export function webpSize(image: Buffer): ImageSize | undefined {
  if (image.length < 30 || image.toString('latin1', 0, 4) !== 'RIFF') return undefined
  switch (image.toString('latin1', 8, 16)) {
    case 'WEBPVP8 ':
      // 14-bit dimensions; the top two bits are an upscaling hint.
      return { width: image.readUInt16LE(26) & 0x3fff, height: image.readUInt16LE(28) & 0x3fff }
    case 'WEBPVP8X':
      // 24-bit dimensions, stored minus one.
      return { width: image.readUIntLE(24, 3) + 1, height: image.readUIntLE(27, 3) + 1 }
    default:
      return undefined
  }
}

// The width at which artwork shaped like `scaled` comes out `height` tall, and never taller. ABS has
// rounded scaled.height to a whole pixel, so the half pixel assumes the tallest original it can stand
// for; the price is a result that may be a pixel or so short, a little more for very wide artwork.
export function widthForHeight(scaled: ImageSize, height: number): number {
  const width = Math.floor((height * scaled.width) / (scaled.height + 0.5))
  return Math.min(Math.max(width, 1), MAX_WIDTH)
}

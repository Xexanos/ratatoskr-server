import { describe, expect, it } from 'vitest'
import { webpSize, widthForHeight } from '../src/abs/coverSize.js'
import { webpHeader } from './helpers/webp.js'

describe('webpSize', () => {
  it.each(['VP8 ', 'VP8X'] as const)('reads the dimensions of a %s image', (chunk) => {
    expect(webpSize(webpHeader({ width: 170, height: 256 }, chunk))).toEqual({ width: 170, height: 256 })
  })

  it('ignores the upscaling hint in the top bits of a VP8 dimension', () => {
    const image = webpHeader({ width: 170, height: 256 })
    image.writeUInt16LE(170 | 0x4000, 26)
    expect(webpSize(image)).toEqual({ width: 170, height: 256 })
  })

  it.each([
    ['an empty body', Buffer.alloc(0)],
    ['another image format', Buffer.alloc(64, 0xff)],
    ['another RIFF format', Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVEfmt '), Buffer.alloc(32)])],
  ])('is undefined for %s', (_label, image) => {
    expect(webpSize(image)).toBeUndefined()
  })
})

describe('widthForHeight', () => {
  // What ABS does with a width on its own: the height follows, rounded to a whole pixel.
  const scaleTo = (width: number, original: { width: number; height: number }) => ({
    width,
    height: Math.max(1, Math.round((width * original.height) / original.width)),
  })

  it('never ends up taller than asked, nor short by more than rounding costs', () => {
    for (const height of [128, 256, 512, 1024]) {
      for (let originalHeight = 300; originalHeight <= 2400; originalHeight += 7) {
        const original = { width: 1000, height: originalHeight }
        const result = scaleTo(widthForHeight(scaleTo(height, original), height), original)
        expect(result.height).toBeLessThanOrEqual(height)
        // The measured height can be off by a pixel, which scaling up to `height` multiplies by
        // 1 / aspect; the width is then cut to a whole pixel, worth `aspect` pixels of height; and
        // ABS rounds the result.
        const aspect = original.height / original.width
        expect(result.height).toBeGreaterThanOrEqual(height - (1 / aspect + aspect + 0.5))
      }
    }
  })

  it('stays within the width ABS accepts', () => {
    expect(widthForHeight({ width: 2048, height: 256 }, 2048)).toBe(4096)
    expect(widthForHeight({ width: 1, height: 500 }, 1)).toBe(1)
  })
})

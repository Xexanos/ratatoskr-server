// The header of a WebP image of the given size: all a size reader looks at, with no pixels behind it.
export function webpHeader(
  { width, height }: { width: number; height: number },
  chunk: 'VP8 ' | 'VP8X' = 'VP8 ',
): Buffer {
  const header = Buffer.alloc(32)
  header.write('RIFF', 0, 'latin1')
  header.write(`WEBP${chunk}`, 8, 'latin1')
  if (chunk === 'VP8X') {
    header.writeUIntLE(width - 1, 24, 3)
    header.writeUIntLE(height - 1, 27, 3)
  } else {
    header.writeUInt16LE(width, 26)
    header.writeUInt16LE(height, 28)
  }
  return header
}

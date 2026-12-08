import { imageSize } from 'image-size'

export interface MediaDimensions {
  height: number
  width: number
}

/**
 * Reads the pixel size of an image or MP4/QuickTime video from its bytes. Images go through
 * `image-size`; videos are read from the `tkhd` box of the first visual track, which is all the
 * release metadata needs and spares a dependency on ffprobe.
 */
export function readMediaDimensions(bytes: Uint8Array, mimeType: string, fileName: string): MediaDimensions {
  const dimensions = mimeType.startsWith('video/') ? readMp4Dimensions(bytes) : readImageDimensions(bytes)

  if (!dimensions) {
    throw new Error(
      `Unable to determine ${mimeType.startsWith('video/') ? 'video' : 'image'} dimensions for ${fileName}`,
    )
  }

  return dimensions
}

function readImageDimensions(bytes: Uint8Array): MediaDimensions | undefined {
  try {
    const { height, width } = imageSize(bytes)
    return isPositive(width) && isPositive(height) ? { height, width } : undefined
  } catch {
    return undefined
  }
}

/** Walks the ISO BMFF box tree (`moov` > `trak` > `tkhd`) and returns the first non-zero track size. */
export function readMp4Dimensions(bytes: Uint8Array): MediaDimensions | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  const walk = (start: number, end: number, path: string[]): MediaDimensions | undefined => {
    let offset = start

    while (offset + 8 <= end) {
      let size = view.getUint32(offset)
      const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
      let headerSize = 8

      if (size === 1) {
        if (offset + 16 > end) {
          return undefined
        }

        size = Number(view.getBigUint64(offset + 8))
        headerSize = 16
      } else if (size === 0) {
        size = end - offset
      }

      if (size < headerSize || offset + size > end) {
        return undefined
      }

      const [expected, ...rest] = path
      if (type === expected) {
        if (rest.length === 0) {
          const found = readTrackHeader(view, offset + headerSize, offset + size)
          if (found) {
            return found
          }
        } else {
          const found = walk(offset + headerSize, offset + size, rest)
          if (found) {
            return found
          }
        }
      }

      offset += size
    }

    return undefined
  }

  return walk(0, bytes.byteLength, ['moov', 'trak', 'tkhd'])
}

/** Width and height are 16.16 fixed-point numbers at the end of the track header. */
function readTrackHeader(view: DataView, start: number, end: number): MediaDimensions | undefined {
  if (start >= end) {
    return undefined
  }

  const version = view.getUint8(start)
  const sizeOffset = start + (version === 1 ? 88 : 76)

  if (sizeOffset + 8 > end) {
    return undefined
  }

  const width = view.getUint32(sizeOffset) / 65536
  const height = view.getUint32(sizeOffset + 4) / 65536
  return isPositive(width) && isPositive(height) ? { height, width } : undefined
}

function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

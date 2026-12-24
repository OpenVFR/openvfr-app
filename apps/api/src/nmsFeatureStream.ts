// Reads an NMS-API NOTAM answer one feature at a time.
//
// A full load is about 40,000 records / 60 MB of JSON, of which a few thousand are kept. Held as one buffer, one string and
// one parsed tree it needs several hundred MB and froze the API for seconds on its 0.3 CPU; here only the bytes of the
// feature being read are held. The answer itself is downloaded first (8 MB as gzip): reading it from the socket at the pace
// of the parsing lost the connection halfway on a slow CPU.
//
// Two shapes: {"status":..,"data":{"geojson":[...]}} (small answers) and a bare array [...] (large ones, sent as a gzip
// file WITHOUT a Content-Encoding header, so fetch does not unpack it: recognised by its first two bytes).
import { createGunzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { setImmediate } from 'node:timers/promises'

const PIECE = 64 * 1024
const QUOTE = 0x22, BACKSLASH = 0x5c, OPEN_OBJ = 0x7b, CLOSE_OBJ = 0x7d, OPEN_ARR = 0x5b, CLOSE_ARR = 0x5d

/** Calls onFeature for each element of the feature array; returns how many. Throws when the answer is cut off or has no feature
 *  array at all (empty body, an HTML error page, an error envelope): that is a fault, not "no NOTAMs". */
export async function readNmsFeatures(body: Buffer, onFeature: (feature: unknown) => void): Promise<number> {
  let depth = 0, inString = false, escaped = false
  let listDepth = -1          // depth inside the feature array, -1 = not in it
  let seenList = false
  let count = 0
  let key: number[] = []      // the last short string outside the list, to recognise "geojson"
  let parts: Buffer[] = []    // earlier chunks of the feature being read
  let reading = false

  const scan = (chunk: Buffer): void => {
    let start = 0             // where the current feature starts in this chunk
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i]!
      if (inString) {
        if (escaped) escaped = false
        else if (b === BACKSLASH) escaped = true
        else if (b === QUOTE) inString = false
        else if (listDepth < 0 && key.length < 16) key.push(b)
        continue
      }
      if (b === QUOTE) { inString = true; if (listDepth < 0) key = [] }
      else if (b === OPEN_OBJ || b === OPEN_ARR) {
        if (listDepth >= 0 && depth === listDepth && b === OPEN_OBJ) { start = i; reading = true }
        depth++
        if (!seenList && b === OPEN_ARR && (depth === 1 || Buffer.from(key).toString() === 'geojson')) { listDepth = depth; seenList = true }
      } else if (b === CLOSE_OBJ || b === CLOSE_ARR) {
        if (depth === listDepth) listDepth = -1
        depth--
        if (reading && depth === listDepth) {
          parts.push(chunk.subarray(start, i + 1))
          const text = (parts.length === 1 ? parts[0]! : Buffer.concat(parts)).toString('utf8')
          parts = []; reading = false; count++
          onFeature(JSON.parse(text))
        }
      }
    }
    if (reading) parts.push(Buffer.from(chunk.subarray(start)))
  }

  const consume = async (source: AsyncIterable<Buffer>): Promise<void> => {
    for await (const chunk of source) { scan(chunk); await setImmediate() }
  }

  // In pieces, with a turn of the event loop between them: other requests and the health check are answered meanwhile.
  async function* pieces(): AsyncGenerator<Buffer> {
    for (let i = 0; i < body.length; i += PIECE) {
      yield body.subarray(i, i + PIECE)
      await setImmediate()
    }
  }
  if (body[0] === 0x1f && body[1] === 0x8b) await pipeline(pieces(), createGunzip(), consume)
  else await consume(pieces())

  if (depth !== 0 || inString) throw new Error(`NMS answer was cut off after ${count} records`)
  if (!seenList) throw new Error(`NMS answer has no list of NOTAMs (${body.length} bytes)`)
  return count
}

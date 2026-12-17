import { mkdir, copyFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = import.meta.dir
const DIST = join(ROOT, 'dist')
const ICONS_DIR = join(DIST, 'icons')

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  const crcInput = out.subarray(4, 8 + data.length)
  view.setUint32(8 + data.length, crc32(crcInput), false)
  return out
}

/** Generates a crisp valid RGBA PNG badge icon (Botanical Olive rounded square + white leaf/dot mark). */
function createBadgePng(size: number): Uint8Array {
  const rowLen = 1 + size * 4
  const raw = new Uint8Array(rowLen * size)
  const radius = size * 0.22
  const cx = size / 2
  const cy = size / 2

  for (let y = 0; y < size; y++) {
    const rowStart = y * rowLen
    raw[rowStart] = 0 // filter type 0
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4
      // Signed distance for rounded rect
      const dx = Math.max(0, Math.abs(x + 0.5 - cx) - (size / 2 - radius))
      const dy = Math.max(0, Math.abs(y + 0.5 - cy) - (size / 2 - radius))
      const outside = Math.hypot(dx, dy) > radius

      if (outside) {
        raw[idx] = 0
        raw[idx + 1] = 0
        raw[idx + 2] = 0
        raw[idx + 3] = 0
        continue
      }

      // Draw a crisp inner shopping-basket / checkmark emblem in white
      const nx = (x + 0.5) / size
      const ny = (y + 0.5) / size
      const inBasket = nx >= 0.24 && nx <= 0.76 && ny >= 0.44 && ny <= 0.76
      const inHandle =
        ny >= 0.24 &&
        ny <= 0.46 &&
        Math.abs(Math.hypot(nx - 0.5, (ny - 0.44) * 1.1) - 0.18) < 0.065
      const inStripe = inBasket && ny >= 0.55 && ny <= 0.62 && nx >= 0.34 && nx <= 0.66

      if ((inBasket && !inStripe) || inHandle) {
        raw[idx] = 255
        raw[idx + 1] = 255
        raw[idx + 2] = 255
        raw[idx + 3] = 255
      } else {
        // Botanical Olive primary #2e8b46
        raw[idx] = 46
        raw[idx + 1] = 139
        raw[idx + 2] = 70
        raw[idx + 3] = 255
      }
    }
  }

  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, size, false)
  ihdrView.setUint32(4, size, false)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const compressed = Bun.deflateSync(raw)
  // Wrap raw deflate stream in zlib container (CMF=0x78, FLG=0x01 + Adler-32)
  let s1 = 1
  let s2 = 0
  for (let i = 0; i < raw.length; i++) {
    s1 = (s1 + raw[i]!) % 65521
    s2 = (s2 + s1) % 65521
  }
  const adler = ((s2 << 16) | s1) >>> 0
  const zlibData = new Uint8Array(2 + compressed.length + 4)
  zlibData[0] = 0x78
  zlibData[1] = 0x01
  zlibData.set(compressed, 2)
  new DataView(zlibData.buffer).setUint32(2 + compressed.length, adler, false)

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const cIHDR = pngChunk('IHDR', ihdr)
  const cIDAT = pngChunk('IDAT', zlibData)
  const cIEND = pngChunk('IEND', new Uint8Array(0))

  const png = new Uint8Array(sig.length + cIHDR.length + cIDAT.length + cIEND.length)
  let offset = 0
  for (const part of [sig, cIHDR, cIDAT, cIEND]) {
    png.set(part, offset)
    offset += part.length
  }
  return png
}

async function buildExtension() {
  await rm(DIST, { recursive: true, force: true })
  await mkdir(ICONS_DIR, { recursive: true })

  // 1. Bundle popup.ts & background.ts as ES modules
  const esmBuild = await Bun.build({
    entrypoints: [join(ROOT, 'src/popup.ts'), join(ROOT, 'src/background.ts')],
    outdir: DIST,
    target: 'browser',
    format: 'esm',
    minify: false,
    sourcemap: 'inline',
  })

  if (!esmBuild.success) {
    for (const log of esmBuild.logs) console.error(log)
    process.exit(1)
  }

  // 2. Bundle content-walmart.ts & content-web.ts as classic IIFE (Manifest V3 content scripts load as classic scripts)
  const contentBuild = await Bun.build({
    entrypoints: [join(ROOT, 'src/content-walmart.ts'), join(ROOT, 'src/content-web.ts')],
    outdir: DIST,
    target: 'browser',
    format: 'iife',
    minify: false,
    sourcemap: 'inline',
  })

  if (!contentBuild.success) {
    for (const log of contentBuild.logs) console.error(log)
    process.exit(1)
  }

  // 3. Copy static extension files
  await Promise.all([
    copyFile(join(ROOT, 'manifest.json'), join(DIST, 'manifest.json')),
    copyFile(join(ROOT, 'src/popup.html'), join(DIST, 'popup.html')),
    copyFile(join(ROOT, 'src/popup.css'), join(DIST, 'popup.css')),
  ])

  // 4. Copy Nomkin mascot toolbar & extension icons (fall back to procedural badge if missing)
  const iconSizes = [16, 48, 128] as const
  await Promise.all(
    iconSizes.map(async (sz) => {
      const src = join(ROOT, 'icons', `icon-${sz}.png`)
      const dest = join(ICONS_DIR, `icon-${sz}.png`)
      if (await Bun.file(src).exists()) {
        await copyFile(src, dest)
      } else {
        await Bun.write(dest, createBadgePng(sz))
      }
    }),
  )

  console.log(`Built Nomkin extension -> ${DIST}`)
}

await buildExtension()

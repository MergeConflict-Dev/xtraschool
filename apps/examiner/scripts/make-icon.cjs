// Build build/icon.ico from assets/icon.png.
//
//   pnpm --filter @extraschool/examiner make:icon
//
// There is no image tooling on a developer's machine here -- no
// ImageMagick, no sharp, no Pillow -- and electron-builder wants a
// multi-size .ico. Electron ships Chromium's image code as `nativeImage`,
// which resizes and encodes PNG, so the one dependency this app already has
// is enough.
//
// CommonJS, and hence .cjs under this package's "type": "module". An ESM
// main script never gets past `app.whenReady()` here: it simply does not
// resolve, and the process exits 0 having done nothing, which is a
// miserable thing to debug. The preload is .cjs for a related reason.
//
// The PNG stays the source of truth and the .ico is committed beside it:
// electron-builder needs the .ico at build time, and a release must not
// depend on whether somebody remembered to run a script. Re-run this when
// the artwork changes.

const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')

const { app, nativeImage } = require('electron')

const PACKAGE_DIR = dirname(__dirname)
const SOURCE = join(PACKAGE_DIR, '..', '..', 'assets', 'icon.png')
const OUT = join(PACKAGE_DIR, 'build', 'icon.ico')

// Windows asks for these. 256 is what a modern desktop shows; 16 is the
// taskbar and the title bar, and is the size the artwork has to survive.
const SIZES = [16, 24, 32, 48, 64, 128, 256]

/**
 * An .ico wrapping PNG images rather than bitmaps.
 *
 * The format allows either, and PNG entries have been read by Windows since
 * Vista. It means no BMP encoder, no bottom-up rows and no AND mask to get
 * subtly wrong -- the bytes nativeImage produced go in untouched.
 */
function ico(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // 1 = icon
  header.writeUInt16LE(images.length, 4)

  const directory = Buffer.alloc(16 * images.length)
  let offset = header.length + directory.length

  images.forEach(({ size, png }, index) => {
    const at = index * 16
    // 256 is written as 0: the field is one byte and 256 does not fit.
    directory.writeUInt8(size >= 256 ? 0 : size, at + 0)
    directory.writeUInt8(size >= 256 ? 0 : size, at + 1)
    directory.writeUInt8(0, at + 2) // palette colours: none, it is truecolour
    directory.writeUInt8(0, at + 3) // reserved
    directory.writeUInt16LE(1, at + 4) // colour planes
    directory.writeUInt16LE(32, at + 6) // bits per pixel
    directory.writeUInt32LE(png.length, at + 8)
    directory.writeUInt32LE(offset, at + 12)
    offset += png.length
  })

  return Buffer.concat([header, directory, ...images.map((i) => i.png)])
}

app
  .whenReady()
  .then(() => {
    let source = null
    try {
      source = nativeImage.createFromBuffer(readFileSync(SOURCE))
    } catch {
      console.error(`No artwork at ${SOURCE}. Save the icon there as a square PNG.`)
      app.exit(1)
    }

    if (!source || source.isEmpty()) {
      console.error(`${SOURCE} is not an image Electron can read.`)
      app.exit(1)
    }

    const { width, height } = source.getSize()
    if (width !== height) {
      // Not fatal, but an icon stretched from a wordmark is exactly what this
      // script exists to stop happening by accident.
      console.warn(`[icon] ${width}x${height} is not square; Windows will squash it.`)
    }
    if (width < 256) {
      console.warn(`[icon] ${width}px source: the 256px entry will be upscaled and soft.`)
    }

    const images = SIZES.map((size) => ({
      size,
      // `quality: 'best'` because the small entries decide whether this reads
      // as an icon or as a smudge in the taskbar.
      png:
        size === width
          ? source.toPNG()
          : source.resize({ width: size, height: size, quality: 'best' }).toPNG(),
    }))

    mkdirSync(dirname(OUT), { recursive: true })
    writeFileSync(OUT, ico(images))

    const total = images.reduce((n, i) => n + i.png.length, 0)
    // process.stdout, not console.log: this is a command-line tool whose output
    // is the point, and the repo reserves console for warnings and errors.
    process.stdout.write(
      `build/icon.ico written from ${width}x${height}: ${SIZES.join(', ')} px, ` +
        `${(total / 1024).toFixed(1)} kB\n`,
    )
    app.exit(0)
  })
  .catch((err) => {
    console.error('[icon] failed', err)
    app.exit(1)
  })

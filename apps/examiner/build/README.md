# Build resources

electron-builder reads this directory (`directories.buildResources`) for the
things it cannot generate: the application icon, and the installer's sidebar
and header images.

**`icon.ico` is generated, not drawn here.** It is built from
`assets/icon.png` by `pnpm --filter @extraschool/examiner make:icon`, which
resizes through Electron's own `nativeImage` — there is no ImageMagick,
sharp or Pillow on a machine here, and Electron is a dependency this app
already has. Seven sizes, 16 through 256, each a PNG entry inside the .ico.

The .ico is committed as well as the script: electron-builder needs it at
build time, and a release must not depend on whether somebody remembered to
run a script. Change `assets/icon.png` and re-run the command.

What is still missing:

| File | What it is |
| --- | --- |
| `installerSidebar.bmp` | optional, 164×314, the NSIS welcome page |

Note that `assets/logo.png` cannot be used as a source. Despite the extension it is a
WebP file, and electron-builder reads the extension, not the bytes — it will
either refuse it or embed something Windows cannot draw. It needs converting
properly, from the original artwork rather than from this copy.

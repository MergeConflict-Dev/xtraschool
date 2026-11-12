# Build resources

electron-builder reads this directory (`directories.buildResources`) for the
things it cannot generate: the application icon, and the installer's sidebar
and header images.

**It is missing an icon.** Until `icon.ico` exists here, the installer and the
installed app both use Electron's default icon — which is recognisably "an
Electron app" rather than this one, on a desktop an examiner uses in front of
a room.

What is needed:

| File | What it is |
| --- | --- |
| `icon.ico` | 256×256 (multi-size ico is better), the app and installer icon |
| `installerSidebar.bmp` | optional, 164×314, NSIS welcome page |

`assets/logo.png` cannot be renamed into place. Despite the extension it is a
WebP file, and electron-builder reads the extension, not the bytes — it will
either refuse it or embed something Windows cannot draw. It needs converting
properly, from the original artwork rather than from this copy.

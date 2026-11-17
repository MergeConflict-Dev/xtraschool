/**
 * Zod, with its JIT compiler switched off.
 *
 * Zod 4 compiles a schema into a validator with `new Function(...)` the first
 * time it is built, and feature-detects that by calling `Function("")` inside
 * a try/catch. Under the portal's content security policy that call is
 * blocked, which Zod handles -- it catches and falls back to the interpreted
 * path, and nothing breaks. What it leaves behind is a `script-src` violation
 * on every page load, reported to whatever collector SH-005 eventually points
 * at, for a feature we have already decided not to allow.
 *
 * So say so once, here. `jitless` is read when a schema is constructed, and
 * the screens build theirs at module scope, so this has to be set before any
 * of them are evaluated -- which is why every zod import in the portal comes
 * through this file rather than calling `z.config` somewhere in main.tsx and
 * hoping the module graph cooperates. security.test.ts holds that line.
 *
 * The cost is validation speed on forms with at most six fields. The policy
 * is worth more.
 */
import { z } from 'zod'

z.config({ jitless: true })

export { z }

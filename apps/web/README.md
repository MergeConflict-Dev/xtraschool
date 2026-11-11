# @extraschool/web

The Talent Portal. React 19 + Vite, on `packages/ui` and the generated
`packages/api-client`.

## Running it

The portal needs the API, and it talks to it through Vite's proxy rather than
cross-origin — so run both:

```bash
make api                                  # terminal 1, port 8000
pnpm --filter @extraschool/web dev        # terminal 2, port 5173
```

Sign in with the account `make seed` creates (`SEED_ADMIN_EMAIL` and
`SEED_ADMIN_PASSWORD` from `.env`). If the word count on Modules says
"Count unavailable", the database is behind: `uv run alembic upgrade head`.

`VITE_API_TARGET` points the proxy somewhere other than
`http://127.0.0.1:8000` — useful when port 8000 is taken, which on a machine
with other projects on it is not unusual.

| | |
| --- | --- |
| `dev` | Vite dev server with HMR |
| `build` | production bundle into `dist/` |
| `preview` | serve the built bundle |
| `typecheck` | `tsc --build` |
| `test` | vitest |

## The proxy is not a convenience

The session cookie is `SameSite=Lax`. A cross-origin XHR does not send a Lax
cookie, so calling the API directly on another port would let sign-in appear
to succeed and every request after it come back 401. Through the proxy the
browser sees one origin — which is also what staging and production look
like, where Firebase Hosting rewrites `/api` to Cloud Run (ADR 0008).

## Decisions worth knowing before you change something

**The role guard currently admits everyone.** `src/auth/roles.ts` resolves
every signed-in user to `admin`, because `UserOut` has no role field until
`SH-014` adds grants and `PT-001` the users API. `RequireRole` is real and
wired into the routes; `roleOf()` is the single line that makes it bite. A
guard that silently allows everything looks exactly like one that works,
which is why it is said out loud in that file and here.

**The session is a TanStack query, not a `useEffect`.** There is nothing in
the browser to read — the session cookie is httponly — so `/auth/me` is the
only source of truth, and a 401 from it is the only reliable "signed out".
Three states, not two: without `loading`, every reload flashes the sign-in
screen at someone who is signed in.

**`/change-password` sits outside `RequireAuth`.** `RequireAuth` redirects
anyone who owes a password change to that route, so guarding it with
`RequireAuth` would be a redirect loop. It guards itself.

**The theme bootstrap in `index.html` is a copy.** It has to run before any
module does, so it cannot import `themeBootstrapScript` from
`packages/ui` — `src/index.test.ts` asserts the two are identical, and the
`prettier-ignore` above it is what keeps the copy byte-for-byte.

## Not built here

The Modules page links to Spell Bee, but the word table itself is `PT-040`.
`/admin/users` is `PT-002`. Search (⌘K) and the bell are placeholders that
say so when pressed, rather than doing nothing.

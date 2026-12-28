import { Toaster } from '@extraschool/ui'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'

import { isUnauthenticated } from './api/client'
import { RedirectIfSignedIn, RequireAuth, RequireRole } from './auth/guards'
import { SessionProvider } from './auth/session'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Shell } from './components/Shell'
import { ChangePassword } from './screens/ChangePassword'
import { EvaluationEntries } from './screens/EvaluationEntries'
import { EvaluationReconcile } from './screens/EvaluationReconcile'
import { EvaluationEvaluate } from './screens/EvaluationEvaluate'
import { EvaluationHumanCheck } from './screens/EvaluationHumanCheck'
import { EvaluationAudit } from './screens/EvaluationAudit'
import { EvaluationReport } from './screens/EvaluationReport'
import { EvaluationResults } from './screens/EvaluationResults'
import { EvaluationSetup } from './screens/EvaluationSetup'
import { EvaluationStudents } from './screens/EvaluationStudents'
import { EvaluationModules } from './screens/EvaluationModules'
import { EvaluationOverview } from './screens/EvaluationOverview'
import { Evaluations } from './screens/Evaluations'
import { ForgotPassword } from './screens/ForgotPassword'
import { Modules } from './screens/Modules'
import { NotFound } from './screens/NotFound'
import { ResetPassword } from './screens/ResetPassword'
import { Sessions } from './screens/Sessions'
import { SignIn } from './screens/SignIn'
import { SpellBee } from './screens/SpellBee'
import { PlatformAudit } from './screens/PlatformAudit'
import { Users } from './screens/Users'

/**
 * Retrying a 401 is pointless and harmful: it is a definite answer, and
 * three more of them delay the redirect to sign-in by as many round trips
 * while the screen sits empty.
 */
export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) => !isUnauthenticated(error) && failureCount < 2,
        refetchOnWindowFocus: false,
        staleTime: 30_000,
      },
    },
  })
}

export function App({ client = makeQueryClient() }: { client?: QueryClient }) {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <SessionProvider>
            <AppRoutes />
            {/* DESIGN.md 2.4: one line, bottom centre. */}
            <Toaster />
          </SessionProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  )
}

export function AppRoutes() {
  return (
    <Routes>
      <Route
        path="/sign-in"
        element={
          <RedirectIfSignedIn>
            <SignIn />
          </RedirectIfSignedIn>
        }
      />

      {/*
        Outside RequireAuth on purpose: RequireAuth redirects anyone who owes
        a password change to this very route, so putting it inside would be a
        redirect loop. It guards itself — the screen reads the session and the
        API refuses it without one.
      */}
      <Route path="/change-password" element={<ChangePassword />} />

      {/*
        Both outside RequireAuth, and neither behind RedirectIfSignedIn.

        Anyone reaching these has forgotten their password, so a guard that
        sent them to /sign-in would make the emailed link useless -- which is
        exactly what the absence of a /reset route did: services/auth.py has
        been mailing people a link to this path since SH-013, and until now
        it resolved to the `*` fallback inside RequireAuth and bounced them
        to sign-in. The path is fixed by links already sitting in inboxes.
      */}
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset" element={<ResetPassword />} />

      <Route element={<RequireAuth />}>
        <Route element={<Shell />}>
          <Route path="/" element={<Navigate to="/modules" replace />} />
          <Route path="/modules" element={<Modules />} />
          {/* Handwriting or drawing first, then that module's contests.
              Static segments outrank `:evaluationId` below, and a contest id
              is a UUID, so the two never compete. `key` so switching from
              one list to the other starts it fresh. */}
          <Route path="/evaluations" element={<EvaluationModules />} />
          <Route
            path="/evaluations/handwriting"
            element={<Evaluations key="handwriting" module="handwriting" />}
          />
          <Route
            path="/evaluations/drawing"
            element={<Evaluations key="drawing" module="drawing" />}
          />
          {/* `evaluationId`, matching the API's path parameter. The API
              scopes grants by that name; keeping the portal's the same
              means one word for one thing on both sides. */}
          <Route path="/evaluations/:evaluationId" element={<EvaluationOverview />} />
          {/* There were QR labels to print until Dec 2026, when files began to
              be matched by name. Old links to that step land on Entries. */}
          <Route
            path="/evaluations/:evaluationId/qr-codes"
            element={<Navigate to="../entries" relative="path" replace />}
          />
          <Route
            path="/evaluations/:evaluationId/barcodes"
            element={<Navigate to="../entries" relative="path" replace />}
          />
          <Route path="/evaluations/:evaluationId/entries" element={<EvaluationEntries />} />
          <Route path="/evaluations/:evaluationId/students" element={<EvaluationStudents />} />
          <Route path="/evaluations/:evaluationId/reconcile" element={<EvaluationReconcile />} />
          <Route path="/evaluations/:evaluationId/setup" element={<EvaluationSetup />} />
          <Route path="/evaluations/:evaluationId/evaluate" element={<EvaluationEvaluate />} />
          <Route path="/evaluations/:evaluationId/human-check" element={<EvaluationHumanCheck />} />
          <Route path="/evaluations/:evaluationId/results" element={<EvaluationResults />} />
          <Route path="/evaluations/:evaluationId/report" element={<EvaluationReport />} />
          <Route path="/evaluations/:evaluationId/audit" element={<EvaluationAudit />} />
          <Route path="/spell-bee" element={<SpellBee />} />
          {/* Nested under the module, so Shell's breadcrumbs read
              Modules / Spell Bee / Sessions without a TITLES entry. */}
          <Route path="/spell-bee/sessions" element={<Sessions />} />

          {/*
            Administrators only. SH-014 made that real -- the guard reads the
            roles /auth/me returns, and every endpoint behind the screen
            requires a permission only Admin holds, so a guard resolved
            wrongly here hides a page rather than exposing one.
          */}
          <Route element={<RequireRole allow={['admin']} />}>
            <Route path="/admin/users" element={<Users />} />
            <Route path="/admin/audit" element={<PlatformAudit />} />
          </Route>

          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
    </Routes>
  )
}

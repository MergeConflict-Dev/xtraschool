# 9. Examiners sign themselves up

Date: 2026-11-13
Status: Accepted

Amends [0003](0003-examiner-otp-by-email.md), which assumed organiser-created
accounts.

## Context

PT-041 built examiner sign-in on the rule that an organiser creates every
account in the portal first. There is no self-signup, so an address nobody has
heard of gets a 202 and no email — correct for the oracle problem, and
confusing for everybody else: the app reports that a code was sent and none
ever arrives.

That rule costs an organiser a step before every examiner can work, and the
team does not want to run it. For 30–50 examiners a year, arranged ad hoc,
the account-creation step is the whole administrative burden of the product.

## Decision

Anybody who can receive mail at an address may become an examiner by asking
for a code. `POST /auth/examiner/otp/request` creates the account and grants
`examiner` when the address belongs to nobody, then sends the code as usual.

Bounded by two rules:

- **It only ever creates.** An address that already belongs to a user is
  treated as unknown, exactly as before. Otherwise an unauthenticated request
  could add the examiner role to an organiser's existing account — privilege
  escalation by anybody who knows a colleague's work address.
- **`EXAMINER_SELF_SIGNUP` turns it off** without a code change, restoring
  0003's rule.

The 202 and its body are unchanged, so the endpoint still answers identically
for every address and remains no use for asking who has an account.

## Consequences

- **The Spell Bee word list is readable by anyone who signs up.** `examiner`
  grants read on words — the exam content — and write on results. This is the
  real cost of the decision and it is accepted knowingly: the content is no
  longer protected by who holds an account, only by not being advertised.
  If the word list must stay closed, this ADR is what to revisit, and a join
  code issued per event is the smallest change that would restore the gate.
- **0003's volume assumption no longer holds.** It justified email over SMS
  partly on "tens of codes a month, not thousands", and an open endpoint has
  no such ceiling. The per-address throttle (one code a minute) bounds any
  single address, not the number of addresses. The SMTP host's daily send cap
  is now a live limit on the sign-in path rather than a comfortable margin,
  and it should be watched before the pilot rather than after.
- An account arrives with a name guessed from the address, because the
  sign-in screen collects only an email. `RequestCodeIn` is unchanged, so an
  installed desktop app keeps working against this.
- Accounts accumulate for addresses that asked for one code and never signed
  in. Nothing prunes them yet.
- The organiser's device list and revoke still work unchanged; they are how a
  laptop is cut off, and self-signup does not touch them.

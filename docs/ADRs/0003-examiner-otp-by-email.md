# 3. Examiner OTP is delivered by email over SMTP

Date: 2026-11-03
Status: Accepted

## Context

The examiner app signs people in with a one-time code. The original plan sent it
by SMS through MSG91 or Twilio. In India that means DLT registration — entity,
header and template approval — plus a per-message cost and a non-GCP dependency
in a stack that is otherwise entirely Google Cloud.

Examiner accounts are created by an organiser in the portal. There is no public
self-signup, so the volume is tens of codes a month, not thousands. At that volume
the cheapest channel and the most expensive differ by a couple of hundred rupees
a month, which is not a reason to choose anything.

## Decision

Deliver the OTP by email over SMTP, using the existing mailbox. One mailer service
sends both examiner OTPs and portal password-reset links.

## Consequences

- No DLT registration, no SMS provider contract, no per-message cost.
- Sign-in friction moves from "check your phone" to "check your email", which is
  acceptable for a scheduled session an examiner has prepared for.
- The SMTP host becomes a dependency on the sign-in path. It needs SPF and DKIM,
  and its daily send cap must be verified before the pilot rather than assumed —
  a consumer mailbox typically allows a few hundred messages a day.
- Cloud Run blocks outbound port 25, so the mailer uses 587 with STARTTLS.
- If examiners report email lag or spam-folder problems, the cheap upgrade is a
  WhatsApp authentication template, not SMS.

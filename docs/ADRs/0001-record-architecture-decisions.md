# 1. Record architecture decisions

Date: 2026-11-03
Status: Accepted

## Context

Two products share one backend over a 28-week build. Decisions made early — the
order of the phases, how examiners sign in, where the thing is hosted — will be
questioned months later by people who were not in the room, including future us.
Reconstructing the reasoning from a commit log is guesswork.

## Decision

Every decision that would be expensive to reverse gets a short ADR in this folder,
numbered in sequence and never edited after acceptance. Superseding a decision
means writing a new ADR that says so, not rewriting the old one.

An ADR is one page: context, decision, consequences. If it needs more, the decision
is not yet clear enough to make.

## Consequences

Reviewers can point at an ADR instead of relitigating. A settled decision that is
not written down is not settled, so "ask before changing any settled decision"
becomes an enforceable instruction rather than an aspiration.

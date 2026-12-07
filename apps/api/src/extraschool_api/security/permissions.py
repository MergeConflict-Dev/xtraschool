"""Who may do what (SH-014).

DEVELOPMENT.md section 3.3 named six roles and says the privilege matrix is
"as in the requirements spec". That spec is not in this repository, so the
matrix below is derived from what each role exists to do and from the
endpoint list in section 3.4. **It is a proposal until somebody with the
spec in front of them checks it**, which is why it is one readable table
rather than a condition scattered over forty routers.

Two decisions shape everything here.

**Permissions, not role names, at the call site.** A router asks for
`Permission.WORDS_WRITE`, never for "admin or organiser". Role lists spread
through the codebase are how a new role ends up with silent gaps: adding
a role means finding every list that should have included it, and the ones
nobody finds fail closed in some places and open in others. With a matrix,
adding a role is one row.

**Grants are per evaluation.** A grant is `(user, role, evaluation_id|null)`
where null means "everywhere". Someone can be an Evaluator on one evaluation
and a Viewer on another, which is the normal case for a district with
several contests running, and a role column on `users` could never express
it.
"""

from __future__ import annotations

from enum import StrEnum


class Role(StrEnum):
    """The roles. Stored as text, so never rename one.

    Four are given to people on the portal: Admin, Organiser, Evaluator,
    Viewer. Examiner is the desktop app's, given by its own sign-in and never
    from the users screen. Judge was dropped on 2026-11-20 at the client's
    request -- an Evaluator already does the human check it existed for --
    and migration 0021 moved its grants to Viewer.
    """

    ADMIN = "admin"
    ORGANISER = "organiser"
    EVALUATOR = "evaluator"
    VIEWER = "viewer"
    EXAMINER = "examiner"


class Permission(StrEnum):
    """What a request is asking to do, named for the act rather than the route.

    Deliberately coarse. One permission per endpoint would be a second copy
    of the routing table that has to be kept in step with the first, and the
    questions people actually ask are of the form "can an Evaluator change
    a mark", not "can an Evaluator POST /entries/{id}/marks".
    """

    # --- administration
    USERS_READ = "users:read"
    USERS_WRITE = "users:write"
    AUDIT_READ = "audit:read"

    # --- evaluations
    EVALUATIONS_READ = "evaluations:read"
    EVALUATIONS_WRITE = "evaluations:write"
    #: Archive, finalise, reopen. Separated from WRITE because these end or
    #: reopen a contest and are not the same risk as renaming one.
    EVALUATIONS_LIFECYCLE = "evaluations:lifecycle"
    #: Delete a contest and everything under it, sheets included. Not
    #: undoable, so it is the platform's rather than a contest's: an Admin
    #: only, and only on a grant that is not scoped to one contest (see
    #: routers/evaluations.py). Archiving is what everybody else reaches for.
    EVALUATIONS_DELETE = "evaluations:delete"
    RUBRIC_WRITE = "rubric:write"
    STUDENTS_WRITE = "students:write"
    #: Take students out of a contest's master. Separate from WRITE, which
    #: an Evaluator holds to upload the master and print labels: adding and
    #: correcting rows is routine, deciding a child is not in the contest
    #: after all is the organiser's call.
    STUDENTS_REMOVE = "students:remove"
    ENTRIES_READ = "entries:read"
    ENTRIES_WRITE = "entries:write"
    #: Start an AI scoring run.
    SCORING_RUN = "scoring:run"
    #: Accept the AI's mark, or replace it with a person's.
    HUMAN_CHECK = "human_check:write"
    RESULTS_READ = "results:read"
    RESULTS_EXPORT = "results:export"

    # --- the platform's own settings
    #: Change what the portal has decided for everybody: today, which Spell
    #: Bee scopes an examiner may run. Its own permission rather than part
    #: of WORDS_WRITE, because "may edit the word list" and "decides which
    #: contests happen" are not the same right -- an Organiser holds the
    #: first to prepare a contest and must not hold the second.
    SETTINGS_WRITE = "settings:write"

    # --- spell bee
    WORDS_READ = "words:read"
    WORDS_WRITE = "words:write"
    #: Create examiner accounts and revoke their devices.
    EXAMINERS_MANAGE = "examiners:manage"
    #: What the desktop app does: pull word deltas, push finished sessions.
    EXAM_SYNC = "exam:sync"
    EXAM_RESULTS_WRITE = "exam_results:write"
    #: Read back what examiners ran: the sessions report (PT-043). Separate
    #: from EXAMINERS_MANAGE because seeing which contests happened is not
    #: the same right as creating accounts and revoking laptops -- a Viewer
    #: brought in to watch a contest needs the first and must not have the
    #: second.
    EXAM_RESULTS_READ = "exam_results:read"


_VIEWER: frozenset[Permission] = frozenset(
    {
        Permission.EVALUATIONS_READ,
        Permission.ENTRIES_READ,
        Permission.RESULTS_READ,
        Permission.WORDS_READ,
        Permission.EXAM_RESULTS_READ,
    }
)

#: An Evaluator runs the marking: uploads sheets, starts scoring runs, does
#: the human check, exports results. Not the rubric -- changing that after
#: entries exist invalidates marks already made, which is an organiser's
#: decision.
_EVALUATOR: frozenset[Permission] = _VIEWER | {
    Permission.HUMAN_CHECK,
    Permission.ENTRIES_WRITE,
    Permission.SCORING_RUN,
    Permission.RESULTS_EXPORT,
    Permission.STUDENTS_WRITE,
}

#: An Organiser owns a contest end to end, including the word list and the
#: examiners who read from it. Not users and not the audit log: those are
#: the platform's, not a contest's.
_ORGANISER: frozenset[Permission] = _EVALUATOR | {
    Permission.EVALUATIONS_WRITE,
    Permission.EVALUATIONS_LIFECYCLE,
    Permission.RUBRIC_WRITE,
    Permission.STUDENTS_REMOVE,
    Permission.WORDS_WRITE,
    Permission.EXAMINERS_MANAGE,
}

#: An Admin is an Organiser plus the platform: accounts, grants, the audit
#: log. Not a superuser flag that bypasses the matrix -- an Admin who could
#: do things no permission names is an Admin nothing can be tested against.
_ADMIN: frozenset[Permission] = _ORGANISER | {
    Permission.USERS_READ,
    Permission.USERS_WRITE,
    Permission.AUDIT_READ,
    Permission.EVALUATIONS_DELETE,
    Permission.SETTINGS_WRITE,
}

#: An Examiner is the desktop app, and nothing else. DEVELOPMENT.md 3.3:
#: "Examiner can only read words and write exam results." Note what is
#: absent: they cannot read a single evaluation, a student or a result, and
#: cannot edit the word list they draw from. The account exists on a laptop
#: that is carried to a school hall, so its reach is the blast radius if one
#: is lost.
_EXAMINER: frozenset[Permission] = frozenset(
    {
        Permission.WORDS_READ,
        Permission.EXAM_SYNC,
        Permission.EXAM_RESULTS_WRITE,
    }
)

ROLE_PERMISSIONS: dict[Role, frozenset[Permission]] = {
    Role.ADMIN: _ADMIN,
    Role.ORGANISER: _ORGANISER,
    Role.EVALUATOR: _EVALUATOR,
    Role.VIEWER: _VIEWER,
    Role.EXAMINER: _EXAMINER,
}


def permissions_for(roles: frozenset[Role]) -> frozenset[Permission]:
    """The union of everything these roles allow.

    Union, not intersection: holding two grants makes someone more able, not
    less. A person who is an Organiser on one evaluation and a Viewer on
    another is an Organiser when acting on the first.
    """
    allowed: set[Permission] = set()
    for role in roles:
        allowed |= ROLE_PERMISSIONS[role]
    return frozenset(allowed)


def allows(roles: frozenset[Role], permission: Permission) -> bool:
    return any(permission in ROLE_PERMISSIONS[role] for role in roles)


__all__ = ["ROLE_PERMISSIONS", "Permission", "Role", "allows", "permissions_for"]

"""Pure domain logic for the ExtraSchool platform.

Everything here is a pure function: no I/O, no database, no network, no clock.
Rubric resolution, scoring maths, ranking and human-check slicing live in this
package so they can be tested exhaustively and reused by the API and workers.

Coverage gate: 90% (see DEVELOPMENT.md section 7.4).
"""

__version__ = "0.0.0"

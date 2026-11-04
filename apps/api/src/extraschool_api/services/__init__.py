"""Use cases. Services own transactions and business rules.

A service takes plain arguments and returns plain objects or raises
ProblemError. It never sees a Request and never builds a Response, which is
what lets the same use case be called from a router, a Cloud Task handler and
a test without three code paths.
"""

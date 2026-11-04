"""HTTP only: parse, delegate, envelope.

A router reads the request, calls one service, wraps the result. It never
touches SQLAlchemy -- DEVELOPMENT.md section 3.1 -- because the moment a query
appears in a router it cannot be reused by a background handler, and it
escapes every test that exercises the service.
"""

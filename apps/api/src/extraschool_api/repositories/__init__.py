"""SQL lives here and nowhere else.

Repositories take and return models or primitives; they do not raise HTTP
errors and do not commit. The service owns the transaction boundary, because
one use case often spans several repositories and only the caller knows where
the unit of work ends.
"""

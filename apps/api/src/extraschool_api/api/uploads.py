"""Reading an uploaded spreadsheet into memory, with a ceiling.

Shared by the word list import (PT-048) and the student master (PT-006).
"""

from __future__ import annotations

from fastapi import UploadFile, status

from extraschool_api.api.errors import ErrorCode, ProblemError

#: Enough for a national word list or a national master several times over,
#: small enough that the wrong file is refused before it is read into
#: memory. Checked against the declared size and again while reading,
#: because content-length is whatever the client said it was.
MAX_UPLOAD_BYTES = 10 * 1024 * 1024


def _too_large() -> ProblemError:
    return ProblemError(
        status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
        ErrorCode.PAYLOAD_TOO_LARGE,
        f"That file is larger than {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.",
    )


async def read_upload(file: UploadFile) -> bytes:
    """Reads the body, refusing anything too big before it is in memory.

    The declared size is checked first because it is free, and then the read
    is capped anyway -- `content-length` is whatever the client said it was,
    and a chunked upload does not have to declare one at all.
    """
    if file.size is not None and file.size > MAX_UPLOAD_BYTES:
        raise _too_large()

    chunks: list[bytes] = []
    total = 0
    while chunk := await file.read(64 * 1024):
        total += len(chunk)
        if total > MAX_UPLOAD_BYTES:
            raise _too_large()
        chunks.append(chunk)

    if total == 0:
        raise ProblemError(422, ErrorCode.UNPROCESSABLE, "No file was uploaded.")
    return b"".join(chunks)

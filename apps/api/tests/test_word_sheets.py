"""Excel import and export for the word list (PT-048).

The word list is maintained in a spreadsheet by the people who own it, so
these tests are mostly about what a real spreadsheet looks like after three
people have edited it: renamed headers, reordered columns, a stray blank row,
a level Excel decided was a float, and the same word entered twice by two
people who were not talking to each other.

The two that matter most are the idempotent re-import and the dry run. A
second import of the same file must be free, because the trigger bumps
`version` on any UPDATE and a no-op save would tell every examiner in the
country to re-download an unchanged list. And a preview that does not match
what the real run does is worse than no preview at all.
"""

from __future__ import annotations

from io import BytesIO
from typing import Any

import pytest
from httpx import AsyncClient
from openpyxl import Workbook, load_workbook

from extraschool_api.models.user import User
from extraschool_api.services import word_sheets as sheets

WORDS = "/api/words"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def book(rows: list[list[Any]], headers: list[str] | None = None) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(headers if headers is not None else ["Word", "Meaning", "Level", "Scope"])
    for row in rows:
        ws.append(row)
    buffer = BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


async def upload(client: AsyncClient, data: bytes, *, dry_run: bool = False) -> dict:
    response = await client.post(
        f"{WORDS}/import",
        params={"dry_run": str(dry_run).lower()},
        files={"file": ("words.xlsx", data, XLSX)},
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def rows_of(data: bytes) -> list[tuple]:
    wb = load_workbook(BytesIO(data))
    return list(wb.active.iter_rows(values_only=True))


# ------------------------------------------------------------- the reader


class TestParsing:
    def test_reads_a_plain_sheet(self) -> None:
        parsed = sheets.parse(book([["atlas", "A book of maps.", 1, "both"]]))
        assert len(parsed.rows) == 1
        assert parsed.rows[0].word == "atlas"
        assert parsed.rows[0].level == 1
        assert parsed.rows[0].ok

    @pytest.mark.parametrize(
        "header", ["Word", "word", "WORD", " Word ", "Term", "Spelling", "Words"]
    )
    def test_header_spellings_are_all_the_same_column(self, header: str) -> None:
        # Somebody will rename it. Failing the whole import because a header
        # gained a capital letter wastes an afternoon for no safety.
        parsed = sheets.parse(book([["atlas", 1]], headers=[header, "Level"]))
        assert parsed.rows[0].word == "atlas"

    def test_columns_may_be_in_any_order(self) -> None:
        parsed = sheets.parse(
            book(
                [[2, "both", "atlas", "A book of maps."]],
                headers=["Level", "Scope", "Word", "Meaning"],
            )
        )
        row = parsed.rows[0]
        assert (row.word, row.level, row.scope) == ("atlas", 2, "both")

    def test_extra_columns_are_ignored(self) -> None:
        # An export annotated with "checked by" is still a valid import.
        parsed = sheets.parse(
            book(
                [["atlas", "A book of maps.", 1, "both", "Priya", "2026-01-01"]],
                headers=["Word", "Meaning", "Level", "Scope", "Checked by", "On"],
            )
        )
        assert parsed.rows[0].ok

    def test_a_level_excel_made_a_float_still_reads_as_an_integer(self) -> None:
        # openpyxl hands back 2.0, and str(2.0) is "2.0", which would be
        # rejected as not a level. Every numeric column has this problem.
        parsed = sheets.parse(book([["atlas", "A book of maps.", 2.0, "both"]]))
        assert parsed.rows[0].level == 2
        assert parsed.rows[0].ok

    def test_whitespace_is_trimmed_and_collapsed(self) -> None:
        parsed = sheets.parse(book([["  sea   horse  ", "  A fish.  ", 1, " both "]]))
        row = parsed.rows[0]
        assert row.word == "sea horse"
        assert row.meaning == "A fish."
        assert row.scope == "both"

    def test_blank_rows_are_skipped_not_rejected(self) -> None:
        parsed = sheets.parse(
            book(
                [
                    ["atlas", "A book of maps.", 1, "both"],
                    [None, None, None, None],
                    ["beacon", "", 1, "both"],
                ]
            )
        )
        assert [row.word for row in parsed.rows] == ["atlas", "beacon"]

    def test_scope_defaults_to_both_when_the_column_is_missing(self) -> None:
        # The widest, least surprising reading. The alternative is rejecting
        # a perfectly good two-column sheet of words and levels.
        parsed = sheets.parse(book([["atlas", 1]], headers=["Word", "Level"]))
        assert parsed.rows[0].scope == "both"
        assert parsed.rows[0].ok

    @pytest.mark.parametrize(
        ("raw", "expected"),
        [("national", "national"), ("N", "national"), ("State", "state"), ("all", "both")],
    )
    def test_scope_aliases(self, raw: str, expected: str) -> None:
        parsed = sheets.parse(book([["atlas", "", 1, raw]]))
        assert parsed.rows[0].scope == expected

    def test_row_numbers_are_the_ones_excel_shows(self) -> None:
        # Including the header, because that is the number the person fixing
        # the file is looking at.
        parsed = sheets.parse(book([["atlas", "", 1, "both"], ["", "", 1, "both"]]))
        assert parsed.rows[1].number == 3

    @pytest.mark.parametrize(
        ("row", "fragment"),
        [
            ([" ", "", 1, "both"], "No word"),
            (["x" * 101, "", 1, "both"], "longer than"),
            (["atlas", "m" * 1001, 1, "both"], "meaning is longer"),
            (["atlas", "", 3, "both"], "Level must be"),
            (["atlas", "", "", "both"], "Level must be"),
            (["atlas", "", 1, "galactic"], "Scope must be"),
            (["atlas", "", 2, "both"], "Level 2 words need a meaning"),
        ],
    )
    def test_each_rejection_says_why(self, row: list[Any], fragment: str) -> None:
        parsed = sheets.parse(book([row]))
        assert not parsed.rows[0].ok
        assert fragment in (parsed.rows[0].error or "")

    def test_a_sheet_with_no_word_column_is_refused_whole(self) -> None:
        with pytest.raises(sheets.SheetError, match="word"):
            sheets.parse(book([["x", 1]], headers=["Thing", "Level"]))

    def test_an_empty_sheet_is_refused(self) -> None:
        wb = Workbook()
        buffer = BytesIO()
        wb.save(buffer)
        with pytest.raises(sheets.SheetError):
            sheets.parse(buffer.getvalue())

    def test_a_header_with_no_rows_is_refused(self) -> None:
        with pytest.raises(sheets.SheetError, match="no rows"):
            sheets.parse(book([]))

    def test_something_that_is_not_a_spreadsheet_is_refused_kindly(self) -> None:
        with pytest.raises(sheets.SheetError, match="could not be read"):
            sheets.parse(b"this is not a workbook")


# ------------------------------------------------------------- the writer


class TestTemplate:
    def test_has_the_headers_the_reader_accepts(self) -> None:
        # The loop that has to close: a template the importer rejects.
        parsed = sheets.parse(sheets.template())
        assert all(row.ok for row in parsed.rows)

    def test_shows_an_example_of_each_level(self) -> None:
        parsed = sheets.parse(sheets.template())
        assert {row.level for row in parsed.rows} == {1, 2}


class TestExport:
    def test_round_trips_through_the_reader(self) -> None:
        class Row:
            def __init__(
                self,
                word: str,
                meaning: str | None,
                level: int,
                scope: str,
                class_number: int | None = None,
            ) -> None:
                self.word, self.meaning, self.level, self.scope = word, meaning, level, scope
                self.class_number = class_number

        data = sheets.export(
            [
                Row("atlas", "A book of maps.", 2, "national", 7),
                # No class, which is what every word added before classes
                # existed looks like. It must still round-trip.
                Row("bicycle", None, 1, "both"),
            ]
        )
        parsed = sheets.parse(data)
        assert [row.word for row in parsed.rows] == ["atlas", "bicycle"]
        assert [row.class_number for row in parsed.rows] == [7, None]
        assert all(row.ok for row in parsed.rows)


# ------------------------------------------------------------ the endpoints


class TestImportEndpoint:
    async def test_needs_a_session(self, client: AsyncClient) -> None:
        response = await client.post(
            f"{WORDS}/import", files={"file": ("w.xlsx", book([["atlas", "", 1, "both"]]), XLSX)}
        )
        assert response.status_code == 401

    async def test_adds_new_words(self, client: AsyncClient, signed_in: User) -> None:
        report = await upload(client, book([["atlas", "", 1, "both"], ["beacon", "", 1, "state"]]))
        assert (report["added"], report["updated"], report["rejected"]) == (2, 0, 0)

        listed = (await client.get(WORDS)).json()["data"]
        assert sorted(row["word"] for row in listed) == ["atlas", "beacon"]

    async def test_updates_a_word_that_is_already_there(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        await upload(client, book([["atlas", "Old meaning.", 1, "both"]]))
        report = await upload(client, book([["atlas", "A book of maps.", 1, "both"]]))

        assert (report["added"], report["updated"]) == (0, 1)
        listed = (await client.get(WORDS)).json()["data"]
        assert listed[0]["meaning"] == "A book of maps."

    async def test_matching_ignores_case(self, client: AsyncClient, signed_in: User) -> None:
        await upload(client, book([["Atlas", "", 1, "both"]]))
        report = await upload(client, book([["ATLAS", "A book of maps.", 1, "both"]]))
        assert report["updated"] == 1
        assert report["added"] == 0

    async def test_importing_the_same_file_twice_is_free(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """The whole list must not re-download because somebody clicked twice.

        `version` is bumped by a trigger on every UPDATE, so an import that
        re-saves unchanged rows would tell every examiner in the country to
        sync a word list that did not change.
        """
        data = book([["atlas", "A book of maps.", 1, "both"], ["beacon", "A fire.", 1, "state"]])
        await upload(client, data)
        before = {r["word"]: r["version"] for r in (await client.get(WORDS)).json()["data"]}

        report = await upload(client, data)
        assert (report["added"], report["updated"], report["unchanged"]) == (0, 0, 2)

        after = {r["word"]: r["version"] for r in (await client.get(WORDS)).json()["data"]}
        assert after == before

    async def test_names_the_row_and_the_reason_for_each_rejection(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        report = await upload(
            client,
            book([["atlas", "", 1, "both"], ["", "", 1, "both"], ["beacon", "", 2, "both"]]),
        )
        assert report["added"] == 1
        assert report["rejected"] == 2

        rejected = {
            row["row"]: row["reason"] for row in report["rows"] if row["action"] == "rejected"
        }
        assert set(rejected) == {3, 4}
        assert "No word" in rejected[3]
        assert "meaning" in rejected[4]

    async def test_a_duplicate_inside_the_file_names_the_earlier_row(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # The common real failure: two people added the same word to
        # different parts of the sheet.
        report = await upload(
            client,
            book([["atlas", "", 1, "both"], ["beacon", "", 1, "both"], ["Atlas", "", 1, "both"]]),
        )
        assert report["added"] == 2
        assert report["rejected"] == 1
        clash = next(row for row in report["rows"] if row["action"] == "rejected")
        assert clash["row"] == 4
        assert "row 2" in clash["reason"]

    async def test_a_good_row_still_lands_when_another_is_rejected(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # Per-row, not all-or-nothing: a 500-word import must not be lost
        # because one row has a typo.
        await upload(client, book([["atlas", "", 1, "both"], ["", "", 1, "both"]]))
        assert len((await client.get(WORDS)).json()["data"]) == 1

    async def test_a_word_missing_from_the_file_is_not_withdrawn(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """Deleting by omission turns a partial sheet into a catastrophe.

        Somebody will one day import a file containing only the twelve words
        they just wrote.
        """
        await upload(client, book([["atlas", "", 1, "both"], ["beacon", "", 1, "both"]]))
        await upload(client, book([["atlas", "", 1, "both"]]))
        listed = (await client.get(WORDS)).json()["data"]
        assert sorted(row["word"] for row in listed) == ["atlas", "beacon"]

    async def test_a_file_that_is_not_a_spreadsheet_is_a_422(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        response = await client.post(
            f"{WORDS}/import", files={"file": ("w.xlsx", b"not a workbook", XLSX)}
        )
        assert response.status_code == 422
        assert "spreadsheet" in response.json()["detail"]

    async def test_an_empty_upload_is_a_422(self, client: AsyncClient, signed_in: User) -> None:
        response = await client.post(f"{WORDS}/import", files={"file": ("w.xlsx", b"", XLSX)})
        assert response.status_code == 422


class TestDryRun:
    async def test_reports_without_writing(self, client: AsyncClient, signed_in: User) -> None:
        report = await upload(client, book([["atlas", "", 1, "both"]]), dry_run=True)
        assert report["dry_run"] is True
        assert report["added"] == 1
        assert (await client.get(WORDS)).json()["data"] == []

    async def test_says_the_same_thing_the_real_run_will(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """A preview that disagrees with the run is worse than no preview.

        Same file, same code path, compared field by field apart from the
        flag itself.
        """
        await upload(client, book([["atlas", "Old.", 1, "both"]]))
        data = book([["atlas", "New.", 1, "both"], ["beacon", "", 1, "both"], ["", "", 1, "both"]])

        preview = await upload(client, data, dry_run=True)
        real = await upload(client, data)

        assert preview["rows"] == real["rows"]
        for field in ("added", "updated", "unchanged", "rejected"):
            assert preview[field] == real[field], field

    async def test_leaves_an_existing_word_untouched(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        await upload(client, book([["atlas", "Old.", 1, "both"]]))
        before = (await client.get(WORDS)).json()["data"][0]

        await upload(client, book([["atlas", "New.", 2, "state"]]), dry_run=True)
        after = (await client.get(WORDS)).json()["data"][0]
        assert after == before


class TestTemplateEndpoint:
    async def test_needs_a_session(self, client: AsyncClient) -> None:
        assert (await client.get(f"{WORDS}/template")).status_code == 401

    async def test_is_not_mistaken_for_a_word_id(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # FastAPI matches /words/{word_id} too; if that won, this would be a
        # 422 about 'template' not being a UUID.
        response = await client.get(f"{WORDS}/template")
        assert response.status_code == 200
        assert response.headers["content-type"] == XLSX

    async def test_downloads_with_a_filename(self, client: AsyncClient, signed_in: User) -> None:
        response = await client.get(f"{WORDS}/template")
        assert "attachment" in response.headers["content-disposition"]
        assert ".xlsx" in response.headers["content-disposition"]

    async def test_can_be_filled_in_and_imported(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # The loop that has to close, end to end over HTTP.
        template = (await client.get(f"{WORDS}/template")).content
        report = await upload(client, template)
        assert report["added"] == 2
        assert report["rejected"] == 0


class TestExportEndpoint:
    async def test_needs_a_session(self, client: AsyncClient) -> None:
        assert (await client.get(f"{WORDS}/export")).status_code == 401

    async def test_carries_the_applied_filters(self, client: AsyncClient, signed_in: User) -> None:
        await upload(
            client,
            book(
                [
                    ["atlas", "A book of maps.", 1, "national"],
                    ["beacon", "A fire.", 1, "state"],
                    ["cycle", "A wheel.", 1, "state"],
                ]
            ),
        )
        response = await client.get(f"{WORDS}/export", params={"scope": "state"})
        assert response.status_code == 200

        rows = rows_of(response.content)
        words = [row[0] for row in rows[1:]]
        assert sorted(words) == ["beacon", "cycle"]

    async def test_search_narrows_it_too(self, client: AsyncClient, signed_in: User) -> None:
        await upload(client, book([["atlas", "", 1, "both"], ["beacon", "", 1, "both"]]))
        response = await client.get(f"{WORDS}/export", params={"q": "atl"})
        assert [row[0] for row in rows_of(response.content)[1:]] == ["atlas"]

    async def test_is_alphabetical(self, client: AsyncClient, signed_in: User) -> None:
        # For a person to read and edit, not for a machine to sync.
        await upload(client, book([["cycle", "", 1, "both"], ["atlas", "", 1, "both"]]))
        words = [row[0] for row in rows_of((await client.get(f"{WORDS}/export")).content)[1:]]
        assert words == sorted(words)

    async def test_leaves_out_withdrawn_words(self, client: AsyncClient, signed_in: User) -> None:
        await upload(client, book([["atlas", "", 1, "both"], ["beacon", "", 1, "both"]]))
        listed = (await client.get(WORDS)).json()["data"]
        await client.delete(f"{WORDS}/{listed[0]['id']}")

        words = [row[0] for row in rows_of((await client.get(f"{WORDS}/export")).content)[1:]]
        assert words == ["beacon"]

    async def test_exports_everything_not_just_one_page(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # An export of the first 25 words is not an export.
        await upload(client, book([[f"word{n:03d}", "", 1, "both"] for n in range(60)]))
        rows = rows_of((await client.get(f"{WORDS}/export")).content)
        assert len(rows) == 61  # 60 words plus the header

    async def test_round_trips_back_through_import_unchanged(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """Export, re-import, nothing moves.

        The export is deliberately the same shape the importer reads. If it
        were a prettier export-only layout, this would be a file nobody can
        send back -- which for a list that lives in Excel loses the point.
        """
        await upload(
            client, book([["atlas", "A book of maps.", 2, "national"], ["cycle", "", 1, "both"]])
        )
        exported = (await client.get(f"{WORDS}/export")).content

        report = await upload(client, exported)
        assert (report["added"], report["updated"], report["unchanged"]) == (0, 0, 2)


class TestQueueingAudio:
    def test_is_a_named_no_op_until_pt_039(self) -> None:
        # A named function rather than a `# TODO`, so landing PT-039 and
        # SH-016 is a change to one place rather than a hunt.
        from extraschool_api.services.words import queue_audio

        assert queue_audio([]) is None
        assert queue_audio(["atlas"]) is None

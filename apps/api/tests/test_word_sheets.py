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
# The default `book` header omits class and phonetic. Both matter once the
# same spelling can appear in two contests, so the scope tests spell out the
# full sheet the real import uses.
HEADERS_WITH_CLASS = ["Word", "Meaning", "Phonetic", "Level", "Class", "Scope"]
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


@pytest.fixture
def queued(monkeypatch: pytest.MonkeyPatch):
    """What was put on the queue, without running it.

    The test queue is the inline one, which runs a job the moment it is
    enqueued -- deliberately, so a broken handler fails in the test that
    enqueued it. Here that would mean a real call to Google for every word
    an import touches, so the enqueue is recorded instead.
    """
    from extraschool_api.services import tasks as task_module

    calls: list[dict] = []

    async def record(self, name, payload=None, *, key=None, delay=None):
        calls.append({"name": name, "payload": payload, "key": key})
        return key or name

    monkeypatch.setattr(task_module.InlineQueue, "enqueue", record)
    return lambda: calls


def rows_of(data: bytes) -> list[tuple]:
    wb = load_workbook(BytesIO(data))
    return list(wb.active.iter_rows(values_only=True))


# ------------------------------------------------------------- the reader


class TestParsing:
    def test_reads_a_plain_sheet(self) -> None:
        parsed = sheets.parse(book([["atlas", "A book of maps.", 1, "state"]]))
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
                [[2, "state", "atlas", "A book of maps."]],
                headers=["Level", "Scope", "Word", "Meaning"],
            )
        )
        row = parsed.rows[0]
        assert (row.word, row.level, row.scope) == ("atlas", 2, "state")

    def test_extra_columns_are_ignored(self) -> None:
        # An export annotated with "checked by" is still a valid import.
        parsed = sheets.parse(
            book(
                [["atlas", "A book of maps.", 1, "state", "Priya", "2026-01-01"]],
                headers=["Word", "Meaning", "Level", "Scope", "Checked by", "On"],
            )
        )
        assert parsed.rows[0].ok

    def test_a_level_excel_made_a_float_still_reads_as_an_integer(self) -> None:
        # openpyxl hands back 2.0, and str(2.0) is "2.0", which would be
        # rejected as not a level. Every numeric column has this problem.
        parsed = sheets.parse(book([["atlas", "A book of maps.", 2.0, "state"]]))
        assert parsed.rows[0].level == 2
        assert parsed.rows[0].ok

    def test_whitespace_is_trimmed_and_collapsed(self) -> None:
        parsed = sheets.parse(book([["  sea   horse  ", "  A fish.  ", 1, " state "]]))
        row = parsed.rows[0]
        assert row.word == "sea horse"
        assert row.meaning == "A fish."
        assert row.scope == "state"

    def test_blank_rows_are_skipped_not_rejected(self) -> None:
        parsed = sheets.parse(
            book(
                [
                    ["atlas", "A book of maps.", 1, "state"],
                    [None, None, None, None],
                    ["beacon", "", 1, "state"],
                ]
            )
        )
        assert [row.word for row in parsed.rows] == ["atlas", "beacon"]

    def test_a_level_1_word_with_no_scope_is_a_state_word(self) -> None:
        # Not a guess: every Level 1 word belongs to the state contest, so a
        # two-column sheet of words and levels still imports.
        parsed = sheets.parse(book([["atlas", 1]], headers=["Word", "Level"]))
        assert parsed.rows[0].scope == "state"
        assert parsed.rows[0].ok

    def test_a_level_2_word_with_no_scope_is_rejected(self) -> None:
        """Level 2 is split between the contests, so the sheet has to say.

        This used to default to 'state', which was the widest reading when
        there was one undivided pool. There is no widest reading now -- a
        word is in the state contest or the national one -- and guessing
        would quietly put half a class's words in the wrong contest.
        """
        parsed = sheets.parse(
            book([["atlas", "a book of maps", 2]], headers=["Word", "Meaning", "Level"])
        )
        assert not parsed.rows[0].ok
        assert parsed.rows[0].error == "Scope is required for Level 2 words: state or national."

    def test_a_blank_scope_cell_is_read_the_same_as_a_missing_column(self) -> None:
        parsed = sheets.parse(book([["atlas", "", 1, ""]]))
        assert parsed.rows[0].scope == "state"
        assert parsed.rows[0].ok

    def test_both_is_no_longer_read_at_all(self) -> None:
        """A sheet exported before the contest split now fails every row.

        That is the right outcome rather than a regression. Those words have
        since been divided between the two contests, and re-importing the
        old file as anything -- state, national, or a guess -- would undo
        the division without telling anybody.
        """
        parsed = sheets.parse(book([["atlas", "", 1, "both"]]))
        assert not parsed.rows[0].ok
        assert parsed.rows[0].error == "Scope must be national or state."

    def test_an_unreadable_scope_names_only_the_values_on_offer(self) -> None:
        parsed = sheets.parse(book([["atlas", "", 1, "regional"]]))
        assert not parsed.rows[0].ok
        assert parsed.rows[0].error == "Scope must be national or state."

    @pytest.mark.parametrize(
        ("raw", "expected"),
        [("national", "national"), ("N", "national"), ("State", "state"), ("s", "state")],
    )
    def test_scope_aliases(self, raw: str, expected: str) -> None:
        parsed = sheets.parse(book([["atlas", "", 1, raw]]))
        assert parsed.rows[0].scope == expected

    def test_row_numbers_are_the_ones_excel_shows(self) -> None:
        # Including the header, because that is the number the person fixing
        # the file is looking at.
        parsed = sheets.parse(book([["atlas", "", 1, "state"], ["", "", 1, "state"]]))
        assert parsed.rows[1].number == 3

    @pytest.mark.parametrize(
        ("row", "fragment"),
        [
            ([" ", "", 1, "state"], "No word"),
            (["x" * 101, "", 1, "state"], "longer than"),
            (["atlas", "m" * 1001, 1, "state"], "meaning is longer"),
            (["atlas", "", 3, "state"], "Level must be"),
            (["atlas", "", "", "state"], "Level must be"),
            (["atlas", "", 1, "galactic"], "Scope must be"),
            (["atlas", "", 2, "state"], "Level 2 words need a meaning"),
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
                phonetic: str | None = None,
            ) -> None:
                self.word, self.meaning, self.level, self.scope = word, meaning, level, scope
                self.class_number = class_number
                self.phonetic = phonetic

        data = sheets.export(
            [
                Row("atlas", "A book of maps.", 2, "national", 7),
                # No class, which is what every word added before classes
                # existed looks like. It must still round-trip.
                Row("bicycle", None, 1, "state"),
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
            f"{WORDS}/import", files={"file": ("w.xlsx", book([["atlas", "", 1, "state"]]), XLSX)}
        )
        assert response.status_code == 401

    async def test_adds_new_words(self, client: AsyncClient, signed_in: User) -> None:
        report = await upload(client, book([["atlas", "", 1, "state"], ["beacon", "", 1, "state"]]))
        assert (report["added"], report["updated"], report["rejected"]) == (2, 0, 0)

        listed = (await client.get(WORDS)).json()["data"]
        assert sorted(row["word"] for row in listed) == ["atlas", "beacon"]

    async def test_updates_a_word_that_is_already_there(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        await upload(client, book([["atlas", "Old meaning.", 1, "state"]]))
        report = await upload(client, book([["atlas", "A book of maps.", 1, "state"]]))

        assert (report["added"], report["updated"]) == (0, 1)
        listed = (await client.get(WORDS)).json()["data"]
        assert listed[0]["meaning"] == "A book of maps."

    async def test_matching_ignores_case(self, client: AsyncClient, signed_in: User) -> None:
        await upload(client, book([["Atlas", "", 1, "state"]]))
        report = await upload(client, book([["ATLAS", "A book of maps.", 1, "state"]]))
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
        data = book([["atlas", "A book of maps.", 1, "state"], ["beacon", "A fire.", 1, "state"]])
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
            book([["atlas", "", 1, "state"], ["", "", 1, "state"], ["beacon", "", 2, "state"]]),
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
            book(
                [["atlas", "", 1, "state"], ["beacon", "", 1, "state"], ["Atlas", "", 1, "state"]]
            ),
        )
        assert report["added"] == 2
        assert report["rejected"] == 1
        clash = next(row for row in report["rows"] if row["action"] == "rejected")
        assert clash["row"] == 4
        assert "row 2" in clash["reason"]

    async def test_one_spelling_can_be_two_contests_in_one_class(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """The phonetic set overlaps the audio list on purpose.

        ELEPHANT is a Class 1 word in the state audio round and the same
        Class 1 word in the national reading round, where the child sees a
        transcription instead of hearing it. They are two rows because they
        are two different questions. A matching key of (word, class) -- what
        this was before the contests split -- rejected the second as a
        duplicate of the first, which would have thrown away the national
        half of every class on import.
        """
        report = await upload(
            client,
            book(
                [
                    ["elephant", "", "", 1, 1, "state"],
                    ["elephant", "", "ˈel.ɪ.fənt", 1, 1, "national"],
                ],
                headers=HEADERS_WITH_CLASS,
            ),
        )
        assert (report["added"], report["rejected"]) == (2, 0)

        listed = (await client.get(WORDS)).json()["data"]
        assert sorted(row["scope"] for row in listed) == ["national", "state"]

    async def test_a_true_repeat_is_still_caught_within_one_contest(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # Widening the key must not widen it so far that nothing clashes.
        report = await upload(
            client,
            book(
                [
                    ["elephant", "", "", 1, 1, "state"],
                    ["Elephant", "", "", 1, 1, "state"],
                ],
                headers=HEADERS_WITH_CLASS,
            ),
        )
        assert (report["added"], report["rejected"]) == (1, 1)
        clash = next(row for row in report["rows"] if row["action"] == "rejected")
        assert "row 2" in clash["reason"]

    async def test_the_national_row_does_not_rewrite_the_state_one(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """The two halves arrive in separate files, and the second must add.

        Treated as an edit, importing the phonetic set would have replaced
        each state word with a transcription that nothing in the state round
        reads aloud -- a silent round, found on the day.
        """
        await upload(
            client,
            book([["elephant", "A large animal.", "", 1, 1, "state"]], headers=HEADERS_WITH_CLASS),
        )
        before = (await client.get(WORDS)).json()["data"][0]

        report = await upload(
            client,
            book([["elephant", "", "ˈel.ɪ.fənt", 1, 1, "national"]], headers=HEADERS_WITH_CLASS),
        )
        assert (report["added"], report["updated"]) == (1, 0)

        listed = (await client.get(WORDS)).json()["data"]
        state = next(row for row in listed if row["scope"] == "state")
        assert state["meaning"] == "A large animal."
        assert state["phonetic"] is None
        # Untouched means untouched: a bumped version is a re-download for
        # every examiner holding a word that did not change.
        assert state["version"] == before["version"]

    async def test_a_good_row_still_lands_when_another_is_rejected(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # Per-row, not all-or-nothing: a 500-word import must not be lost
        # because one row has a typo.
        await upload(client, book([["atlas", "", 1, "state"], ["", "", 1, "state"]]))
        assert len((await client.get(WORDS)).json()["data"]) == 1

    async def test_a_word_missing_from_the_file_is_not_withdrawn(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """Deleting by omission turns a partial sheet into a catastrophe.

        Somebody will one day import a file containing only the twelve words
        they just wrote.
        """
        await upload(client, book([["atlas", "", 1, "state"], ["beacon", "", 1, "state"]]))
        await upload(client, book([["atlas", "", 1, "state"]]))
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
        report = await upload(client, book([["atlas", "", 1, "state"]]), dry_run=True)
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
        await upload(client, book([["atlas", "Old.", 1, "state"]]))
        data = book(
            [["atlas", "New.", 1, "state"], ["beacon", "", 1, "state"], ["", "", 1, "state"]]
        )

        preview = await upload(client, data, dry_run=True)
        real = await upload(client, data)

        assert preview["rows"] == real["rows"]
        for field in ("added", "updated", "unchanged", "rejected"):
            assert preview[field] == real[field], field

    async def test_leaves_an_existing_word_untouched(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        await upload(client, book([["atlas", "Old.", 1, "state"]]))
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
        # Three example rows now: the template also has to show where a
        # pronunciation goes, which the two original rows could not.
        assert report["added"] == 3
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
        await upload(client, book([["atlas", "", 1, "state"], ["beacon", "", 1, "state"]]))
        response = await client.get(f"{WORDS}/export", params={"q": "atl"})
        assert [row[0] for row in rows_of(response.content)[1:]] == ["atlas"]

    async def test_is_alphabetical(self, client: AsyncClient, signed_in: User) -> None:
        # For a person to read and edit, not for a machine to sync.
        await upload(client, book([["cycle", "", 1, "state"], ["atlas", "", 1, "state"]]))
        words = [row[0] for row in rows_of((await client.get(f"{WORDS}/export")).content)[1:]]
        assert words == sorted(words)

    async def test_leaves_out_withdrawn_words(self, client: AsyncClient, signed_in: User) -> None:
        await upload(client, book([["atlas", "", 1, "state"], ["beacon", "", 1, "state"]]))
        listed = (await client.get(WORDS)).json()["data"]
        await client.delete(f"{WORDS}/{listed[0]['id']}")

        words = [row[0] for row in rows_of((await client.get(f"{WORDS}/export")).content)[1:]]
        assert words == ["beacon"]

    async def test_exports_everything_not_just_one_page(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # An export of the first 25 words is not an export.
        await upload(client, book([[f"word{n:03d}", "", 1, "state"] for n in range(60)]))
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
            client, book([["atlas", "A book of maps.", 2, "national"], ["cycle", "", 1, "state"]])
        )
        exported = (await client.get(f"{WORDS}/export")).content

        report = await upload(client, exported)
        assert (report["added"], report["updated"], report["unchanged"]) == (0, 0, 2)


class TestQueueingAudio:
    """Landed 2026-11-23. It was a named no-op while no handler existed.

    Without this, a word added in the portal is only ever spoken in the
    British voice: nothing would generate the Indian recording until
    somebody remembered to run a backfill, which is exactly the kind of
    thing that is remembered the day after a contest.
    """

    async def test_an_imported_word_is_queued_to_be_spoken(
        self, client: AsyncClient, signed_in: User, queued
    ) -> None:
        await upload(client, book([["atlas", "A book of maps.", 1, "state"]]))
        assert [j["name"] for j in queued()] == ["generate_word_audio"]

    async def test_a_dry_run_queues_nothing(
        self, client: AsyncClient, signed_in: User, queued
    ) -> None:
        # Nothing was written, so there is nothing to speak. A job here
        # would generate audio for a word the database never kept.
        await upload(client, book([["atlas", "", 1, "state"]]), dry_run=True)
        assert queued() == []

    async def test_a_reimport_that_changes_nothing_queues_nothing(
        self, client: AsyncClient, signed_in: User, queued
    ) -> None:
        # The same rule the version trigger follows: an import that
        # re-saves unchanged rows must cost nothing. Paying Google to say
        # the same word again is this file's version of that.
        data = book([["atlas", "A book of maps.", 1, "state"]])
        await upload(client, data)
        before = len(queued())
        await upload(client, data)
        assert len(queued()) == before

    async def test_a_big_import_queues_one_backfill_not_one_job_per_word(
        self, client: AsyncClient, signed_in: User, queued
    ) -> None:
        """Each enqueue is its own Cloud Tasks call.

        One per word would mean thousands of them inside the upload
        request -- a timeout rather than a slow import. The backfill looks
        for exactly these words, since a word with no recording is what it
        selects, and works through them a page at a time.
        """
        from extraschool_api.services.words import BULK

        rows = [[f"word{n:04d}", "", 1, "state"] for n in range(BULK + 5)]
        await upload(client, book(rows))

        jobs = queued()
        assert [j["name"] for j in jobs] == ["backfill_word_audio"]

    async def test_a_small_import_still_names_each_word(
        self, client: AsyncClient, signed_in: User, queued
    ) -> None:
        await upload(client, book([["atlas", "", 1, "state"], ["beacon", "", 1, "state"]]))
        assert [j["name"] for j in queued()] == ["generate_word_audio"] * 2

    async def test_a_changed_spelling_arrives_as_a_new_word(
        self, client: AsyncClient, signed_in: User, queued
    ) -> None:
        """A spreadsheet cannot rename a word, and that is worth pinning.

        Rows are matched on (word, class, scope), so a corrected spelling
        is a different key: it is added, and the old word stays until
        somebody withdraws it. Which means the new one needs speaking and
        the old one needs nothing.
        """
        await upload(client, book([["atlas", "A book of maps.", 2, "state"]]))
        before = len(queued())

        await upload(client, book([["atlass", "A book of maps.", 2, "state"]]))

        words = sorted(w["word"] for w in (await client.get(WORDS)).json()["data"])
        assert words == ["ATLAS", "ATLASS"] or words == ["atlas", "atlass"]
        assert len(queued()) == before + 1

    async def test_a_corrected_meaning_is_not_respoken(
        self, client: AsyncClient, signed_in: User, queued
    ) -> None:
        # A meaning does not change how a word sounds.
        await upload(client, book([["atlas", "Old.", 2, "state"]]))
        before = len(queued())
        await upload(client, book([["atlas", "A book of maps.", 2, "state"]]))
        assert len(queued()) == before

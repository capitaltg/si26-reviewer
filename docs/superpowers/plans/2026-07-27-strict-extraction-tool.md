# Strict Extraction Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Bedrock guarantee that requirement extraction tool inputs match the declared schema, eliminating malformed stringified `requirements` arrays.

**Architecture:** Enable strict tool use on `EXTRACTION_TOOL` and adapt its JSON Schema to Bedrock's supported strict subset. Keep Pydantic and domain validation as the semantic boundary, and retain stringified-container decoding only as a backward-compatible diagnostic path.

**Tech Stack:** Python 3.12+, Anthropic Python SDK with Amazon Bedrock, Pydantic 2, pytest, PostgreSQL.

---

## Working-tree note

`worker/src/worker/extract.py` and `worker/tests/test_extract.py` already contain
uncommitted draft changes from diagnosis and spec refinement. Preserve those
changes. During execution, compare them against the exact changes below and do
not reset or overwrite unrelated user work. If a planned test and implementation
are already present, review them for equivalence and run the stated verification
instead of manufacturing a red phase by reverting user changes.

### Task 1: Lock the strict Bedrock schema contract

**Files:**
- Modify: `worker/tests/test_extract.py`
- Test: `worker/tests/test_extract.py`

- [ ] **Step 1: Add the JSON import used for schema inspection**

At the top of `worker/tests/test_extract.py`, keep imports ordered as:

```python
import copy
import json

import psycopg
import pytest
```

- [ ] **Step 2: Add failing tests for strict mode and the supported schema subset**

Add these tests after the existing stringified-container parser test:

```python
def test_extraction_tool_requests_strict_generation():
    assert extract.EXTRACTION_TOOL["strict"] is True


def test_extraction_tool_schema_satisfies_strict_requirements():
    schema = extract.EXTRACTION_TOOL["input_schema"]
    item = schema["properties"]["requirements"]["items"]
    deck_scope = schema["properties"]["deck_scope"]

    # Strict schemas require every property listed in `required` — including
    # the nullable, semantically optional ones — at every object level.
    for level in (schema, item, deck_scope):
        assert level["additionalProperties"] is False
        assert set(level["required"]) == set(level["properties"])

    assert {"weight", "supersedes_key"} <= set(item["required"])

    # Nullable fields use `anyOf`, and unsupported numeric bounds like
    # `minimum` must not appear anywhere in a strict schema.
    for name in ("weight", "supersedes_key"):
        assert item["properties"][name] == {
            "anyOf": [{"type": "string"}, {"type": "null"}]
        }
    assert deck_scope["properties"]["factor_ref"] == {
        "anyOf": [{"type": "string"}, {"type": "null"}]
    }
    assert "minimum" not in json.dumps(schema)
```

- [ ] **Step 3: Run the focused tests against an unimplemented baseline**

For a clean implementation branch, run:

```bash
cd worker
PYTHONPATH=src .venv/bin/pytest -q tests/test_extract.py \
  -k 'extraction_tool_requests_strict_generation or extraction_tool_schema_satisfies_strict_requirements'
```

Expected before implementation: both tests fail because `strict` is absent,
nullable fields use the list-form `type`, optional nullable properties are not
required, and `minimum` is present.

For this existing dirty working tree, record that the draft implementation is
already present and continue with the same command after Task 2; do not discard
the user's changes merely to recreate the failure.

### Task 2: Enable strict extraction with a Bedrock-compatible schema

**Files:**
- Modify: `worker/src/worker/extract.py:137-240` (the `EXTRACTION_TOOL` literal)
- Modify: `worker/tests/test_extract.py:659-667` (inside
  `test_run_extraction_allows_omitted_optional_fields`, which starts at line 635)
- Test: `worker/tests/test_extract.py`

- [ ] **Step 1: Enable strict generation on the extraction tool**

Add `strict` alongside the tool name:

```python
EXTRACTION_TOOL = {
    "name": "record_extraction",
    "strict": True,
    "description": (
        "Record every solicitation requirement, factor, limit, clause, "
        "or non-obligation amendment change with its source citation."
    ),
```

- [ ] **Step 2: Remove unsupported numeric constraints while retaining guidance**

Replace the `source_document` and `page_no` properties with:

```python
"source_document": {
    "type": "integer",
    "description": (
        "1-based [doc N] handle from the prompt; "
        "must be 1 or greater."
    ),
},
```

```python
"page_no": {
    "type": "integer",
    "description": (
        "1-based page number within the cited document; "
        "must be 1 or greater."
    ),
},
```

Do not change the Pydantic fields on `ExtractedRequirement`. They are not
adjacent in the model — `source_document` is declared near the top and `page_no`
several fields later — so leave both exactly where they are:

```python
source_document: int = Field(ge=1)
...
page_no: int = Field(ge=1)
```

Pydantic remains responsible for enforcing both lower bounds.

- [ ] **Step 3: Express nullable fields with `anyOf`**

Use the supported strict-schema representation:

```python
"weight": {"anyOf": [{"type": "string"}, {"type": "null"}]},
"supersedes_key": {
    "anyOf": [{"type": "string"}, {"type": "null"}]
},
```

For `deck_scope.factor_ref`, use:

```python
"factor_ref": {"anyOf": [{"type": "string"}, {"type": "null"}]},
```

- [ ] **Step 4: Require every declared object property**

The requirement-item `required` list must contain every property:

```python
"required": [
    "key",
    "source_document",
    "source",
    "ref",
    "text",
    "evidence_quote",
    "page_no",
    "applies_to",
    "obligation_type",
    "obligation_side",
    "classification_rationale",
    "weight",
    "supersedes_key",
],
```

Keep the existing root and `deck_scope` required lists and all three
`"additionalProperties": False` declarations.

- [ ] **Step 5: Update the optional-field integration assertion**

In `test_run_extraction_allows_omitted_optional_fields`, preserve the Pydantic
backward-compatibility assertion (`weight` and `supersedes_key` still default to
`None`) while asserting that strict generation requires the model to emit the
nullable fields:

```python
item = messages.calls[0]["tools"][0]["input_schema"]["properties"][
    "requirements"
]["items"]
assert {"weight", "supersedes_key"} <= set(item["required"])
for name in ("weight", "supersedes_key"):
    assert {"type": "null"} in item["properties"][name]["anyOf"]
```

- [ ] **Step 6: Run the strict-schema tests**

```bash
cd worker
PYTHONPATH=src .venv/bin/pytest -q tests/test_extract.py \
  -k 'extraction_tool_requests_strict_generation or extraction_tool_schema_satisfies_strict_requirements'
```

Expected: `2 passed`.

### Task 3: Preserve defensive decoding with precise malformed-JSON errors

**Files:**
- Modify: `worker/src/worker/extract.py:481-515`
- Modify: `worker/tests/test_extract.py:292-390`
- Test: `worker/tests/test_extract.py`

- [ ] **Step 1: Add parser regression tests**

Keep the existing one-layer test and add cases proving that historical
stringified values unwrap through multiple layers:

```python
def test_read_tool_result_coerces_double_stringified_requirements():
    valid = _valid_input()
    stringified = {
        "requirements": json.dumps(json.dumps(valid["requirements"])),
        "deck_scope": valid["deck_scope"],
    }

    result = extract._read_tool_result(_FakeMessage("tool_use", stringified))

    assert len(result.requirements) == len(valid["requirements"])


def test_read_tool_result_coerces_triple_stringified_requirements():
    valid = _valid_input()
    stringified = {
        "requirements": json.dumps(json.dumps(json.dumps(valid["requirements"]))),
        "deck_scope": valid["deck_scope"],
    }

    result = extract._read_tool_result(_FakeMessage("tool_use", stringified))

    assert len(result.requirements) == len(valid["requirements"])
```

Add a malformed-input diagnostic test:

```python
def test_read_tool_result_reports_malformed_stringified_json_location():
    valid = _valid_input()
    # Truncated mid-object: the string is not decodable JSON, so the precise
    # decoder location must survive instead of a generic list-type error.
    malformed = json.dumps(valid["requirements"])[:120]

    with pytest.raises(extract.ExtractionError) as excinfo:
        extract._read_tool_result(
            _FakeMessage(
                "tool_use",
                {"requirements": malformed, "deck_scope": valid["deck_scope"]},
            )
        )

    message = str(excinfo.value)
    assert "'requirements'" in message
    assert "line 1 column" in message
    assert "char " in message
    assert "list_type" not in message
```

- [ ] **Step 2: Run the new diagnostic test before implementing the parser change**

On a clean baseline:

```bash
cd worker
PYTHONPATH=src .venv/bin/pytest -q tests/test_extract.py \
  -k 'double_stringified or triple_stringified or reports_malformed_stringified_json_location'
```

Expected before implementation: the double/triple decoding cases or the precise
diagnostic case fail under the original single-layer, fail-open decoder.

- [ ] **Step 3: Implement bounded-by-input recursive decoding and diagnostics**

Replace `_coerce_stringified_containers` with:

```python
def _coerce_stringified_containers(tool_input):
    """Recover container fields a model returned as a JSON-encoded *string*.

    Strict tool use (see ``EXTRACTION_TOOL``) makes this unnecessary for current
    responses; it stays as a defensive layer for non-strict historical output.
    Models sometimes emit ``requirements``/``deck_scope`` as a stringified
    array/object (e.g. ``'[{...}]'``) inside the tool input instead of a native
    list/object. The string is itself valid JSON, so decode it back to the
    structure the schema expects. A field that is a string but not decodable
    JSON raises ``ExtractionError`` carrying the decoder location, rather than
    being repaired or downgraded to a generic Pydantic list-type error.
    """

    if not isinstance(tool_input, dict):
        return tool_input
    coerced = dict(tool_input)
    for field in ("requirements", "deck_scope"):
        value = coerced.get(field)
        # Tool adapters can serialize an already-stringified container more
        # than once. Unwrap JSON layers until the result is not a string, and
        # surface a malformed layer with its exact decoder location.
        while isinstance(value, str):
            try:
                value = json.loads(value)
            except json.JSONDecodeError as exc:
                raise ExtractionError(
                    f"invalid JSON-stringified extraction field {field!r}: "
                    f"{exc.msg} at line {exc.lineno} column {exc.colno} "
                    f"(char {exc.pos})"
                ) from exc
        coerced[field] = value
    return coerced
```

- [ ] **Step 4: Run all parser and schema contract tests**

```bash
cd worker
PYTHONPATH=src .venv/bin/pytest -q tests/test_extract.py -k 'stringified or extraction_tool_schema or extraction_tool_requests'
```

Expected: `6 passed` (one-, two-, and three-layer decoding; malformed
diagnostics; strict flag; strict schema).

- [ ] **Step 5: Commit the focused implementation**

Review the complete diff first:

```bash
git diff --check
git diff -- worker/src/worker/extract.py worker/tests/test_extract.py
```

Then commit only the two worker files:

```bash
git add worker/src/worker/extract.py worker/tests/test_extract.py
git commit -m "fix(worker): enforce strict extraction tool schema"
```

### Task 4: Verify the worker suite and live Bedrock schema

**Files:**
- Verify: `worker/src/worker/extract.py`
- Verify: `worker/tests/test_extract.py`

- [ ] **Step 1: Start the local test database**

From the repository root:

```bash
docker compose -f docker-compose.dev.yml up -d postgres-test
```

Expected: the `postgres-test` service is running and accepts connections on
port 5435.

- [ ] **Step 2: Run the complete extraction suite**

```bash
cd worker
PYTHONPATH=src .venv/bin/pytest -q tests/test_extract.py
```

Expected: `47 passed`.

- [ ] **Step 3: Run the complete worker suite**

```bash
cd worker
PYTHONPATH=src .venv/bin/pytest -q
```

Expected: `215 passed, 1 skipped` with no failures. The skip is
`tests/test_blob.py` — its live Blob round-trip is skipped unless
`BLOB_READ_WRITE_TOKEN` is set. If you run this step after sourcing
`worker/.env.local` (which defines that token), expect `216 passed` instead.
Either result is a pass for this plan; a *failure* count above zero is not.

- [ ] **Step 4: Probe the complete strict extraction schema on Bedrock**

Source the existing gitignored worker environment, then make a minimal call
using the real `EXTRACTION_TOOL`. Use a quoted heredoc rather than `python -c`:
the prompt text contains apostrophes, which would terminate a single-quoted
`-c` argument and fail with `SyntaxError: unterminated string literal` before
any request is sent.

```bash
cd worker
set -a
source .env.local
set +a
PYTHONPATH=src .venv/bin/python - <<'PY'
from anthropic import AnthropicBedrock
from worker import extract

client = AnthropicBedrock()
response = client.messages.create(
    model=extract.MODEL,
    max_tokens=2048,
    temperature=0,
    tools=[extract.EXTRACTION_TOOL],
    tool_choice={"type": "tool", "name": extract.EXTRACTION_TOOL["name"]},
    messages=[{
        "role": "user",
        "content": (
            "Record one administrative amendment note from [doc 1], page 1. "
            "Use key probe-1, source amendment, ref A.1, text and evidence_quote "
            "\"Amendment notice for schema verification.\", administrative, "
            "content, government, no weight, no supersession. Resolve deck scope "
            "as false with factor_ref null."
        ),
    }],
)
block = next(b for b in response.content if getattr(b, "type", None) == "tool_use")
print("requirements:", type(block.input["requirements"]).__name__)
print("deck_scope:", type(block.input["deck_scope"]).__name__)
result = extract._read_tool_result(response)
print(type(result.requirements).__name__, len(result.requirements))
PY
```

Expected:

```text
requirements: list
deck_scope: dict
list 1
```

`requirements: list` (not `str`) is the signal that strict generation fixed the
original failure at the source. A first-time grammar compilation may take
longer than a normal call.

Distinguish the two failure modes if this step does not print the above:

- `BadRequestError: 400 ... property 'minimum' is not supported` (or a similar
  message naming a schema keyword) means the schema left the supported strict
  subset — return to Task 2.
- `ExtractionError: ... untrusted stop_reason='max_tokens'` means the response
  was truncated, not that the schema was rejected. Raise `max_tokens` and rerun.

### Task 5: Restart and retry the failed analysis

**Files:**
- Runtime only; no source changes.

- [ ] **Step 1: Identify and stop the current local worker**

```bash
pgrep -af '[w]orker.main'
```

Resolve the exact PID, then send it `TERM`:

```bash
pkill -TERM -f '^\.venv/bin/python( -u)? -m worker\.main$'
```

Run this only after the preceding `pgrep` output confirms that every match is a
worker for this repository. Expected: the old process exits cleanly.

- [ ] **Step 2: Start the updated worker**

The worker runs in the foreground and holds the terminal, so start it in a
dedicated shell. Steps 3 and 4 need a *second* shell — do not expect to run
them after this command in the same one.

From `worker/`, in shell A:

```bash
set -a
source .env.local
set +a
.venv/bin/python -u -m worker.main
```

Expected startup log (the hostname is this machine's, so it will differ):

```text
INFO worker <hostname> polling every 2.0s
```

Leave this shell running and watch it for the extraction stage logs that Step 4
polls for.

- [ ] **Step 3: Requeue only the known failed analysis**

In shell B, from `worker/`, source the environment again so `DATABASE_URL` is
available:

```bash
set -a
source .env.local
set +a
```

Then requeue:

```bash
.venv/bin/python -c 'import os, psycopg
analysis_id = "17fc831e-c41b-4a86-b688-0089dca5b527"
conn = psycopg.connect(os.environ["DATABASE_URL"], autocommit=True)
row = conn.execute(
    """
    UPDATE analyses
    SET status = %s,
        locked_by = NULL,
        locked_at = NULL,
        stage = NULL,
        stage_detail = NULL,
        error = NULL
    WHERE id = %s AND status = %s
    RETURNING id, status
    """,
    ("queued", analysis_id, "failed"),
).fetchone()
print(row)'
```

Expected: the returned row contains the exact analysis UUID and `queued`.

- [ ] **Step 4: Monitor through extraction**

Poll only the target analysis, from shell B:

```bash
.venv/bin/python -c 'import os, psycopg
analysis_id = "17fc831e-c41b-4a86-b688-0089dca5b527"
conn = psycopg.connect(os.environ["DATABASE_URL"])
row = conn.execute(
    "SELECT status, stage, stage_detail, error FROM analyses WHERE id = %s",
    (analysis_id,),
).fetchone()
print(row)'
```

Success criteria:

- The worker claims the analysis.
- The job reaches `stage = 'extract'` without a Bedrock schema 400.
- Extraction completes without a string/list Pydantic error.
- The job advances to `stage = 'map'` or later.
- `requirements` contains rows for the target analysis.

- [ ] **Step 5: Record rollout evidence**

Capture the final status/stage, the number of persisted requirements, and the
verification commands run in the implementation handoff. If a later pipeline
stage fails for an unrelated reason, report that separately; advancing beyond
extraction is sufficient evidence for this fix.

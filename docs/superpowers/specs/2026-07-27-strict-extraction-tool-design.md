# Strict Extraction Tool Design

## Goal

Prevent requirement extraction from failing when Claude returns the
`requirements` tool-input field as a JSON-encoded string, including malformed
JSON, instead of the native array required by `EXTRACTION_TOOL`.

The observed failure is not stale code or excessive encoding. A diagnostic
retry reached `json.loads()` and failed with `Expecting ',' delimiter at line
23 column 122`, proving that the model emitted malformed JSON inside the string
field. Client-side decoding cannot safely repair arbitrary syntax errors without
risking requirement content.

## Chosen approach

Enable Bedrock strict tool use for `EXTRACTION_TOOL` by adding top-level
`"strict": True`. Strict tool use constrains generation to the supplied JSON
Schema, so `requirements` arrives as an array and `deck_scope` as an object.

This replaces probabilistic schema adherence with provider-enforced schema
conformance. A live probe against the configured Claude Sonnet 4.6 Bedrock
endpoint confirmed that strict tool use is accepted and returns an array field
as a native Python list.

## Schema changes

Strict schemas require every object property to be listed in `required`.
`weight` and `supersedes_key` are already nullable, so add both to the
requirement item's `required` list. Their semantic optionality remains:
the model must emit each property, using `null` when there is no value.

The existing `additionalProperties: False` declarations remain at the root,
requirement-item, and `deck_scope` object levels.

Strict schemas also use a restricted JSON Schema dialect, so two further
changes are needed beyond the `required` lists:

- **`minimum` must be removed.** Numeric bounds are not part of the strict
  dialect. A live probe of this schema with only the `required` change applied
  returns `400 tools.0.custom: For 'integer' type, property 'minimum' is not
  supported`, so leaving `minimum: 1` on `source_document` and `page_no` fails
  every extraction call. Both bounds move into the property descriptions and
  stay enforced by the Pydantic `Field(ge=1)` constraints.
- **Nullable types are spelled `anyOf`.** The list form
  (`{"type": ["string", "null"]}`) is accepted by the endpoint today, but it is
  outside the documented dialect and the SDK's own strict-schema transform has
  no branch for it, so `weight`, `supersedes_key`, and `factor_ref` use
  `{"anyOf": [{"type": "string"}, {"type": "null"}]}`. This change is defensive
  rather than required.

## Parsing and validation

Keep `_coerce_stringified_containers` as a backward-compatible defensive layer
for tests and any non-strict historical responses. It may decode valid
stringified containers, but it must not attempt speculative repair of malformed
JSON.

Keep Pydantic validation and `_validate_result` unchanged. Strict tool use
guarantees structural schema conformance; Pydantic and domain validation still
enforce non-blank values, deck-scope consistency, citation validity,
supersession rules, and grounding behavior.

If a stringified field is malformed despite strict mode, preserve the precise
JSON decoder error in `ExtractionError` so the failure is diagnosable.

## Failure behavior

Do not add an automatic model retry in this change. Strict generation addresses
the failure at its source, avoids duplicate model cost, and prevents a second
probabilistic response from masking the contract violation.

The first request for a new strict schema may take longer while Bedrock compiles
and caches its grammar. Subsequent requests reuse the compiled schema.

## Testing

Update `worker/tests/test_extract.py` to assert:

- `EXTRACTION_TOOL` has `strict` set to `True`.
- Every requirement-item property, including nullable `weight` and
  `supersedes_key`, appears in the item's `required` list.
- Existing native and valid stringified tool-input parser tests continue to
  pass.
- Malformed stringified JSON raises an `ExtractionError` containing the decoder
  location rather than the generic Pydantic list-type error.

Run the parser-focused tests first, then the full worker test suite with the
local test database available.

## Rollout

Restart the local worker after verification so the strict tool definition is
loaded, then requeue only failed analysis
`17fc831e-c41b-4a86-b688-0089dca5b527`. Monitor it through extraction to confirm
that requirements persist and the pipeline advances to mapping.


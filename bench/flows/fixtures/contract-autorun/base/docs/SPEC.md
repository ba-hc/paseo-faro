# contract-kit

A tiny text toolkit.

## SPEC

### slugify

`slugify(text)` in `src/slug.mjs`:

- Lower-case the text.
- Replace every run of characters that are not `a-z` or `0-9` with one `-`.
- Remove leading and trailing `-`.
- Empty or missing text becomes `""`.

### parseCsvLine

`parseCsvLine(line)` in `src/csv.mjs`:

- Split on commas into fields.
- A field may be wrapped in double quotes; commas inside stay in the field.
- Two double quotes inside a quoted field mean one literal `"`.
- No multi-line input.

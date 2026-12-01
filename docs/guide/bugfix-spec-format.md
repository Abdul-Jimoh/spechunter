# Bugfix spec format

For a violation, SpecHunter writes a Kiro bugfix spec: two files in one folder. Kiro opens it as a bugfix spec, ready
for its design and task steps.

## Where it goes

The folder is `<bugfix dir>/.kiro/specs/fix-<spec>-<criterion>-violation-<id>/`, for example
`fix-demo-shop-6-2-violation-2`. The bugfix dir is `SPECHUNTER_BUGFIX_DIR`, default `var/bugfix-specs`.

Three things write it:

- `npm run bugfix -- <id>`
- the MCP tool `write_bugfix_spec`
- the hunt server itself, for each violation as it opens, when `SPECHUNTER_BUGFIX_ON_OPEN` is `1`

An existing spec is left unchanged unless overwrite is asked for.

## `.config.kiro`

```json
{"specId": "9786b170-0a66-5390-b66c-bdbad164cfaf", "workflowType": "requirements-first", "specType": "bugfix"}
```

The `specId` is a version 5 UUID of the violation id and check id, so the same violation always gets the same id.

## `bugfix.md`

The sections follow the format of Kiro's own Bug Fix workflow, plus two added at the end:

| Section | Holds |
| --- | --- |
| Introduction | the violation, when it opened and closed, the violated criterion with its file and line, and the bug condition |
| Bug Analysis: Current Behavior | what the system did, pointing at the evidence |
| Bug Analysis: Expected Behavior | the criterion as written |
| Bug Analysis: Unchanged Behavior | the other checked criteria of the same spec, which must keep holding |
| Evidence | the threshold, the measurement, and the evidence traces and spans, as one JSON block |
| Suspected Area | files in `SPECHUNTER_REPO_DIR` that name the bound span names, or why the area is unknown |

The Evidence block is labelled as untrusted data from received spans. Every string in it passes the evidence guard
(see [Security model](/docs/security-model)). It lists at most 20 spans and says how many were left out.

## Examples

`test/fixtures/bugfix-golden/` holds one expected spec for each shape: `latency`, `error-rate` and `sequence`.
`test/fixtures/kiro-bugfix-sample/` holds a spec made with Kiro's own Bug Fix workflow, which pins the format.

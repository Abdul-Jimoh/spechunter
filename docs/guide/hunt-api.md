# Hunt API

The hunt server answers three kinds of request on its one port:

- `POST /v1/traces` goes to the OTLP receiver (see [Send traces](/docs/send-traces)).
- Paths under `/api/v1/` go to the Hunt API, which needs a token.
- Paths under `/site-api/v1/` go to the Site views, which the website reads with no token.

The site views and site pages are served only when `SPECHUNTER_SITE` is `1`. Otherwise those paths answer 404.

## Hunt API

Every request needs `Authorization: Bearer $SPECHUNTER_API_TOKEN`. Without the variable the API answers 503. A wrong
or missing token gets 401. Only `GET` is allowed.

| Route | Query parameters | Returns |
| --- | --- | --- |
| `GET /api/v1/checks` | `spec`, `criterion`, `limit` (1 to 200, default 50), `cursor` | the compiled checks with their state |
| `GET /api/v1/violations` | `status` (`open`, `closed` or `all`, default `all`), `since` (Unix ms), `spec`, `criterion`, `limit` (1 to 200, default 50), `cursor` | violations, newest first |
| `GET /api/v1/violations/<id>` | none | one violation with its evidence |
| `GET /api/v1/traces/<traceId>` | `limit` (1 to 500, default 200), `cursor` | the stored spans of one trace |

```sh
curl -H "Authorization: Bearer $SPECHUNTER_API_TOKEN" "http://127.0.0.1:4318/api/v1/violations?status=open"
```

A page is capped at 1 MiB. A page that would go over ends early, and its `cursor` continues it. An unknown query
parameter gets 400 naming the parameter.

## Site views

All site views are `GET`, need no token, and send `Cache-Control: no-store`.

| Route | Query parameters | Returns |
| --- | --- | --- |
| `GET /site-api/v1/lab` | none | the Lab snapshot: checks, their state, recent events |
| `GET /site-api/v1/requirements` | none | counts, unobservable and unbound criteria, compile errors |
| `GET /site-api/v1/violations` | `status` (`open`, `closed` or `all`), `limit` (1 to 50, default 20), `cursor` | violations with a one-line headline |
| `GET /site-api/v1/violations/<id>` | none | one violation with its evidence |
| `GET /site-api/v1/violations/<id>/traces/<traceId>` | `limit` (1 to 500, default 200), `cursor` | the spans of one evidence trace of that violation |
| `GET /site-api/v1/violations/<id>/bugfix.md` | none | the bugfix spec's `bugfix.md` as a download |
| `GET /site-api/v1/violations/<id>/bugfix.zip` | none | a zip of `bugfix.md` and `.config.kiro` under `.kiro/specs/<folder>/` |
| `GET /site-api/v1/config` | none | whether the public demo is on, and the GitHub and video links that are set |

The trace view serves only traces that are evidence of the named violation. The two bugfix downloads are rendered in
memory; nothing is written to disk.

## Fault switches

These two routes exist only when `SPECHUNTER_PUBLIC_DEMO` is `1`. Otherwise they answer 404.

| Route | Body | Returns |
| --- | --- | --- |
| `GET /site-api/v1/faults` | none | each switch's state, seconds left before it turns off, and its criterion |
| `POST /site-api/v1/faults/<name>` | exactly `{"enabled": true}` or `{"enabled": false}`, as `application/json` | the new state |

The names are `slow-db`, `payment-failure` and `skip-email`. The limits are on the
[Security model](/docs/security-model) page.

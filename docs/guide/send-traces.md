# Send traces (OTLP)

The hunt server accepts OpenTelemetry traces over OTLP/HTTP at `POST /v1/traces`. Any OpenTelemetry SDK can send to
it.

## Start the hunt server

```sh
SPECHUNTER_BINDINGS_FILE=path/to/bindings.json npm run hunt
```

It listens on `127.0.0.1:4318` by default, the standard OTLP/HTTP port. Set `SPECHUNTER_HOST` and `SPECHUNTER_PORT`
to change it.

## Point your app at it

The standard exporter variable is enough:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 npm start -w demo/shop
```

The demo shop builds its exporter with no options, so the exporter reads only the standard variables. Any Node.js app
can do the same with OpenTelemetry's zero-code setup; `demo/shop/README.md` shows the commands.

## What the receiver accepts

| Request | Accepted |
| --- | --- |
| Content type | `application/json` or `application/x-protobuf` |
| Content encoding | none, `identity` or `gzip` |
| Body size | at most 4 MiB, after decompression |

A request outside these gets 415, 413 or 400 with an OTLP status body. Spans are stored in SQLite
(`SPECHUNTER_DB_PATH`) and evaluated against the checks.

## Ingest token

Set `SPECHUNTER_INGEST_TOKEN` to require a bearer token on ingest. A request without it gets 401. Send the header
with the standard exporter variable:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=https://hunt.example \
OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer $SPECHUNTER_INGEST_TOKEN" npm start -w demo/shop
```

When the variable is unset or empty, ingest needs no token. Use that only on a trusted network.

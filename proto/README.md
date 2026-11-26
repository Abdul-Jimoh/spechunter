# Vendored protocol files

These files are copied unchanged from their upstream repositories. Do not edit them; update them by copying a newer
pinned version and changing the pins below.

## OpenTelemetry protocol (OTLP)

- Source: [open-telemetry/opentelemetry-proto](https://github.com/open-telemetry/opentelemetry-proto)
- Release tag: `v1.11.1`
- Files:
  - `opentelemetry/proto/collector/trace/v1/trace_service.proto`
  - `opentelemetry/proto/trace/v1/trace.proto`
  - `opentelemetry/proto/common/v1/common.proto`
  - `opentelemetry/proto/resource/v1/resource.proto`
  - `examples/trace.json`: the upstream OTLP/JSON trace example, used as a test fixture

## google.rpc.Status

- Source: [googleapis/googleapis](https://github.com/googleapis/googleapis)
- Commit: `25fb8ea2d4bfa8fd41e24b28029e34a4adc35db0`
- File: `google/rpc/status.proto`

It imports `google/protobuf/any.proto`, which `protobufjs` bundles, so that file is not vendored.

## Licence

All files here are licensed under the Apache License, Version 2.0, as stated in the header of each `.proto` file and
in the upstream repositories. The rest of SpecHunter is under the licence in the repository root.

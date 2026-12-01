# Conformance resource (TypeScript)

The TypeScript implementation of `../conformance-resource.yaml`, used to run `invoke/conformance/*.json`
against `@tapaworker/resource-sdk`. Its manifest is that file plus `runtime` and `dependencies.file`.

```bash
tapaworker test --project spec/conformance/resources/typescript
```

The SDK's own test suite (`packages/resource-sdk`) runs every conformance and generic fixture against it.

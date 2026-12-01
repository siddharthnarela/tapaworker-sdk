# @tapaworker/manifest

Load, parse and validate TapAworker resource manifests (`tapaworker.resource.yaml`) against the canonical spec
(`spec/manifest.schema.json`, `spec/permissions.yaml`, SPEC.md §2.8).

```ts
import { validateManifestFile, loadProject, generateDocs, formatIssue } from "@tapaworker/manifest";

const result = validateManifestFile("tapaworker.resource.yaml");          // project mode: also checks files
for (const issue of [...result.errors, ...result.warnings]) console.log(formatIssue(issue));
// tapaworker.resource.yaml:10:1  error  Unknown key "permisions"  [schema_violation]
//     hint: Did you mean "permissions"? Custom keys must start with "x-".

const project = loadProject(".");          // validation + resolved manifest (defaults applied, schemas inlined)
const markdown = generateDocs(project.resolved!);
```

- Issues carry the SPEC §2.8 `code`, a JSON-pointer `path`, `file`, `line`, `column` and a fix `hint`.
- Manifest mode (`validateManifestText`) skips file checks; project mode adds `file_not_found` and checks
  path-based schemas.
- Types for the manifest are generated from the schema (`npm run gen-types`), and the spec files are copied into
  the package at build time (`npm run sync-spec`).

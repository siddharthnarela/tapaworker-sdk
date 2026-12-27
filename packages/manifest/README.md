# TapAworker manifest

**Read and check `tapaworker.resource.yaml` files in your own programs.**

Everything built for [TapAworker](https://tapaworker.in) has a manifest: a file that says what it is, what it can do and what it may touch. This package reads that file, tells you exactly what is wrong with it, and gives you TypeScript types for it.

> Building a tool or a Worker? You don't need this package. Use the [TapAworker CLI](https://www.npmjs.com/package/@tapaworker/cli) and run `tapaworker validate`. This package is for editors, scripts and other tools that work with manifests.

```bash
npm install @tapaworker/manifest
```

## Check a manifest

```ts
import { formatIssue, validateManifestFile } from "@tapaworker/manifest";

const result = validateManifestFile("tapaworker.resource.yaml");
for (const issue of [...result.errors, ...result.warnings]) console.log(formatIssue(issue));
```

A mistake comes with its line and how to fix it:

```
tapaworker.resource.yaml:10:1  error  Unknown key "permisions"  [schema_violation]
    hint: Did you mean "permissions"? Custom keys must start with "x-".
```

Every issue has `code`, `message`, `path`, `file`, `line`, `column` and `hint`.

## Which function do I need?

| Function | Use it to |
|---|---|
| `validateManifestFile(file)` | check a manifest and the files it names, such as schemas |
| `validateManifestText(text)` | check only the text, for example while somebody types |
| `loadProject(folder)` | check a whole project and get the manifest with every default filled in, in `project.resolved` |
| `generateDocs(resolved)` | make a Markdown page of what the resource can do |
| `formatIssue(issue)` | print an issue as shown above |

```ts
import { generateDocs, loadProject } from "@tapaworker/manifest";

const project = loadProject(".");
if (project.resolved) console.log(generateDocs(project.resolved));
```

## Types

```ts
import type { ResourceManifest } from "@tapaworker/manifest";
```

The types are made from the same JSON Schema that the platform uses, so they match what TapAworker accepts.

## More

[What goes into a manifest](https://forge.tapaworker.in/docs/concepts) · [Skills, rules, roles and Workers](https://forge.tapaworker.in/docs/content) · [Full specification](https://github.com/siddharthnarela/tapaworker-sdk/blob/main/spec/SPEC.md) · [Issues](https://github.com/siddharthnarela/tapaworker-sdk/issues) · License: Apache-2.0

# Changesets

Every pull request that changes a published npm package adds a changeset:

```bash
npx changeset          # pick the packages, the bump (patch/minor/major) and write a one-line summary
```

That writes a Markdown file into this folder; commit it with your change. Releases are cut by a maintainer, see
[CONTRIBUTING.md](../CONTRIBUTING.md#releasing). All `@tapaworker/*` packages are versioned together (the `fixed` group
in `config.json`), and the Python packages follow the same version, so one tag `vX.Y.Z` releases everything.

# Public API compatibility

Run `npm run test:compat` after `npm ci`. The check builds the package and compares
the package root with the checked-in 0.2 reference. It runs offline and is
part of `npm run release:check`. A separate check against the original 0.1
reference permits exactly four widened outputs. See the [migration guide](../../docs/migration-0.2.md).

Run `npm run test:api` at the repository root for strict TypeScript and ESM
checks on isolated installations of each package and its dependencies.
Run `npm run test:kit:live` for cross-package examples and JSON Schema
checks against Docker databases using an installation of all four tarballs.

## What can fail

- The TypeScript compiler resolves the package root under NodeNext and
  checks the old declarations and current declarations in the same program.
  Current functions must be assignable to the old signatures. For example,
  `parse` must still accept both dialects. Public named types must remain
  assignable in both directions so consumers can construct and read their
  values. The check also catches deletion of an optional top-level field.
- The runtime check imports the package through its ESM export map. Every
  baseline export must retain its JavaScript kind. MySQL and PostgreSQL
  examples exercise JSON paths, generated columns, indexes, SQL regeneration,
  validation, dependency traversal and syntax error positions.
- Negative controls run on every check. They simulate a lost type export,
  narrower parser inputs, a missing option, an optional result field, a
  missing runtime export and a changed validation result. A new optional
  option is expected to pass.

The compatibility gate permits additional root exports. Update the exact
export inventory in `test/api.test.js` when intentionally extending the API.
TypeScript structural assignability has limits, including readonly changes,
method variance and some nested optional fields. A wider union may trigger
review even when an individual caller can safely accept it. The runtime
examples sample behavior. Keep the consumer, package and database tests
in the release process.

## Updating the reference

1. Check the candidate against the existing baseline. Review any incompatibility
   and document changes consumers need to make.
2. When the release becomes the new reference, run `npm run compat:snapshot`
   on its source tree. This replaces `test/api-compat-v0.2/` with the
   declarations reachable from the package root and a versioned runtime fixture.
3. Review the generated diff and rerun `npm run release:check`. Keep the
   baseline in version control. CI only reads it.

The comparison uses the public exports in the declaration graph. Internal
modules can move without forcing a baseline update. The generated fixtures
remain outside the npm tarball.

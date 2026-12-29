# Upgrading to SQL DDL Kit 1.0

The four packages share a schema model. Upgrade the packages you use together so the
parser and plugins resolve the same model. Node.js 22 or newer and ES modules are
required for the JavaScript packages. Types is declarations-only.

## Install the packages you use

For an application using both plugins and importing the shared types directly, run
these commands in the application directory.

```sh
npm install sql-ddl-kit@1 sql-ddl-kit-diff@1 sql-ddl-kit-json-schema@1
npm install --save-dev sql-ddl-kit-types@1
npm ls sql-ddl-kit sql-ddl-kit-types
```

For a parser-only application, install just `sql-ddl-kit@1`. Core brings in the
shared declarations. Import symbols from `sql-ddl-kit-types` using `import type`.
If npm lists both 0.x and 1.x copies of core, use `npm explain sql-ddl-kit` to
find the older dependency. Upgrade that dependency before passing models between
packages. Commit the updated lockfile.

## Review behavior before deploying

- **Parser.** The latest 0.x APIs carry forward. If upgrading from earlier releases,
  review [the 0.3 migration notes](migration-0.3.md). SQL defaults to 16,777,216
  UTF-16 code units and 1,000,000 tokens. Standalone JSON paths default to
  1,048,576 code units and 524,288 tokens. Set `maxInputLength` and `maxTokens`
  explicitly for larger trusted inputs. See [security guidance](../SECURITY.md).
- **Schema diff.** Pin your dialect and server version. Compare an existing
  schema with itself, then test a known change. Review generated statements and
  risk flags before applying them. Test against a disposable server and compare
  the resulting schema again. See [migration review](schema-diff.md).
- **JSON Schema.** Regenerate contracts and compare outputs with your existing
  fixtures, including nullability and exact numbers. Check [row conversion](row-schemas.md).
- **Types.** Compile your application and run plugin tests. Check exhaustive switches
  when adopting new syntax.

## Compatibility and support

Within 1.x, compatible releases preserve documented package entry points,
existing call signatures and documented options. Breaking API changes require a
new major version and migration notes. Minor releases may add syntax, diagnostics
and result variants. Correctness and security fixes can change what SQL is
accepted, migration plans, formatting and validation results. Compare structured
results instead of matching diagnostic prose. Internal file paths are outside
the public API.

Security fixes target the latest 1.x versions. Upgrade from 0.x to receive fixes.
The tested server targets for 1.0 are MySQL 8.4, 9.7, 26.7 and 26.10, and
PostgreSQL 18 and 19. See [supported features](README.md) for dialect-specific limits.

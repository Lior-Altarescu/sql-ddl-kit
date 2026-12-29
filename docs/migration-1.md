# Install SQL DDL Kit packages

Choose Core to parse and inspect SQL. Add Diff for migration previews or JSON Schema to describe rows. The JavaScript packages require Node.js 22 or newer and ES modules. Types contains declarations only.

## Install the packages you use

For an application using both plugins and importing the shared types directly, run
these commands in the application directory.

```sh
npm install sql-ddl-kit sql-ddl-kit-diff sql-ddl-kit-json-schema
npm install --save-dev sql-ddl-kit-types
npm ls sql-ddl-kit sql-ddl-kit-types
```

For a parser-only application, install just `sql-ddl-kit`. Core brings in the
shared declarations. Import symbols from `sql-ddl-kit-types` using `import type`.
If npm lists multiple copies of Core, run `npm explain sql-ddl-kit` to see which dependencies use them. Build and consume each model with the same DDLKit instance.

## Review behavior before deploying

- **Parser.** SQL defaults to 16,777,216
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

Within a major version, compatible releases preserve documented package entry points,
existing call signatures and documented options. Breaking API changes require a
new major version and migration notes. Minor releases may add syntax, diagnostics
and result variants. Correctness and security fixes can change what SQL is
accepted, migration plans, formatting and validation results. Compare structured
results instead of matching diagnostic prose. Internal file paths are outside
the public API.

Use the latest release of each package for security fixes. See [supported targets](compatibility.md) for database versions and dialect-specific limits.

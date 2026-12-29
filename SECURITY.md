# Security policy

Security fixes target the latest 1.x release of each package and the current main branch. Applications on 0.x should [upgrade to 1.x](docs/migration-1.md).

Use [GitHub private vulnerability reporting](https://github.com/Lior-Altarescu/sql-ddl-kit/security/advisories/new) to report a suspected vulnerability. Keep exploit details out of public issues and pull requests.

Include the affected commit, Node version, dialect and target version. Provide the smallest synthetic input that reproduces the issue, the observed impact and any resource limits in effect. Remove credentials, private schema names and real data.

## Handling untrusted SQL

- Set `maxInputLength` and `maxTokens` on SQL targets. SQL defaults to 16,777,216 UTF-16 code units and 1,000,000 tokens. Standalone JSON paths default to 1,048,576 code units and 524,288 tokens. Raise the limits explicitly for larger trusted inputs.
- Use process isolation and enforce resource budgets when handling hostile input. Parsing and static analysis cannot establish that SQL is safe to execute.
- Treat generated SQL and catalog manifests as sensitive. A manifest can expose object names and literals. Use a least-privileged connection for discovery.
- For runtime JSON key arrays, the length budget counts the combined key text and the token budget counts keys. For PostgreSQL array literals, the length budget includes the delimiters. Apply a request size limit before deserialization.

## Release history

The repository was reimported with revised examples. The npm attestations for
`sql-ddl-kit@0.3.3`, `sql-ddl-kit-types@0.2.3`, `sql-ddl-kit-diff@0.3.2`
and `sql-ddl-kit-json-schema@0.4.3` identify the original commit
`ecca8e024d0320381023786142df6ce16cd0741d`. Its imported counterpart is
[6ee8c1f](https://github.com/Lior-Altarescu/sql-ddl-kit/commit/6ee8c1f753eefa6d1108212da9f068b90398a566).
The core, diff and JSON Schema source directories and the types declarations
match. Documentation and examples differ. Use the original attestations to
verify those releases. The imported commit has a distinct Git identity.

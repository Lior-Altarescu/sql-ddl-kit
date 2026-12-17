# Security policy

During preview, security fixes target the current main branch. No npm release is supported yet.

Use [GitHub private vulnerability reporting](https://github.com/Lior-Altarescu/ddlkit/security/advisories/new) to report a suspected vulnerability. Keep exploit details out of public issues and pull requests.

Include the affected commit, Node version, dialect and target version. Provide the smallest synthetic input that reproduces the issue, the observed impact and any resource limits in effect. Remove credentials, private schema names and real data.

## Handling untrusted SQL

- Set `maxInputLength` and `maxTokens` on SQL targets. Both default to unlimited. Limit standalone JSON paths independently.
- Use process isolation and enforce resource budgets when handling hostile input. Parsing and static analysis cannot establish that SQL is safe to execute.
- Treat generated SQL and catalog manifests as sensitive. A manifest can expose object names and literals. Use a least-privileged connection for discovery.

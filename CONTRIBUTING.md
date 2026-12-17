# Contributing to SQL DDL Kit

Start with a minimal SQL example and the target database version. For a behavior change, describe the result a developer would see through a public API. For security issues, use [private reporting](SECURITY.md).

## Local setup

Use Node 26 and npm from the repository root. The runtime package supports Node 22 and later.

```sh
npm ci
npm test
npm run release:check
```

The last command checks library coverage, public API compatibility and an offline installation of the packed module. Run tasks sequentially because packing rebuilds the shared output directory.

## Adding dialect behavior

1. Put a regression test in `packages/core/test`. Prefer a public call such as `parse`, `buildSchema` or `validateSchema`. Include a counterexample from the other dialect or version when behavior differs.
2. For syntax changes, test both the AST and regenerated SQL. For migration changes, compare the final schema after replay. For uncertain semantic outcomes, check the diagnostic code and the three possible values of `valid`.
3. Compare the behavior with a disposable server. List suites with `bash packages/core/test/matrix.sh --list`. For JSON expressions, run `npm run test:matrix -- paths`. The [verification report](packages/core/VERIFICATION.md) maps suites to features.
4. Document any public behavior change in the [API](packages/core/API.md) and [changelog](CHANGELOG.md). Explain any compatibility impact. Only refresh compatibility fixtures when intentionally establishing a new release baseline.

The database matrix uses Docker and Bash. Downloaded fixtures require curl and some require dpkg-deb. Use synthetic examples without customer data, credentials or production catalog exports. Include source and checksum information for new external fixtures.

Keep the core free of runtime dependencies. Use the existing formatting style and include test commands and results in the pull request. For performance changes, record the Node version, workload size and before/after results from the same machine.

## Local secret protection

Review `.githooks/pre-commit` before enabling it. The hook requires Bash and
Gitleaks. On Linux x64 or WSL, the following installs a checksum-verified
Gitleaks binary under `~/.local/bin`. On other platforms install Gitleaks v8
on your PATH and skip the first line.

```sh
bash scripts/install-gitleaks.sh
git config --local core.hooksPath .githooks
bash scripts/test-hook.sh
```

If you already use custom hooks, integrate the scanner into your existing
pre-commit hook instead of replacing your hooks path. Git does not install
hooks automatically on clone. The hook rejects ignored files in the index
and scans staged changes with redaction. Review staged changes with
`git diff --cached`. If a real credential was exposed, revoke it immediately.

Run `npm run security:check` for the dependency audit, isolated hook tests and
a scan of the built npm tarball. Both this check and `npm run pack:core`
need Gitleaks and Bash. The hook test also uses OpenSSL to create fake data.

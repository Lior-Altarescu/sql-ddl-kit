# Contributing to SQL DDL Kit

Start with a minimal SQL example and the target database version. For a behavior change, describe the result a developer would see through a public API. For security issues, use [private reporting](SECURITY.md).

## First contribution

Use Node 26 from the repository root. Try a small migration review before running the full suite.

```sh
npm ci --ignore-scripts
npm run build:kit
node --test examples/stock-review.test.mjs
```

Both tests should pass. The second prints a critical warning for dropping `books.stock`. Try adding a case that keeps `stock` and introduces a nullable `reserved` column. Check that the proposed SQL adds the new column and leaves the old one intact. Include both definitions and the test output in your PR.

## Automatic checks

On public repositories, pushes to feature branches run [branch checks](.github/workflows/branch-checks.yml) for package integration, public types, JSON Schema coverage, README examples, dependency auditing and Docker tests. Pull requests and pushes to main run the broader [production matrix](.github/workflows/ci.yml). Successful main pushes release affected packages automatically. See the [release policy](RELEASING.md) for versioning and recovery.

## Local setup

Use Node 26 and npm from the repository root. The runtime package supports Node 22 and later.

```sh
npm ci --ignore-scripts
npm test
npm run release:check
```

The last command checks library coverage, public API compatibility and an offline installation of the packed module. Run tasks sequentially because packing rebuilds the shared output directory.

## Schema playground

After installing dependencies, build the static site and serve it over HTTP. Open `localhost:8080` in a browser.

```sh
npm run build:kit
node scripts/build-pages.mjs
node scripts/test-pages.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist/pages
```

The [Pages workflow](.github/workflows/pages.yml) builds and tests the site on pushes to main. Select GitHub Actions as the Pages source in repository settings, then run **Schema playground** on main for the first deployment. Subsequent main pushes deploy automatically. The site uses the locally built packages. Local builds label versions as local. Run `node scripts/build-pages.mjs --published` to check npm latest and provenance metadata against stable GitHub releases. Pages refreshes after verified releases. Guide search is built from Markdown by `node scripts/pages-guides.mjs`. After Jekyll renders the guides, run that script with `finish` and then `verify` to add metadata and check links. No database or credentials are required.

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

## Documentation checks

Run `npm run test:docs` with Node 26 from the workspace root. The check runs
each `js` or `javascript` fence in a separate ESM process from that directory.
Use self-contained snippets and import `sql-ddl-kit` by name. For a one-line
result, end the example with a comment like `// => RESERVED_SYSTEM_COLUMN`.
Put multi-line output in a separate `json`, `text` or `sql` fence immediately
after the example. Print JSON with
`console.log(JSON.stringify(value))`. Comparisons ignore JSON formatting and
object key order. Use `text` for non-executable fragments.

The check compares the API reference with runtime exports and validates
local paths, Markdown section links, image descriptions and code fences.
The npm README needs absolute HTTPS links for other pages and images in
place of Mermaid diagrams. Links to this project's GitHub `main` files
resolve against the checkout. Both READMEs need a verified output example.

CI runs offline checks. To also request external links in a trusted checkout,
run `npm run test:docs -- --external`. Rate limits and private resources may
need manual verification. Preview both READMEs before release because markup
checks cannot guarantee identical rendering.

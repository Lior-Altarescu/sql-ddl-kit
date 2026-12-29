# Automatic minor releases

Each push to main starts production CI and a FIFO queue per public package. The four existing publisher filenames remain the npm OIDC identities. No token, version commit or deployment approval is needed. Only standard GitHub-hosted Linux runners are used. Keep the repository public, caches within the included allowance and artifacts short-lived.

## What ships

Run `node scripts/release-plan.mjs` in a full checkout with tags to preview the committed tree. Every package tracks its last verified release tag (or the initial manually versioned commit). Changes to src, bin, top-level declarations, tsconfig or package.json trigger a minor bump with patch zero. Docs, examples, tests, CI, workspace tooling and root dev-only changes do not trigger publication. A change to shared types also affects core and both plugins. A core change affects both plugins. Each plugin can ship independently.

The coordinated 1.0 release moves each 0.x package to 1.0.0 when its committed manifest first declares 1.0.0. After that, a verified 1.x tag determines the next minor version, even if another package is still finishing its first release. Source manifests retain the 1.0.0 baseline. Do not bump them for routine releases. Review [compatibility](docs/migration-1.md) before merging. Breaking changes need a separate major release plan. The build updates manifests, internal caret ranges and package-lock.json together in a disposable checkout. Use npm and package-specific GitHub Releases for current versions and the generated changelog. A release tag identifies the source revision. Protect these tags from deletion and rewriting.

## Gates and recovery

1. Recheck the exact main push CI result and wait for the upstream workflow at the same SHA. Fetch tags again after dependencies complete.
2. Install with lifecycle hooks disabled, audit, build, pack, scan the actual archive and validate identity and dependency availability. Require the previous npm latest to match the release cursor.
3. Only the isolated npm-production job can obtain the npm OIDC credential. It verifies SHA-512 and manifest identity and publishes the downloaded archive with provenance. Configure each npm publisher for this repository, its exact publish workflow, npm-production and direct publishing. Disable publishing tokens and keep account 2FA enabled.
4. Install the exact public version in a fresh consumer, compare integrity, verify signatures and provenance against the exact commit, record a consumer SBOM and load the package. A separate job creates the release and tag. The GitHub token needs contents write only for recording releases.
5. On failure, inspect the failed job. Rerun failed CI first, then rerun the original publisher workflows in dependency order. A matching published archive skips publication and resumes verification. An integrity or version conflict stops the run. Investigate before any retry. Never move an existing release tag. Unreleased source changes remain in the next diff.

GitHub queues up to 100 pending runs per package. Failed or canceled pushes do not have guaranteed individual releases. Subsequent successful pushes include outstanding changes. A locked or renamed workspace fails closed.

## Local checks

Use Node 26 and Linux or WSL. See [scanner setup](CONTRIBUTING.md#local-secret-protection).

```sh
npm ci --ignore-scripts
npm run test:release-gates
npm run test:kit
npm run test:api
npm run test:docs
npm run release:check
npm run security:check
npm run pack:types
npm run pack:json-schema
npm run pack:diff
```

Run Docker integration checks using [CONTRIBUTING.md](CONTRIBUTING.md).

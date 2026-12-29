# Release checklist

SQL DDL Kit is a 0.x preview. Keep the workspace root private. Each package has its own trusted publisher and deployment workflow. Successful push CI on `main` starts automatic release selection. Manual dispatch remains available for recovery.

## Trigger a release

Bump the intended package to a new stable `major.minor.patch` version. Update dependent workspace ranges and the lockfile together. Merge the reviewed changes to `main`. The workflows check shared types first, then core, then both plugins in parallel. Each stage runs its registry check even if the previous package was already published. A failed stage blocks its dependents.

GitHub skips locked packages and versions already present on npm. The automatic path refuses unpublished downgrades, prereleases, missing packages and unverified registry responses. It reconsiders pending versions after subsequent successful pushes, including documentation changes. The `npm-production` environment accepts only the `main` branch. No additional deployment approval is required. No version is generated automatically.

When npm returns HTTP 404 for a newly published dependency, the release job waits 30 seconds between checks for up to 12 retries. It still requires the exact version before publishing. Other HTTP errors stop the job immediately.

For recovery, use GitHub Actions to dispatch the affected package workflow on `main` with the exact manifest version. A manual run releases only that package. Retry any remaining packages in dependency order.

## Review locally

Follow the [scanner setup](CONTRIBUTING.md#local-secret-protection). Run these commands from a clean checkout. They create local archives and disposable Docker containers. The live generator tests download checksum-pinned fixtures on a cache miss.

```sh
npm ci --ignore-scripts
npm run test:kit
npm run test:api
npm run test:compat
npm run test:release-gates
npm run test:docs
npm run stress:kit
npm run bench:kit
npm run test:kit:live
npm run release:check
npm run security:check
npm run pack:types
npm run pack:json-schema
npm run pack:diff
```

Inspect every archive, license, dependency range and README. Check the [migration guide](docs/migration-0.2.md) and changelog. The isolated consumer tests install the four tarballs offline. A successful local install does not establish that the dependencies are available on npm.

## Release in dependency order

| Order | Package | Workflow | Prerequisite |
| --- | --- | --- | --- |
| 1 | sql-ddl-kit-types | [publish-types.yml](.github/workflows/publish-types.yml) | Confirm package ownership |
| 2 | sql-ddl-kit | [publish.yml](.github/workflows/publish.yml) | Published types |
| 3 | sql-ddl-kit-json-schema | [publish-json-schema.yml](.github/workflows/publish-json-schema.yml) | Published core and types |
| 3 | sql-ddl-kit-diff | [publish-diff.yml](.github/workflows/publish-diff.yml) | Published core and types |

1. Obtain approval for each version. Check that the approved package has `private: false` and that the root remains private. Repeat local checks against the exact archive. Review any changed checksums.
2. Verify registry ownership, publisher permissions and two-factor authentication. A missing registry entry reserves no rights to a name. For a first publication, if publisher registration is unavailable, obtain explicit owner approval for an authenticated bootstrap using the reviewed public tarball. Configure trusted publishing for subsequent releases.
3. Confirm [push CI](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml) passed on the intended main commit. Verify the protected `npm-production` environment permits only main, has no required reviewers and disables administrator bypass. Keep it free of secrets.
4. Verify each npm trusted publisher matches the repository `Lior-Altarescu/sql-ddl-kit`, its exact workflow filename and the environment. The workflows use GitHub OIDC. Never commit an npm token.
5. Monitor the automatic deployment. Review the version changes before merging to main. The gates check package identity, version, publication flag, push CI and current main. They also check each declared dependency against the workspace version and npm registry before publication.
6. Verify the published integrity, available provenance and installation in a clean consumer before proceeding to dependents. Tagging and creating GitHub releases require separate approval.

## Cost controls

Use public npm packages and standard GitHub-hosted Linux runners on the public repository. The workflows skip private repositories. Keep paid runners and add-ons disabled.

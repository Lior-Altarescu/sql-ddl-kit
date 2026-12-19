# Release checklist

SQL DDL Kit is a 0.x preview. Keep the workspace root private. Each package has a manual workflow, version approval and independent npm publisher configuration.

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

| Order | Candidate | Workflow | Prerequisite |
| --- | --- | --- | --- |
| 1 | sql-ddl-kit-types 0.1.0 | [publish-types.yml](.github/workflows/publish-types.yml) | Confirm new package ownership |
| 2 | sql-ddl-kit 0.2.0 | [publish.yml](.github/workflows/publish.yml) | Published types 0.1.0 |
| 3 | sql-ddl-kit-json-schema 0.2.0 | [publish-json-schema.yml](.github/workflows/publish-json-schema.yml) | Published core 0.2.0 and types |
| 3 | sql-ddl-kit-diff 0.1.0 | [publish-diff.yml](.github/workflows/publish-diff.yml) | Published core and types, new package ownership |

1. Obtain approval for each version. Check that the approved package has `private: false` and that the root remains private. Repeat local checks against the exact archive. Review any changed checksums.
2. Verify registry ownership, publisher permissions and two-factor authentication. A missing registry entry reserves no rights to a name. For a first publication, if publisher registration is unavailable, obtain explicit owner approval for an authenticated bootstrap using the reviewed public tarball. Configure trusted publishing for subsequent releases.
3. Confirm [push CI](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml) passed on the intended main commit. Verify the protected `npm-production` environment permits only main, requires owner review and disables bypass. Keep it free of secrets.
4. Verify each npm trusted publisher matches the repository `Lior-Altarescu/sql-ddl-kit`, its exact workflow filename and the environment. The workflows use GitHub OIDC. Never commit an npm token.
5. Dispatch the approved workflow on main and review the deployment before approval. The gates check package identity, version, publication flag, push CI and current main. They also check each declared dependency against the workspace version and npm registry before publication.
6. Verify the published integrity, available provenance and installation in a clean consumer before proceeding to dependents. Tagging and creating GitHub releases require separate approval.

## Cost controls

Use public npm packages and standard GitHub-hosted Linux runners on the public repository. The workflows skip private repositories. Keep paid runners and add-ons disabled.

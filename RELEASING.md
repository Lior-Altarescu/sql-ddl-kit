# Release checklist

SQL DDL Kit is a 0.x preview. Repository visibility and npm publication are independent. The root workspace always stays private.

## Before approving a release

1. Verify the package name and registry ownership. A registry 404 does not reserve a name. Use a free npm account with two-factor authentication for public packages.
2. Confirm [production checks](https://github.com/Lior-Altarescu/sql-ddl-kit/actions/workflows/ci.yml) passed on the intended commit. Review the changelog, compatibility impact and license.
3. Follow the [scanner setup](CONTRIBUTING.md#local-secret-protection). Run `npm ci`, `npm run release:check` and `npm run security:check`. Inspect the tarball contents, packaged metadata and license. Confirm no private manifests or development files are included.
4. Obtain explicit approval for each version. Confirm only the core package is publishable, align the version and lockfile, and repeat the checks.

## npm account setup

The [trusted publisher workflow](.github/workflows/publish.yml) uses GitHub OIDC. It is manual, limited to public main on the canonical repository, and refuses to publish a private package or mismatched version. No publishing token is stored.

The GitHub environment `npm-production` permits only the `main` branch, requires owner review and disables administrator bypass. The sole maintainer may approve their own dispatch. Keep this environment free of secrets.

Register the publisher from a signed-in maintainer account if it is missing. Use the exact environment and filename below.

```sh
npm trust github sql-ddl-kit --repo=Lior-Altarescu/sql-ddl-kit --file=publish.yml --env=npm-production --allow-publish
```

[The first successful trusted publish must occur within two days](https://docs.npmjs.com/trusted-publishers/). If the configuration expires, remove only that expired entry and register it again before the next approved release.

After push CI succeeds, manually dispatch `publish.yml` on main with the approved version. Review the commit and workflow before approving the environment deployment. The workflow verifies the version, branch head and push CI result before rebuilding and scanning. Verify registry integrity and provenance before tagging the release. Tags and GitHub releases are separate manual steps.

## Cost controls

Use public repositories, standard GitHub-hosted Linux runners, no uploaded build artifacts or Actions caches, and public npm packages. The workflows skip private repositories. Do not enable paid runners or paid add-ons for these checks.

## JSON Schema package

The generator depends on a published compatible core version. Run `npm run pack:json-schema` and `npm run test:json-schema:live` before authorizing a release. Dispatch only a specifically approved version. Keep the root private.

Use the separate [JSON Schema workflow](.github/workflows/publish-json-schema.yml) with the same protected environment. Its npm trust configuration is independent of the core package. After confirming ownership and publisher registration are available, run `npm trust github sql-ddl-kit-json-schema --repo=Lior-Altarescu/sql-ddl-kit --file=publish-json-schema.yml --env=npm-production --allow-publish`. If registration requires a published package, bootstrap the approved scanned tarball using owner authentication. Confirm a green main run and verify the registry signature, provenance where available and installed examples before tagging.

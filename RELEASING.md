# Release checklist

DDLKit is an unpublished preview. Repository visibility and npm publication are independent. The root workspace always stays private.

## Before approving a release

1. Verify the package name and registry ownership. A registry 404 does not reserve a name. Use a free npm account with two-factor authentication for public packages.
2. Confirm [production checks](https://github.com/Lior-Altarescu/ddlkit/actions/workflows/ci.yml) passed on the intended commit. Review the changelog, compatibility impact and license.
3. Follow the [scanner setup](CONTRIBUTING.md#local-secret-protection). Run `npm ci`, `npm run release:check` and `npm run security:check`. Inspect the tarball contents, packaged metadata and license. Confirm no private manifests or development files are included.
4. Keep `packages/core/package.json` private until explicit release approval. Only then set the core private flag to false in a reviewed change, align the version and lockfile, and repeat the checks.

## npm account setup

The [trusted publisher workflow](.github/workflows/publish.yml) uses GitHub OIDC. It is manual, limited to public main on the canonical repository, and refuses to publish a private package or mismatched version. No publishing token is stored.

In npm package settings, select GitHub Actions and authorize owner `Lior-Altarescu`, repository `ddlkit`, workflow `publish.yml`, with no environment. Follow the [npm instructions](https://docs.npmjs.com/trusted-publishers/) for the current activation window. If package settings are unavailable before the first release, the initial approved public publication must be bootstrapped by the account owner. Never publish a placeholder to reserve the name.

After authorization, a maintainer can dispatch the workflow with the approved version. Verify the registry integrity and provenance before tagging the release. Tags and GitHub releases are separate manual steps.

## Cost controls

Use public repositories, standard GitHub-hosted Linux runners, no uploaded build artifacts or Actions caches, and public npm packages. The workflows skip private repositories. Do not enable paid runners or paid add-ons for these checks.

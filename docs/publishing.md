# Publishing

The extension is on the Visual Studio Marketplace as `valystrum.valystrum`. It will be published to Open VSX too, once an owner has made the namespace and its token (below); until that listing exists, no README or listing text names it. Nothing publishes by itself. `.github/workflows/publish.yml` builds, tests and packages on a tag, and stops there until an owner has set up the accounts below. Each registry has its own job: the Marketplace job runs only when the repository variable `PUBLISH_ENABLED` is `true`, the Open VSX job only when `OPEN_VSX_ENABLED` is `true` as well, and each waits for a reviewer to approve its environment.

## What the workflow does on a tag `vX.Y.Z`

1. Checks that the tag names the version in `package.json`.
2. Checks the locked dependencies for known weaknesses (`npm audit --audit-level=high`), then runs the type check, lint, unit tests and the extension host tests.
3. Packages `dist-vsix/valystrum.vsix`. An odd minor version (0.1.x, 0.3.x) is packaged and published as a **pre-release**; an even minor (0.2.x) as a release. A pre-release channel therefore needs no second branch.
4. If `PUBLISH_ENABLED` is `true`: waits for approval of the `marketplace` environment, then publishes to the Visual Studio Marketplace with a short-lived Microsoft Entra ID token (`vsce publish --azure-credential`, signed in by `azure/login` with OpenID Connect). No Marketplace token is stored anywhere.
5. If `OPEN_VSX_ENABLED` is `true` as well: waits for approval of the `open-vsx` environment, then publishes the same package to Open VSX with `ovsx`, a locked dev dependency, and the token `OVSX_PAT`, which only that approved job can read.

A job that holds a publishing credential installs only the locked packages, with install scripts switched off (`npm ci --ignore-scripts`).

All actions are pinned by commit SHA.

## What an owner sets up first

1. A Visual Studio Marketplace publisher (the `publisher` field in `package.json`, `valystrum`).
2. A Microsoft Entra ID application with a federated credential for this repository's `marketplace` environment, made a member of the publisher. Set the repository variables `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`.
3. An Open VSX namespace and an access token, stored as the secret `OVSX_PAT` of the `open-vsx` environment.
4. The two environments, each with a required reviewer.
5. The repository variable `PUBLISH_ENABLED` set to `true` for the Marketplace, and `OPEN_VSX_ENABLED` set to `true` once the Open VSX namespace and token exist.

## Before the first tag

- Change the version and `CHANGELOG.md` together. Versions follow SemVer.
- A 128 by 128 PNG icon is needed for the Marketplace listing (`icon` in `package.json`); the activity bar uses `media/valystrum.svg`.
- Tell the platform's help articles that the extension is on the Marketplace. After the first Open VSX release, add Open VSX to the README's install line and to the help articles.

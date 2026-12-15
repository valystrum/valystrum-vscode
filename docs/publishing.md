# Publishing

The extension is on the Visual Studio Marketplace as `valystrum.valystrum`. It will be published to Open VSX too, once an owner has made the namespace and its token (below); until that listing exists, no README or listing text names it. Nothing publishes by itself. `.github/workflows/publish.yml` builds, tests and packages on a tag, attaches both packages to a draft GitHub release, and stops there until an owner has set up the accounts below. Each registry has its own job: the Marketplace job runs only when the repository variable `PUBLISH_ENABLED` is `true`, the Open VSX job only when `OPEN_VSX_ENABLED` is `true` as well, and each waits for a reviewer to approve its environment.

## Two packages

From 0.1.2 a release is two extensions, built from this repository and released together under one version:

| Package | Extension id | Folder | Manifest | Kind |
|---|---|---|---|---|
| `dist-vsix/valystrum-sign-in.vsix` | `valystrum.valystrum-sign-in` (Valystrum Sign-in) | `sign-in/` | `sign-in/package.json`, `sign-in/.vscodeignore` | `ui`: always on the person's own machine |
| `dist-vsix/valystrum.vsix` | `valystrum.valystrum` (Valystrum) | the repository root | `package.json`, `.vscodeignore` | `workspace` |

- Both are under the Marketplace publisher `valystrum` and the Open VSX namespace `valystrum`; the sign-in part needs no publisher of its own.
- `package.json` names the sign-in part in `extensionDependencies`, so one install of `valystrum.valystrum` installs both, each on its side of a remote window. It is a dependency, not an `extensionPack`: the main extension cannot work without it, and a person cannot leave it out by accident.
- Both carry the same version, publisher, licence, repository and `engines.vscode`; `test/unit/manifest.test.ts` holds that, and `scripts/release-info.ts` refuses a tag when `sign-in/package.json` has another version. Change both versions together.
- `npm run package` (`scripts/package.mjs`) builds both bundles, copies `LICENSE` and `media/icon.png` into `sign-in/` (they are not committed there), and runs `vsce package --no-dependencies` in each folder. The sign-in package holds `package.json`, `dist/extension.js`, `media/icon.png`, `README.md` and `LICENSE`, and nothing else.

## What the workflow does on a tag `vX.Y.Z`

1. Checks that the tag names the version in `package.json`, and that `sign-in/package.json` has the same version.
2. Installs the locked dependencies with their install scripts switched off (`npm ci --ignore-scripts`; the build needs none), checks them for known weaknesses (`npm audit --audit-level=high`), then runs the type check, lint, unit tests and the extension host tests (both parts loaded).
3. Packages both, lists what each holds, and keeps both as the run's artifact `valystrum-vsix`. An odd minor version (0.1.x, 0.3.x) is packaged and published as a **pre-release**; an even minor (0.2.x) as a release. A pre-release channel therefore needs no second branch.
4. Attaches both packages to a **draft** GitHub release for the tag (job `github-release`, the only job with `contents: write`). An owner reads the draft and publishes it by hand. Run again, it replaces the two files while the release is still a draft; once it is published, the job fails and replaces nothing, so the files people downloaded never change under a version.
5. If `PUBLISH_ENABLED` is `true`: waits for approval of the `marketplace` environment, then publishes to the Visual Studio Marketplace with a short-lived Microsoft Entra ID token (`vsce publish --azure-credential`, signed in by `azure/login` with OpenID Connect): **the sign-in part first, then the main extension**, so the main one never reaches the Marketplace before the part it depends on. No Marketplace token is stored anywhere.
6. If `OPEN_VSX_ENABLED` is `true` as well: waits for approval of the `open-vsx` environment, then publishes both packages to Open VSX in the same order with `ovsx`, a locked dev dependency, and the token `OVSX_PAT`, which only that approved job can read.

Both publish steps pass `--skip-duplicate`: a version already in the registry is skipped, so a run that stopped between the two packages can be run again. A job that holds a publishing credential installs only the locked packages, with install scripts switched off (`npm ci --ignore-scripts`).

All actions are pinned by commit SHA.

## What an owner sets up first

1. A Visual Studio Marketplace publisher (the `publisher` field in both manifests, `valystrum`). The first publish of `valystrum-sign-in` creates its listing under that publisher; nothing else is needed for it.
2. A Microsoft Entra ID application with a federated credential for this repository's `marketplace` environment, made a member of the publisher. Set the repository variables `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`.
3. An Open VSX namespace `valystrum` and an access token, stored as the secret `OVSX_PAT` of the `open-vsx` environment.
4. The two environments, each with a required reviewer.
5. The repository variable `PUBLISH_ENABLED` set to `true` for the Marketplace, and `OPEN_VSX_ENABLED` set to `true` once the Open VSX namespace and token exist.

## Publishing by hand

When the workflow cannot be used, publish the packages of the tag's run (or of `npm run package` on the tagged commit), in this order:

```
npx vsce publish --packagePath dist-vsix/valystrum-sign-in.vsix --azure-credential --skip-duplicate [--pre-release]
npx vsce publish --packagePath dist-vsix/valystrum.vsix --azure-credential --skip-duplicate [--pre-release]
npx --no-install ovsx publish dist-vsix/valystrum-sign-in.vsix --skip-duplicate [--pre-release]
npx --no-install ovsx publish dist-vsix/valystrum.vsix --skip-duplicate [--pre-release]
```

## Before the first tag

- Change the version in `package.json`, in `sign-in/package.json` and in `CHANGELOG.md` together. Versions follow SemVer.
- A 128 by 128 PNG icon is needed for the Marketplace listing (`icon` in `package.json`); the activity bar uses `media/valystrum.svg`. The sign-in part uses the same icon.
- Before a release that changes the sign-in part or how the two parts talk, run the checks by hand in [remote-windows-checklist.md](remote-windows-checklist.md).
- Tell the platform's help articles that the extension is on the Marketplace, and that it installs Valystrum Sign-in with it. After the first Open VSX release, add Open VSX to the README's install line and to the help articles.

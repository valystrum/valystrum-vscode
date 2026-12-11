# Valystrum for VS Code

See your organisation's Valystrum findings in the editor: what your pipeline's last scan found in a file, what a check of the file you just saved finds, and which packages in a manifest are vulnerable. Every finding comes with what Valystrum knows about it: the asset, whether it faces the internet, its attack paths, the control it touches, its deadline and its status.

> **Note**
> The editor extension is in beta: it may change, a check of a saved file answers in about 15 seconds, and what a check finds is shown in the editor and is not a record in Valystrum. A saved file is checked in memory and is not stored.
>
> This extension is not published yet. Until it is, there is nothing to install from a marketplace: you can build the package yourself (see [Build it](#build-it)).

The extension talks to the editor door of the Valystrum platform (`/api/ide`, contract version 1). It needs a Valystrum organisation on a plan with the Dev Pipeline (Gold or Enterprise) where an owner has left **Settings**, **Editor extension** on. The platform side is described in the help centre: [Switch the editor extension on or off](https://help.valystrum.io/developers/switch-on-the-editor-extension/), [What the editor extension sends and what is kept](https://help.valystrum.io/developers/what-the-extension-sends-and-stores/) and [See and end editor connections](https://help.valystrum.io/developers/see-and-end-editor-connections/).

## What it does

- **Sign in** from the editor. Your browser opens on Valystrum's approval page, you approve the connection as yourself, and the editor receives a short-lived token. **Valystrum: Choose organisation** sets which organisation the browser signs in to when you belong to several.
- **Finds the repository** from the folder's git remote (GitHub, GitLab with subgroups, Azure DevOps and Bitbucket; https or ssh, with or without `.git`, with ports). If Valystrum does not know the repository, the side panel says so and links to [how to connect CI with a repository](https://help.valystrum.io/api/connect-ci-with-a-repository-key/).
- **Findings in the code**: critical and high are errors, medium are warnings, low are information. Each says where it comes from, for example "last CI scan, commit abc1234" or "checked from your saved file". A finding stays on its line while you edit above it, and is marked as moved when you edit the line itself.
- **Hover** shows the asset, whether it faces the internet, its attack paths, the control, the deadline, the status and the reason for it, and **Open in Valystrum**.
- **Checks a file when you save it** (after a short pause, never while you type), and has **Valystrum: Scan this file** and **Valystrum: Scan changed files** for when you want it now.
- **Vulnerable packages** are underlined in manifests and lock files (npm, Yarn, pnpm, pip, Poetry, uv, Cargo, Go, Bundler, Composer, Maven, NuGet) with the fixed version, whether the vulnerability is known to be exploited, its EPSS score and licence verdicts.
- **Side panel** of findings by severity, and a **status bar** that says signed in, checking, delayed, offline or update needed.
- **Add Valystrum to the editor's AI assistant** registers Valystrum's MCP server in one click, where your editor supports it.

The extension never blocks typing or saving. A check runs in the background, one at a time. If Valystrum is slow or busy it says "scan delayed" and tries again after a growing pause (2 seconds, doubling, up to 60). When Valystrum cannot be reached, the findings from the last read stay on screen and the status bar says since when.

## What it sends and what it stores

The first table has the same words as the help centre article [What the editor extension sends and what is kept](https://help.valystrum.io/developers/what-the-extension-sends-and-stores/). The full page, with what stays on your machine, is [docs/what-it-sends-and-stores.md](docs/what-it-sends-and-stores.md).

| What | Why | Kept? |
|---|---|---|
| The name of the repository and branch that is open | To read the findings Valystrum already holds for it | No |
| The files a person saves: at most five at a time, each at most 512,000 bytes | To check them against the same rules your pipeline's scan uses | No |
| The names and versions of the packages in a manifest | To say which are vulnerable. No code is sent for this | No |

A saved file is held in memory while it is checked, and then it is gone. A file that is a secret by its name (`.env`, keys and certificates, `.npmrc`, kubeconfig, Terraform state and variable files) is never read or sent: the extension leaves it out, and Valystrum refuses it too. Files that git ignores, files in excluded folders, empty, binary, generated and oversized files, and files of languages without rules are not sent either.

There is no telemetry. The extension sends nothing anywhere except to your own Valystrum, and only after you have signed in. In a workspace you have not trusted it does nothing at all.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `valystrum.serverUrl` | `https://app.valystrum.io` | Your Valystrum. Only https, or a loopback address for development. A workspace cannot set it. |
| `valystrum.organisation` | empty | The organisation to sign in to, by its short name. |
| `valystrum.scanOnSave` | on | Check a file when you save it. |
| `valystrum.minimumSeverity` | low | The lowest severity shown. |
| `valystrum.excludedFolders` | `node_modules`, `dist`, `build`, `out`, `vendor`, `coverage`, `.git`, `.venv`, `venv`, `target` | Folder names whose files are never sent. |
| `valystrum.checkPackages` | on | Underline vulnerable packages. |

## Limits

- Five files at a time, 512,000 bytes each, 2 MB a request, 500 packages a request. A manifest with more than 2,000 packages is checked up to 2,000, and says so.
- 20 saved files a minute per person and 120 per organisation. A check answers in about 15 seconds; the extension waits at most 25.
- Languages with rules: JavaScript and TypeScript, Python, Java, Go, C# and Scala, plus Terraform, CloudFormation, Kubernetes manifests, Helm and Dockerfiles. Files of other languages, for example PHP, Ruby, Rust, Kotlin, Swift, C and C++, are not sent, because there is nothing to check them against.
- A file Valystrum could not read to the end, for example because of a syntax error, is reported as not checked, never as clean.

## Build it

Needs Node 24 or later and git.

```
npm ci
npm run typecheck && npm run lint && npm run test:unit
npm run test:host     # a real VS Code against a local stub of Valystrum (downloads VS Code once)
npm run package       # dist-vsix/valystrum.vsix
npm run verify        # all of the above
code --install-extension dist-vsix/valystrum.vsix
```

How it is built and tested, and how the pinned contract is refreshed, is in [docs/development.md](docs/development.md). How it would be published, once an owner has set up the accounts, is in [docs/publishing.md](docs/publishing.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Security

See [SECURITY.md](SECURITY.md). The licence is [MIT](LICENSE). The tools used to build and test it are listed in [THIRD_PARTY.md](THIRD_PARTY.md); the extension itself bundles no third-party code.

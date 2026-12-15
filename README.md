# Valystrum for VS Code

See your organisation's Valystrum findings in the editor: what your pipeline's last scan found in a file, what a check of the file you just saved finds, and which packages in a manifest are vulnerable. Every finding comes with what Valystrum knows about it: the asset, whether it faces the internet, its attack paths, the control it touches, its deadline and its status. From a finding you can ask an assessor to close it as a false positive or an accepted risk, and ask your organisation's AI provider to explain it. The extension only asks and reads: it never decides anything in Valystrum.

> **Note**
> The editor extension is in beta: it may change, a check of a saved file answers in about 15 seconds, and what a check finds is shown in the editor and is not a record in Valystrum. A saved file is checked in memory and is not stored.
>
> Install it from the Visual Studio Marketplace: search for "Valystrum" in the Extensions view, or run `code --install-extension valystrum.valystrum`. It installs **Valystrum Sign-in** (`valystrum.valystrum-sign-in`) with it: the small part that keeps your sign-in on your own machine. To build a package yourself, see [Build it](#build-it).

The extension talks to the editor door of the Valystrum platform (`/api/ide`, contract version 1). The bill of materials view, the AI and cryptography inventories, the request to close a finding and Explain are inside that contract. The session says which of them your organisation can use now (its plan, and whether an owner set up an AI provider), and the extension shows only those; an older Valystrum that sends no such list answers "no such route" to what it does not have, and the extension then hides it and says so. It needs a Valystrum organisation on a plan with the Dev Pipeline (Gold or Enterprise) where an owner has left **Settings**, **Editor extension** on. The platform side is described in the help centre: [Switch the editor extension on or off](https://help.valystrum.io/developers/switch-on-the-editor-extension/), [What the editor extension sends and what is kept](https://help.valystrum.io/developers/what-the-extension-sends-and-stores/) and [See and end editor connections](https://help.valystrum.io/developers/see-and-end-editor-connections/).

## What it does

- **Sign in** from the editor. Your browser opens on Valystrum's approval page, you approve the connection as yourself, and the editor receives a short-lived token. **Valystrum: Choose organisation** sets which organisation the browser signs in to when you belong to several. The status bar and the side panel say which organisation you are connected to.
- **Finds the repository** from the folder's git remote, sent to Valystrum as `remote=` (GitHub, GitLab with subgroups, Azure DevOps, Bitbucket and others; https or ssh, with or without `.git`, with ports): Valystrum works out which repository it is, in your organisation only. A user name or password in the remote is never sent: the extension sends `https://host/owner/repo` and nothing else. A remote that carries a password or token in its address is not sent at all, and the side panel says how to clean it. If Valystrum does not know the repository, the side panel says so and links to [how to connect CI with a repository](https://help.valystrum.io/api/connect-ci-with-a-repository-key/).
- **Findings in the code**: critical and high are errors, medium are warnings, low are information. Each says where it comes from, for example "last CI scan, commit abc1234" or "checked from your saved file". A finding stays on its line while you edit above it, and is marked as moved when you edit the line itself.
- **Only the lines you changed**, by default: the editor shows the findings on lines your branch changed against the repository's default branch (from where the branch left it, committed or not), and every finding of a new file. The status bar counts those. The side panel says how many older findings it hides, and lists the **older findings in the file you have open** apart, one click away. When the changes cannot be read (no default branch known yet, a shallow clone, git not open), every finding is shown and the panel says why. The setting `valystrum.showOnlyChangedLines` shows them all. The lines are read through the editor's own git; the extension runs no program of its own.
- **Will my PR pass?** A second status bar item and the top of the side panel say **pass**, **blocked** or **not checked**, with the same rule as your repository's pipeline gate (Valystrum's organisation default when the repository has none; today that is critical and high). It judges as the pipeline does: every finding in every file your branch changed, not only those on changed lines, so "blocked by 2 older findings in files you changed" can happen, and one click lists them. It says **pass** only when every changed file the editor can check was checked as it is now: a file that waits for a check, or one the editor never sends (a secrets file by its name, an excluded folder, too large, generated), makes it **not checked**, with the reason and a click on Scan changed files. Files with no rules (Markdown, JSON, an empty or binary file) do not hold back a pass and are named. **Pass means no blocking findings in the files the editor checks. The pipeline also reads the whole diff for secrets and other files the editor does not check, so this is a strong hint, not a promise.** With no pipeline connected and no organisation default it says "no gate set"; a gate in report mode says "report only" with a count. It appears only when your Valystrum offers the gate read; otherwise nothing is shown.
- **Hover** shows the asset, whether it faces the internet, its attack paths, the control, the deadline, the status and the reason for it, and **Open in Valystrum**.
- **Checks a file when you save it** (after a short pause, never while you type), and has **Valystrum: Scan this file** and **Valystrum: Scan changed files** for when you want it now. Scan changed files takes what git says changed and what your branch changed against the default branch, and leaves out a file already checked as it is now.
- **Vulnerable packages** are underlined in manifests and lock files (npm, Yarn, pnpm, pip, Poetry, uv, Cargo, Go, Bundler, Composer, Maven, NuGet) with the fixed version, whether the vulnerability is known to be exploited, its EPSS score and licence verdicts.
- **How to fix** a finding: the lightbulb on a marked line, or a click on a finding in the side panel, opens a read-only panel with what was found, why it matters, how to fix it, a bad and a good example, the CWE and the link to Valystrum. The advice for the rule comes from Valystrum where your session offers it (only the rule id is sent); without it the panel shows what the finding already says.
- **Change to the fixed version**: a quick fix on a vulnerable package in `package.json`, `requirements*.txt`, `go.mod`, `pom.xml` or a `.csproj`. It moves to the fixed version for the known advisories of your current version (saving checks the file again), and is offered only when every advisory has a plain fixed version, all in one major line, above yours; never a pre-release, never in a lock file. A range is changed only in `package.json`: a `^` or `~` range whose locked version (`package-lock.json` beside it) is vulnerable keeps its operator. It changes the text only: run your package manager (`npm install`) yourself.
- **Side panel** of findings by severity, and a **status bar** that says signed in, checking, delayed, offline or update needed. Nothing pops up for an ordinary event: a finding, a check or a verdict shows in the status bar and the panel; a message appears only when something needs you.
- **Bill of materials** view: the repository's packages with a known vulnerability, grouped by ecosystem, with advisories, the fixed version, whether it is known to be exploited and the licence verdict, read from the last CI scan. It is read only. Under it the **AI inventory** lists what AI the repository uses (libraries, providers, models, model files, datasets and endpoints) with who provides it and whether it was reviewed, at most 200 rows and then "and more in Valystrum". Reviewing a row is done in Valystrum, not in the editor. It also lists the AI the repository uses, grouped by provider, and its cryptography, grouped by post-quantum class.
- **Not a problem here** (the lightbulb on a marked line, or a finding in the side panel): writes a comment above the line, in the file's own comment form (`//`, `#`, `--` or `<!-- -->`), that the pipeline's scan reads as a suppression with your reason: `// nosemgrep: <rule> -- <your reason>`, or `# trivy:ignore:<check> -- <your reason>` in infrastructure code. Your reason is required. It is an edit you save and commit, so it is reviewed with the rest of your change, and nothing is sent for it. Then it asks, with a plain No, whether to also ask an assessor to close the finding in Valystrum. A secret is never silenced this way, and a file with no comment form (JSON, plain text) gets nothing: the extension says so.
- **Fix with my assistant** (a button on the How to fix panel, the lightbulb, a finding in the side panel, or the command palette): hands the finding, its rule, Valystrum's advice and the few lines around it to the chat assistant you use in the editor, as one prompt that asks to fix only this finding and keep the code's behaviour. The assistant is found by the editor's own commands: the editor's chat (GitHub Copilot Chat) gets the prompt in its input for you to send, another chat extension it recognises is opened with the prompt copied to paste, and **Copy prompt** is always there. The code in it is at most 40 lines of the file as it was saved and checked, cut short before any line where Valystrum found a secret or that looks like one (a key block, a token, a password set in the code). There is no code at all when the file has unsaved changes, was not checked as it is saved now (save it or use Scan this file first), is a link, or is one the extension would not send. What the assistant does with it is up to that assistant: see [Security](#security).
- **Ask to close this finding** (from a finding in the side panel, the lightbulb on a marked line, or the command palette): choose a false positive or an accepted risk, write your reason (required, up to 2,000 characters, your own words, no code), and send one request. The side panel then lists your requests as waiting, decided or withdrawn, with each assessor's answer. Only an assessor decides, in Valystrum: the extension has no way to approve, reject or withdraw.
- **Explain this finding**: your organisation's AI provider explains what the finding means, in plain text in a read-only panel marked "Generated by your organisation's AI provider and may be wrong". It appears only when your organisation's plan has the AI features for findings and an owner has set up an AI provider (Settings, AI Configuration in Valystrum), and it sends only the finding's identity and the repository's git remote, never code. The answer ends with Valystrum's own sentence that AI wrote it from what Valystrum holds about the finding, not from your code, and that it may be wrong. A person can ask for at most 5 explanations a minute (30 for the organisation); the editor waits up to 45 seconds for one.
- **Add Valystrum to the editor's AI assistant** registers Valystrum's MCP server in one click, where your editor supports it.

The extension never blocks typing or saving. A check runs in the background, one at a time. If Valystrum is slow or busy it says "scan delayed" and tries again after a growing pause (2 seconds, doubling, up to 60). When Valystrum cannot be reached, the findings from the last read stay on screen and the status bar says since when.

## Signing in

**Valystrum: Sign in** registers the editor with Valystrum under a neutral name, "Editor extension" (with the editor's name when it is a known one, for example "Editor extension (VS Code)"): Valystrum does not allow another program to register under its own name. Then it opens your browser on the approval page. **The page says "Unverified application"**: that is expected, because the address the answer goes to is a program running on your own computer, which Valystrum cannot verify. Continue only if you started the sign-in a moment ago. The approval page says what the editor will read, that it can send a request to close a finding, and which organisation you approve it for.

The sign-in is done by Valystrum Sign-in, which always runs on your own machine. When it is done, the editor asks once whether the Valystrum extension may use the sign-in: choose **Allow**. The sign-in is then listed under **Accounts** (Valystrum), where you can also sign out. After the update from 0.1.1 you sign in once more: the session 0.1.1 kept is ended on the server and forgotten.

### In a remote window

In a remote window (Dev Containers, Remote SSH, WSL) the extension runs on the remote machine, because that is where the files are, and Valystrum Sign-in runs on your own machine. The refresh token (90 days), the renewal lock, the renewals and the sign-out stay on your own machine; the remote machine never holds the refresh token. The extension on the remote machine gets access tokens only (each valid at most 15 minutes), through the editor once you allowed it, and asks Valystrum Sign-in for a new one when it is refused. While the window is connected it can get a fresh access token whenever it asks, so anyone in control of the remote machine (who can change the extension there) can use your connection for as long as the window stays connected. Closing or disconnecting the window, or signing out, ends that. Because the sign-in and its renewals are made from your own machine, a Valystrum that only the remote network can reach (a private address) cannot be used from a remote window. A browser editor (vscode.dev, Codespaces in the browser) is not supported: the sign-in needs a program on your own machine. How it works is in [docs/remote-windows.md](docs/remote-windows.md).

## What it sends and what it stores

The first table has the same words as the help centre article [What the editor extension sends and what is kept](https://help.valystrum.io/developers/what-the-extension-sends-and-stores/). The full page, with what stays on your machine, is [docs/what-it-sends-and-stores.md](docs/what-it-sends-and-stores.md).

| What | Why | Kept? |
|---|---|---|
| The repository that is open, by the address of its git remote (without a user name or password), and the branch | To find the repository in your organisation and read the findings Valystrum already holds for it | No |
| The files a person saves: at most five at a time, each at most 512,000 bytes | To check them against the same rules your pipeline's scan uses | No |
| The names and versions of the packages in a manifest | To say which are vulnerable. No code is sent for this | No |
| A request to close a finding: the finding, whether it is a false positive or an accepted risk, and the person's reason in their own words | To ask an assessor to decide it | Yes: it is a request in Valystrum that the assessors see, and it is in the audit log |

Explain sends the finding's id and the repository's git remote (without a user name or password), and nothing of the file. From what it already holds about the finding (the rule, severity, path and line, title and description, and the controls it counts against), Valystrum sends your organisation's AI provider a prompt; it never sends code, and for a secret only its kind and place. The extension keeps no explanation. Valystrum keeps an explanation's call in your organisation's AI call log (the text only for 30 days and only for owners), a copy of the answer for 24 hours, and an audit line without the text; see the help centre.

**How to fix** sends the id of the finding's rule (for example `SAST-rules_lgpl_javascript_database_rule-node-sqli-injection`) and nothing else, where the session offers advice. The advice is kept in memory only.

**Will my PR pass?** reads the repository's gate rule with the git remote alone (`GET /api/ide/gate?remote=`), where your session offers it. Which files and lines changed is worked out on your machine and sent nowhere. **Not a problem here** sends nothing. **Fix with my assistant** sends nothing to Valystrum; it hands the prompt to the chat assistant you pick, on your machine, and that assistant's own rules decide what it sends where.

Every request carries the header `Valystrum-Ide-Contract: 1` and `Valystrum-Ide-Client: valystrum-vscode/<version>` (the extension's own name and version, nothing about your machine), and your access token. **Valystrum: Scan changed files** sends the files git says changed and the files your branch changed against the default branch, at most 25, five to a request, and not a file already checked as it is now. Your own unsaved buffer is sent only when you ask for **Valystrum: Scan this file**: the file as it is in the editor now.

A saved file is held in memory while it is checked, and then it is gone. A file that is a secret by its name (`.env`, keys and certificates, `.npmrc`, kubeconfig, Terraform state and variable files) is never read or sent: the extension leaves it out, and Valystrum refuses it too. Files that git ignores, files of another git repository inside this one (a clone or a submodule), files in excluded folders, empty, binary, generated and oversized files, and files of languages without rules are not sent either.

Kept on your machine: your access and refresh tokens in Valystrum Sign-in's secret storage on your own machine (the operating system's keychain), never in a setting, a file or a log, and never in the storage of the extension that reads your workspace; the editor's registration (a client id, not a secret), kept by Valystrum Sign-in; and a snapshot of the last findings read for the repository, in the editor's workspace storage, so they stay visible when Valystrum cannot be reached. The snapshot holds each finding's rule, title, severity, file, line and status (with the reason and deadline of a decision), the asset and controls, the last CI scan's commit, and up to 500 packages with their advisories and licence verdicts, and no message or fix text (a rule's message can quote code). It is kept with the git remote it was read for, without any user name or password, and the sign-in it was read under, and dropped when you sign out. [What the extension sends and stores](docs/what-it-sends-and-stores.md) lists every field. Your requests to close findings and the organisation's name are read from Valystrum when needed and not stored.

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
| `valystrum.showOnlyChangedLines` | on | Show only the findings on lines your branch changed against the default branch (every finding of a new file). Off shows every finding. Set it in your user settings. |

A repository's own settings (`.vscode/settings.json`) can ask for less to be sent or more to be shown: switch checking off, add excluded folders, show a lower severity, or switch the changed-lines filter off. They never switch sending back on, take a folder off your list or hide findings you show.

## Limits

- Five files at a time, 512,000 bytes each, 2 MB a request, 500 packages a request. A manifest with more than 2,000 packages is checked up to 2,000, and says so; a manifest line over 2,000 characters is not read, and the file says its result is not clean.
- 20 saved files a minute per person and 120 per organisation. A check answers in about 15 seconds; the extension waits at most 25.
- Languages with rules: JavaScript and TypeScript, Python, Java, Go, C# and Scala, plus Terraform, CloudFormation, Kubernetes manifests, Helm and Dockerfiles. Files of other languages, for example PHP, Ruby, Rust, Kotlin, Swift, C and C++, are not sent, because there is nothing to check them against.
- A file Valystrum could not read to the end, for example because of a syntax error, is reported as not checked, never as clean.

## Build it

Needs Node 24 or later and git.

```
npm ci
npm run typecheck && npm run lint && npm run test:unit
npm run test:host     # a real VS Code against a local stub of Valystrum (downloads VS Code once)
npm run package       # dist-vsix/valystrum-sign-in.vsix and dist-vsix/valystrum.vsix
npm run verify        # all of the above
code --install-extension dist-vsix/valystrum-sign-in.vsix
code --install-extension dist-vsix/valystrum.vsix
```

A package you build yourself needs both: install Valystrum Sign-in first, because the main extension depends on it and the editor would look for it in the Marketplace.

How it is built and tested, and how the pinned contract is refreshed, is in [docs/development.md](docs/development.md). How it would be published, once an owner has set up the accounts, is in [docs/publishing.md](docs/publishing.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Security

**Fix with my assistant** hands the prompt to the chat assistant you choose, on your machine. The extension does not control what that assistant does with it: where it sends it, what it keeps, or what it changes in your code. Use an assistant your organisation allows for this code.

See [SECURITY.md](SECURITY.md). The licence is [MIT](LICENSE). The tools used to build and test it are listed in [THIRD_PARTY.md](THIRD_PARTY.md); the extension itself bundles no third-party code.

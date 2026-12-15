# Changelog

Versions follow [SemVer](https://semver.org). A version with an odd minor number (0.1.x, 0.3.x) is published as a
pre-release, one with an even minor number as a release.

## Unreleased

- The extension is on the Visual Studio Marketplace as `valystrum.valystrum`: the README says how to install it from there, and the side panel no longer says it is not published.
- A saved file is sent only when the editor's git says it does not ignore it. When the editor's git has not opened the repository (a subfolder is open, or git is missing or switched off), nothing is sent and the side panel says why, with a click to open the parent repository. A folder opened through a symbolic link or a junction is compared with git's by its real path. Before, such a file was sent even when git ignores it.
- Every notification is plain text: a sentence from the server can no longer carry a link that runs an editor command.
- A git remote in the `helper::address` form (`hg::`, `gcrypt::`), with a scheme written with one slash, or with a user or a whole address in its path, is never sent; a query is cut off an scp address. Before, such an address could be sent with its password.
- One very long line in a `package.json`, `.csproj`, `pnpm-lock.yaml` or `composer.lock`, or in `.git/config`, or a `pom.xml` with many `<dependency>` lines, no longer freezes the editor's extensions: the readers take time in proportion to the file, and a manifest line over 2,000 characters is left out, with a note on the file that its result is not clean. A `.csproj` tag is read whatever the order of `Include` and `Version`.
- A `yarn.lock` dependency installed from an address no longer sends part of that address (and a token in it) as its name: the name ends at its first `@`, and a package name that is not of its ecosystem's form is never sent.
- Signing out while the access token is being renewed no longer leaves you signed in: sign-out waits for the renewal and ends the token the server holds now, and a renewal that answers after a sign-out stores nothing and ends the grant it was given.
- A failed renewal of the access token no longer signs you out unless Valystrum itself says the sign-in has ended (`invalid_grant`) or the editor's registration is unknown (`invalid_client`). Any other answer (a 5xx while the platform restarts, a firewall's 403 or 404 page, a 408, an `invalid_request`) is read as Valystrum not being reachable: the session is kept and the renewal is tried again.
- After a change of the server address, a request that was made for the old address (a dialog still open) never carries the new server's token: each session store belongs to the address it was made for.
- Sign out after a change of the server address ends the connection on the server it was made for, and drops every offline copy of findings the workspace keeps.
- Cancel or Sign out in the moment between approving in the browser and the server's answer is no longer undone: the sign-in stores nothing and ends the connection it was given. Closing the editor cancels a sign-in under way.
- Signing in again without signing out first (another account or organisation) ends the previous connection on the server and clears everything of it from the editor before the new one is read.
- The offline copy of findings is tied to the sign-in it was read under: another account or organisation never sees it, also when its own read is refused or Valystrum cannot be reached. Sign out drops the copies of every folder of the workspace, and a workspace opened while signed out drops what is left. A copy made by 0.1.1 is not shown: after the update you sign in once more (the session 0.1.1 kept is ended), and the first read after that makes a new copy, so there is no offline copy until then.
- Scan changed files sends each file as it is saved on disk, never text that was typed and not saved; only Scan this file sends the editor's unsaved text. A file saved while you keep typing is sent as it was saved.
- A file waiting to be sent (in the pause after a save, or after a busy or unreachable Valystrum) is no longer sent once you switch checking on save off or exclude its folder: switching off empties the queue (and the status bar no longer says a check is delayed), and each file is checked again in the moment before it is sent.
- A file of another git repository inside the open one (a clone or a submodule in a subfolder) is not sent: it would have been checked under the outer repository's name.
- A finding, secret or scan result, or a file the check says it could not read to the end, whose path from the server is not inside the repository (`..`, an absolute path) is left out: it is not shown, opened or kept in the offline copy, and the side panel says how many were left out. Before, a click could open a file of another project, and opening a manifest there sent its packages.
- Package names are sent only for a manifest inside a git repository of an open folder: never for one outside every open folder, in a folder that is not a git repository, in an excluded folder (`node_modules`, `vendor` and the others), of another git repository inside the open one (a clone or a submodule, whose own remote was never read), or of a remote that carries a password or token, where the side panel's "Nothing was sent" now holds for packages too.
- With two checkouts of one repository open, How to fix, Explain and Ask to close use the checkout the finding was chosen in, and How to fix opens the file there.
- A saved file's finding takes over the status of a finding CI holds (an accepted risk, a false positive) only when it is the same rule in the same file on a line with the same text as in the commit CI scanned, read through the editor's git; for a finding over several lines, every line must be the same. When that commit is not on your machine (a pull request's merge commit never is), nothing is taken over and the saved file's findings are shown as new: the editor's own copy of the line cannot say what CI scanned. A moved line keeps its status; a changed line, or a copy of the line beyond the ones CI knew, comes back as new. Before, any finding of the same rule anywhere in the file could be hidden by an old accepted risk.
- A wait the server asks for (Retry-After) is taken up to 15 minutes: a larger one could make a timer that fires at once and asks again in a loop.
- One wrong answer about the contract versions the server serves no longer blocks the editor until it is reloaded: Refresh findings asks again.
- Sign out, or another sign-in, closes an open explanation or how-to-fix panel and stops the package checks under way.
- **Valystrum Sign-in** (`valystrum.valystrum-sign-in`), a second small extension, is installed with Valystrum and always runs on your own machine, also in a remote window. It does the sign-in in your own browser, keeps the refresh token, renews and signs out. The Valystrum extension, which runs where your workspace is, gets the access token only, through the editor's authentication API, and asks Valystrum Sign-in to renew; in a remote window (Dev Containers, Remote SSH, WSL) the refresh token no longer reaches the remote machine. Sign in and sign out work from a remote window, and the editor asks once whether Valystrum may use the sign-in.
- Two windows on one machine, a local one and a remote one, no longer renew the access token at the same moment and sign you out: renewals share one lock on your own machine, which is kept alive while a renewal runs.
- After the update you sign in once more: the session 0.1.1 kept is ended on the server and forgotten when the extension starts.
- A Valystrum that only the remote network can reach cannot be used from a remote window, because the sign-in and its renewals are made from your own machine. A browser editor (vscode.dev, Codespaces in the browser) is not supported.
- A repository's own settings can no longer send more than you allow: checking on save and package checks are on only when your settings and the workspace's both say so, excluded folders are added together, and the lower minimum severity wins.

## 0.1.1 (2026-12-15)

Still a beta, released here on GitHub as a pre-release. The how-to-fix advice needs Valystrum platform v0.59.0 or newer; the cryptography view needs v0.58.0 or newer.

- How to fix a finding: from the lightbulb on a marked line ("Valystrum: how to fix this") or a click on a finding in the side panel, a read-only panel shows what was found, why it matters, how to fix it, a bad and a good example, the CWE and the link to Valystrum. Where the session lists `advice`, Valystrum's advice for the rule is read with the rule id alone and kept in memory; otherwise the panel shows what the finding already has.
- A vulnerable package in `package.json`, `requirements*.txt`, `go.mod`, `pom.xml` or a `.csproj` offers a quick fix that changes its version to the fixed one for the known advisories of the current version; saving checks the file again. It edits the text only.
- In `package.json`, a `^` or `~` range whose version in the `package-lock.json` beside it is vulnerable is underlined too. The quick fix keeps the operator; run `npm install` afterwards.
- A click on a row under "Vulnerable packages" opens the manifest or lock file at that package's line.
- A `pom.xml` dependency with exclusions is no longer read as the excluded artifact.
- The list of features is read again while it lacks `advice`, and the how-to-fix panel says when there is no advice from the server.
- The bill of materials view lists the repository's cryptography (algorithms, certificates, keys and TLS versions), grouped by post-quantum class.
- The AI inventory is grouped by provider.
- A package with several advisories no longer joins the fixed versions with "or": within one major version the highest is shown, otherwise each is named.

## 0.1.0 (2026-12-12)

The first version, in beta. Released here on GitHub as a pre-release; it is not on the Visual Studio Marketplace or Open VSX yet.

- Sign in from the editor through the browser (OAuth with PKCE and a loopback redirect), and sign out, which ends the connection on the server. The editor registers under the neutral name "Editor extension" (Valystrum refuses its own brand as a client name), so the approval page says "Unverified application": that is expected for an editor on your own computer.
- Says which organisation the editor is connected to, in the status bar and the side panel (`GET /api/ide/session`).
- Finds the repository from the folder's git remote and reads its findings from Valystrum, with an offline copy stored without code. The remote is sent as `remote=`, as `https://host/path`: a user name or password never leaves the machine, and a remote with a password or token in its address is not sent at all. The platform's line and column count from 1 (the column in code points) and its end column is the first column after the match, so the editor's positions (from 0) are one less, start and end alike.
- Findings as editor problems, with a hover that carries what Valystrum knows: asset, internet exposure, attack paths, control, deadline, status.
- A saved file is checked in memory when you save it; Scan this file and Scan changed files.
- Vulnerable packages underlined in manifests and lock files, from names and versions only.
- Side panel by severity, status bar, settings (scan on save, lowest severity, excluded folders, package checks).
- One click registers Valystrum's MCP server in the editor's AI assistant, where the editor supports it.
- Bill of materials view (read only): the repository's packages with a known vulnerability, by ecosystem, from the last CI scan. Under it the AI inventory (`GET /api/ide/ai-inventory`), read only: kind, name, provider and review state of each row, at most 200 and then "and more in Valystrum", shown only when the session lists `ai-inventory`.
- Ask to close this finding: a false positive or an accepted risk with a reason, sent as one request; your requests and the assessors' answers are listed in the side panel. The extension never decides, approves, rejects or withdraws.
- Explain this finding: your organisation's AI provider explains it, as plain text in a read-only panel marked "Generated by your organisation's AI provider and may be wrong". Checked against the platform's own schema (`POST /api/ide/explain`): a clear sentence for every refusal it names (400, 401, 402 `ai_limit_reached`, 403, 404 with a JSON body, 409 `ai_not_configured`, 413, 426, 429, 503 `ai_unavailable`), and a 404 with a JSON body is never read as "no such route". Valystrum keeps an explanation's call in your organisation's AI call log (the text only for 30 days and only for owners), a copy of the answer for 24 hours, and an audit line without the text; see the help centre.
- The session's `features` (`bom`, `exceptions`, `explain`, `ai-inventory`) decide what is shown. A session without the list (an older Valystrum) is probed as before.
- A request's `acceptedRiskReviewDate`, the review date the approvers set for an accepted risk, is shown in the request.
- Columns: the platform sends columns as Unicode code points (its scanner converts Opengrep's byte columns, and its SARIF says `unicodeCodePoints`), and the editor converts them to its own UTF-16 units using the line's text, so a mark is exact after an emoji or another character outside the Basic Multilingual Plane. A file that is not open is marked with the numbers as they are until it is opened, and a column past the end of a line is clamped.
- Icon, categories and keywords for the Marketplace and Open VSX; the publisher id is `valystrum`, to be created on both registries before the first publish.

# Remote windows: keeping the long-lived token on your own machine

Status: design, not built. Decided: the refresh token stays on the person's own machine. This note says what that takes,
so it can be planned as its own release.

## What happens today

The extension declares `"extensionKind": ["workspace"]`: it reads the files, the git config and the lock files of the
workspace, so in a remote window (Dev Containers, Remote SSH, WSL, Codespaces) the editor runs it on the remote machine.

- The editor's secret storage always keeps its secrets on the client side, encrypted on your own machine. But the
  extension on the remote machine reads the stored session whenever it needs a token, so the access token (15 minutes)
  **and the refresh token (90 days)** are held in the memory of a process on the remote machine, and renewals are made
  from there. Anyone who can read that process (root in the container, an administrator of the SSH host) can take the
  refresh token and use it until it is revoked.
- The renewal lock is a file in the extension's global storage, which is on the machine the extension runs on. A local
  window and a remote window share one stored session but not one lock, so both can renew at the same moment; the
  platform then sees a used refresh token again and ends the sign-in. Rare, but it signs the person out.
- The sign-in itself works: the loopback redirect runs on the remote machine and `asExternalUri` forwards its port.
  In a browser (Codespaces in the browser, vscode.dev) this has not been tested.

## The design

Two extensions, installed together, each where it belongs:

| Part | Kind | Holds | Does |
|---|---|---|---|
| `valystrum.valystrum-sign-in` (new) | `ui`: always on your own machine | the client id and the refresh token, in its own secret storage | sign-in (loopback in your own browser, no port forwarding), renewal under its lock, sign-out and revocation |
| `valystrum.valystrum` (today's) | `workspace`, as now | nothing that renews | everything else; asks the sign-in part for an access token for each request |

The channel between them is the editor's authentication API, not a command:

- The sign-in part registers an authentication provider (`vscode.authentication.registerAuthenticationProvider`) whose
  session is one server address and one sign-in. The session it hands out carries the **access token only**.
- The workspace part calls `vscode.authentication.getSession("valystrum", [<server address>])` before a request. The
  provider renews a token that is expired or about to be before it hands it out. The API has no direct way to say "this
  token was refused" (today's `token(rejected)` after a 401); how the workspace part asks for an early renewal is
  settled in the build. The editor carries every call between the two hosts.
- Why not a command: any installed extension can run a command and would get the token. The authentication API asks
  the person once before another extension may use the sign-in, and lists it under Accounts, where it can be ended.

What moves to the sign-in part: `core/oauth.ts`, `core/loopback.ts`, `core/session.ts`, `vscode/auth.ts`,
`vscode/session-store.ts` (with the lock). What stays and changes: `core/api.ts` takes a token source with the
`token(rejected?)` shape `SessionManager` has today, implemented in the workspace part over `getSession`; sign-in and
sign-out commands call into the sign-in part. The `/api/ide` and OAuth requests are unchanged, so the pinned contract
is not touched.

## What it changes for the person

- In a local window both parts run on your machine, as now.
- In a remote window only the access token reaches the remote machine, for at most 15 minutes and without the power to
  renew. Renewals, and the lock, are on your own machine, so the two-window race above goes away.
- Renewals leave from your own machine, not from the remote one. A Valystrum that only the remote network can reach
  (a private address) cannot be renewed from your machine: the person is asked to sign in again. This is the one case
  that gets worse.
- In a browser the sign-in part would run in the browser, where it cannot open a loopback listener. It ships without a
  browser entry, so the extension says sign-in is not available there.
- Sign-in once more after the update: secret storage is per extension, so the new part cannot read the old session. The
  workspace part revokes and deletes the old one on its first start.

## Risks

- Two packages released together (Marketplace and Open VSX). `extensionDependencies` makes installing the main one
  install the sign-in part in the right place; a version check between the two refuses an older sign-in part with a
  sentence, as the contract version does with the server.
- The first `getSession` shows the editor's consent dialog.
- The provider must give a session only for the server address it was made for (finding 16 stays fixed).

## What the tests can and cannot cover

- Unit tests (node --test): the token source over a fake `getSession` (renewal on 401, refusal of another address, no
  refresh token ever in the workspace part), and the provider's session list.
- Host tests (`@vscode/test-electron`): a local window only. Both parts load in one local extension host, so they
  cover the wiring, the consent path and that the workspace part's own secret storage holds no refresh token. They
  **cannot** cover a real remote boundary: test-electron starts no container, SSH host or WSL, and no browser.
- Before the release, by hand, once per kind that matters: a Dev Container on the founder's machine and a Remote SSH
  host. Check in the remote machine that the extension's process holds no refresh token, that a renewal is made from
  the local machine, and that signing out ends the grant.

## Size

Not a contained change: a second extension package (manifest, build, icon, publish jobs for both registries), the five
modules above moved, a token source in the API client, and the host test harness taught to load two extensions. One
release of its own.

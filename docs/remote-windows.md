# Remote windows: keeping the long-lived token on your own machine

Status: built in 0.1.2. The refresh token stays on the person's own machine. The manual checks before a release are in
[remote-windows-checklist.md](remote-windows-checklist.md).

## Before 0.1.2

The extension declares `"extensionKind": ["workspace"]`: it reads the files, the git config and the lock files of the
workspace, so in a remote window (Dev Containers, Remote SSH, WSL, Codespaces) the editor runs it on the remote machine.

- The editor's secret storage keeps its secrets on the client side, but the extension on the remote machine read the
  stored session whenever it needed a token, so the access token (15 minutes) **and the refresh token (90 days)** were
  held in the memory of a process on the remote machine, and renewals were made from there. Anyone who could read that
  process (root in the container, an administrator of the SSH host) could take the refresh token and use it until it
  was revoked.
- The renewal lock was a file in the extension's global storage, on the machine the extension ran on. A local window
  and a remote window shared one stored session but not one lock, so both could renew at the same moment; the platform
  then saw a used refresh token again and ended the sign-in.

## How it is built

Two extensions, installed together, each where it belongs:

| Part | Kind | Holds | Does |
|---|---|---|---|
| `valystrum.valystrum-sign-in` (`sign-in/`, `src/signin`) | `ui`: always on your own machine | the client id and the session (access and refresh token) in its own secret storage; the renewal lock in its own global storage | sign-in (loopback in your own browser, no port forwarding), renewal under its lock, sign-out and revocation |
| `valystrum.valystrum` | `workspace`, as before | an access token, in memory | everything else |

`valystrum.valystrum` names the sign-in part in `extensionDependencies`, so installing it installs both, each on its
own side of a remote window.

The channel between them is the editor's authentication API:

- The sign-in part registers the authentication provider `valystrum`. A session is one server address (the scope, which
  must be the address in the `valystrum.serverUrl` setting) and one sign-in, and carries the **access token only**
  (`TokenDesk` in `src/core/hand-out.ts`). Before it hands one out, the provider renews a token that is expired or about
  to be, under the lock. When a renewal cannot be made now (Valystrum unreachable or busy), it hands out the stored
  access token, so the main extension says "offline" rather than "signed out".
- The main extension reads the session with `vscode.authentication.getSession("valystrum", [<address>], { silent: true })`
  before a request (`tokenSource` in `src/core/hand-out.ts`). After the first sign-in the editor asks the person once
  whether it may (`createIfNone`), and lists it under Accounts.
- After a 401 the main extension asks for an early renewal with the command `valystrum.signin.renew` and
  `{ baseUrl, refused }`, the token that was refused. The sign-in part renews only when that is the token it holds now.
  The answer says `{ ok: true }` or why not, and never holds a token; the main extension then reads the session again
  through the editor.
- The main extension's Sign in and Sign out run `valystrum.signin.signIn` (with the address and the organisation) and
  `valystrum.signin.signOut`, so both work in a remote window. Their answers hold no token. Sign-in accepts only the
  address the settings name, so another extension cannot start a sign-in to a server of its choice.
- Why not a command for the token: any installed extension can run a command and would get the token. The
  authentication API asks the person before another extension may use the sign-in.

The renewal lock (`src/signin/lock.ts`) is a file in the sign-in part's global storage on the person's own machine, so
every window there shares it, local or remote. A waiter waits until the lock is free or stale (30 seconds without a
heartbeat); the holder touches the file every 5 seconds while it renews, so a slow renewal is never taken over. When
the lock file cannot be made for another reason (a virus scanner keeps it busy, a folder that cannot be written), it is
tried again after a short pause, for about two seconds; then the renewal is not made (the main extension says
"offline" and keeps the session), while sign-out and a new sign-in go on without the lock.

The `/api/ide` and OAuth requests are unchanged, so the pinned contract is not touched.

## What it changes for the person

- In a local window both parts run on your machine.
- In a remote window the remote machine never holds the refresh token or the renewal lock. Renewals, and the lock, are
  on your own machine, so the two-window race above is gone. While the window is connected, the remote side can still
  obtain access tokens (each lasting at most 15 minutes) through the editor, for an extension the person allowed: the
  provider renews on demand. So someone in control of the remote machine (who can change the extension there) can
  collect fresh access tokens for as long as the window stays connected. Disconnecting or closing the window, or
  signing out, ends that.
- The sign-in and the renewals leave from your own machine, not from the remote one. A Valystrum that only the remote
  network can reach (a private address) cannot be used from a remote window. This is the one case that got worse.
- In a browser editor the sign-in part cannot run (it needs a loopback listener and has no browser entry), so the main
  extension says sign-in is not available there.
- Sign in once more after the update from 0.1.1: secret storage is per extension, so the new part cannot read the old
  session. The main extension ends the old one on its server and deletes it, with its client registration, on its
  first start.

## What remains

- Both packages are released together under one version (`scripts/release-info.ts` refuses a tag otherwise), but the
  editor does not hold them to the same version on a person's machine: an older sign-in part beside a newer main
  extension works as long as the provider id and the three commands keep their shape, which they must.
- Another installed extension can run the sign-in part's commands: start a sign-in to the address in the settings (the
  browser asks the person to approve it), sign the person out, or ask for a renewal, which happens only for the token
  the sign-in part holds now. It cannot get a token from them.
- The lock file holds the id of the run that made it, and is deleted only by moving it aside and looking at it: a
  holder deletes only its own lock, and a stale lock is taken over by one window at a time and only while it is still
  the stale lock that window looked at. Two windows can still both hold the lock when a holder that stalled past the
  stale age (30 seconds without a heartbeat) wakes and releases in the instant a waiter moves its lock aside; the
  platform then sees a refresh token used twice and ends the sign-in.
- The editor's consent dialog cannot be passed in an automated test (a test run refuses every dialog and keeps the
  editor's storage in memory); the host tests check that the editor refuses the session before consent, and the dialog
  itself is on the manual checklist.

## What the tests cover

- Unit tests (node --test): `test/unit/hand-out.test.ts` (the hand-out answers only for the configured address, never
  carries a refresh token, renews after a refusal of the token it holds and answers no token, ends the old session) and
  `test/unit/lock.test.ts` (one renewal at a time, a stale lock taken over, a live holder kept, a stalled holder leaves
  the lock of the window that took over, windows that find one stale lock at once go in one at a time, two session
  managers over one store and one lock send one renewal).
- Host tests (`@vscode/test-electron`): both parts load in one local window. They cover the wiring, that only the
  sign-in part keeps the session, that the main extension's own secret storage stays empty, that the editor refuses the
  session to an extension not yet allowed, and sign-in and sign-out through the sign-in part. They **cannot** cover a
  real remote boundary: test-electron starts no container, SSH host or WSL, and no browser.
- By hand before a release: [remote-windows-checklist.md](remote-windows-checklist.md).

# Remote windows: the checks by hand before a release

The host tests run both parts in one local window. A real remote boundary, the editor's consent dialog and an update
from a published version cannot be tested there, so a person checks them before each release that changes the sign-in
part or the way the two parts talk. Use the two `.vsix` files of the release candidate
(`npm run package`, then `dist-vsix/`) and a Valystrum where you can see and end editor connections
(**Settings**, **Editor extension**).

Write the editor version, the operating system and the result of each step in the pull request or the release notes.

## 1. Update from 0.1.1, with a fresh sign-in

1. In a local window, install 0.1.1 and sign in. Note the connection under **Settings**, **Editor extension**.
2. Install `valystrum-sign-in.vsix`, then `valystrum.vsix`, and reload.
3. Expected: the extension shows signed out; the connection of step 1 is gone from Valystrum (it was ended on the
   server); the Accounts menu shows no Valystrum account.
4. Sign in. Expected: the browser opens on the approval page; after Allow, the editor asks whether the extension
   "Valystrum" may use the sign-in. Choose **Allow**. Findings appear, and Accounts lists the Valystrum account.

## 2. The consent dialog

1. Sign out, then sign in again and choose **Cancel** in the editor's dialog. Expected: a warning that nothing is read;
   no findings; the account is still under Accounts.
2. Sign in again and choose **Allow**. Expected: findings appear.
3. Under Accounts, Valystrum, **Manage trusted extensions**: take Valystrum off. Expected: from its next read the
   extension shows signed out and reads nothing until you sign in and allow again.

## 3. Sign-out from the Accounts menu

1. Signed in, choose Accounts, Valystrum, **Sign out**. Expected: the extension shows signed out, the offline copies
   are dropped, and the connection is gone from Valystrum.

## 4. A local window beside a remote one

1. Open a local window and a remote window (any of the kinds below) on the same machine, both on a folder with a
   repository Valystrum knows. Sign in once.
2. Expected: both windows show findings without a second sign-in.
3. Leave both open for more than 15 minutes, then save a file in each within a few seconds. Expected: both keep
   working; the connection is still there in Valystrum (no "refresh token used twice" sign-out).
4. Sign out in one window. Expected: the other shows signed out within a moment.

## 5. Dev Container, Remote SSH and WSL

For each kind (Dev Containers on your own machine, a Remote SSH host, WSL):

1. Open the remote window. Expected: in the Extensions view, Valystrum is installed on the remote side and Valystrum
   Sign-in on the local side ("Local - Installed").
2. Sign in from the remote window (the Valystrum view or the command palette). Expected: your local browser opens; no
   port forwarding is asked for; findings appear.
3. On the remote machine, check that no refresh token is there:
   - `grep -r "vsir_" ~/.vscode-server ~/.vscode-remote /tmp 2>/dev/null` finds nothing;
   - the remote extension host's memory holds no `vsir_` (for example with `gcore` on its process and `grep -c vsir_`
     on the dump, where the tools are installed; delete the dump afterwards).
4. Leave the window for more than 15 minutes, then save a file. Expected: the check runs. Where the server's access
   log can be read, the renewal (`POST /api/oauth/token`) came from your own machine's address, not the remote one.
5. Sign out from the remote window. Expected: signed out in every window, and the connection is gone from Valystrum.

## 6. A Valystrum only the remote network can reach

Only where such a setup exists: set `valystrum.serverUrl` to an address the remote machine can reach and your own
machine cannot. Expected: the sign-in fails and says so; nothing is sent from the remote machine.
This is the known limit of the design.

## 7. A browser editor

Open a repository in Codespaces in the browser with the extension installed. Expected: Sign in says the sign-in part
cannot run in this editor; nothing is sent. In vscode.dev the extension does not start at all (it has no browser
entry).

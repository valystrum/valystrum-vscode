# What the extension sends and what is kept

This page says what leaves your machine when you use Valystrum for VS Code, what Valystrum keeps of it, what is kept on your machine, and what is refused unread. It follows the help centre article [What the editor extension sends and what is kept](https://help.valystrum.io/developers/what-the-extension-sends-and-stores/); where the two differ, the article is the platform's word and this page is about the extension.

> **Note**
> The editor extension is in beta: it may change, a check of a saved file answers in about 15 seconds, and what a check finds is shown in the editor and is not a record in Valystrum. A saved file is checked in memory and is not stored.

## What the extension sends

Only to your Valystrum (the address in `valystrum.serverUrl`), only after you have signed in, and never from a workspace you have not trusted.

| What | Why | Kept by Valystrum? |
|---|---|---|
| The name of the repository and branch that is open | To read the findings Valystrum already holds for it | No |
| The files a person saves: at most five at a time, each at most 512,000 bytes | To check them against the same rules your pipeline's scan uses | No |
| The names and versions of the packages in a manifest | To say which are vulnerable. No code is sent for this | No |

Every request also carries the contract version it speaks (`Valystrum-Ide-Contract: 1`), the name and version of the extension (`Valystrum-Ide-Client: valystrum-vscode/<version>`) and your access token. Signing in sends the name the editor is registered under ("Valystrum for VS Code") and the usual OAuth exchange; nothing about your machine.

Which files go, and when:

- A file you **save**, after a pause of about a second and a half, and only if its language has rules, it is not empty, binary, generated or over 512,000 bytes, git does not ignore it, and it is not in an excluded folder.
- **Valystrum: Scan this file** sends the open file as it is in the editor now, saved or not. **Valystrum: Scan changed files** sends the files git says changed, at most 25, five to a request.
- Package names and versions are read from a manifest or lock file when you open it or save it. The answer is remembered in memory for six hours.

The repository name is taken from the folder's git remote and tried in the spellings the platform may know it by (for example `owner/repo`, or for Azure DevOps `project/repo`). The branch is the checked-out branch.

## What happens to a saved file

A saved file is held in memory while it is checked, and then it is gone. No file or file name is stored or written to a log. The check writes no scan and no finding in Valystrum: your pipeline's scan stays the record, and a finding appears in Valystrum only when the pipeline finds it.

A file the scanner cannot read to the end, for example because of a syntax error, is shown as not checked, never as clean.

## What is refused unread

A file that is a secret by its name is not read by the extension and is not sent. Valystrum refuses it as well, so the rule holds twice:

- environment files such as `.env`, `.env.production`, `prod.env` and `.envrc` (example files such as `.env.example` are checked);
- keys and certificates, for example `.pem`, `.key`, `.p12`, `.pfx` and SSH private keys;
- credential files such as `.npmrc`, `.netrc` and `.git-credentials`, a kubeconfig and a cloud service account's key file;
- Terraform variable files and Terraform state.

When a check finds a secret inside an ordinary file, the answer names the rule, the kind of secret and the line. The secret's value is never in an answer.

## What Valystrum keeps

- Who connected an editor, and when. Each connection and disconnection is in the audit log, and every owner and admin is emailed when someone connects.
- Two counts: how many files were checked and how many findings were shown, per person, repository and day, for 400 days. Never a file's name or content.

You can see and end every connection under **Settings**, **Editor extension** in Valystrum. See [See and end editor connections](https://help.valystrum.io/developers/see-and-end-editor-connections/).

## What the extension keeps on your machine

| What | Where | Notes |
|---|---|---|
| The access and refresh tokens | The editor's secret storage (the operating system's keychain) | Never in a setting, a file or a log. **Sign out** ends the connection on the server and deletes them. |
| The editor's registration with Valystrum (a client id) | The editor's global state | Not a secret. Registering again is harmless. |
| The last findings read for a repository | The editor's workspace storage | So findings stay visible when Valystrum cannot be reached, with the time they were read. Stored **without** the finding's message and fix text, so no line of code that a message quotes is kept. Kept for the repository and branch they were read for, and dropped when you sign out. |
| A note that the beta wording was shown | The editor's global state | |

There is no telemetry, and the extension writes no log that holds a token or a file's content.

## Who the extension reads as

A connected editor reads your organisation as the person who connected it: read-only, and only what that person can read. It cannot change anything in Valystrum. A connection needs the person's own approval in Valystrum and an account with a second factor, and it reads only the organisation it was approved for. Access tokens last 15 minutes and are renewed in the background; a connection ends after 30 days without use and after 90 days at most.

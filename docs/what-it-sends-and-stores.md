# What the extension sends and what is kept

This page says what leaves your machine when you use Valystrum for VS Code, what Valystrum keeps of it, what is kept on your machine, and what is refused unread. It follows the help centre article [What the editor extension sends and what is kept](https://help.valystrum.io/developers/what-the-extension-sends-and-stores/); where the two differ, the article is the platform's word and this page is about the extension.

> **Note**
> The editor extension is in beta: it may change, a check of a saved file answers in about 15 seconds, and what a check finds is shown in the editor and is not a record in Valystrum. A saved file is checked in memory and is not stored.

## What the extension sends

Only to your Valystrum (the address in `valystrum.serverUrl`), only after you have signed in, and never from a workspace you have not trusted.

| What | Why | Kept by Valystrum? |
|---|---|---|
| The repository that is open, by the address of its git remote (without a user name or password), and the branch | To find the repository in your organisation and read the findings Valystrum already holds for it | No |
| The files a person saves: at most five at a time, each at most 512,000 bytes | To check them against the same rules your pipeline's scan uses | No |
| The names and versions of the packages in a manifest | To say which are vulnerable. No code is sent for this | No |
| A request to close a finding: the finding, whether it is a false positive or an accepted risk, and the person's reason in their own words | To ask an assessor to decide it | Yes: it is a request in Valystrum that the assessors see, and it is in the audit log |
| A note that a finding or its advice is wrong (extension 0.4.0): the name of the rule, one of four reasons (not a real problem, the advice is wrong, the advice is unclear, other), an optional note of at most 280 characters and the extension's version | So Valystrum can correct its rules and advice. A note that looks like it holds a secret, such as a key or a token, is refused and nothing of it is kept | Yes, for 400 days (see below). Never code or a file name |
| One file a person asks to check after a fix (**Check the fix**, extension 0.4.0), as it is in the editor, saved or not | To say whether the same rule still fires there | No |
| The files an AI agent in the editor asks to check (extension 0.4.0), at most five at a time, named by their path | To say what they hold and whether the pull request would pass | No |

Explain (an AI provider's explanation of a finding) sends the finding's id and the repository's git remote (without a user name or password), exactly one of the two ways to name the repository and nothing else: the request has no field for code or text, and it is at most 4 kB. Valystrum builds the prompt for your organisation's AI provider from what it already holds about the finding: the rule, the severity, the path and line, the title and description, and the controls it counts against. It sends no code, and for a secret only its kind and place. Explain appears only when your organisation's plan has the AI features for findings and an owner has set up an AI provider. The extension keeps no explanation. Valystrum keeps an explanation's call in your organisation's AI call log (the text only for 30 days and only for owners), a copy of the answer for 24 hours, and an audit line without the text; see the help centre.

How to fix (Valystrum's advice for a finding's rule) sends the rule id alone, as `GET /api/ide/advice?rule=<ruleId>`: no repository, no file, no code. It is in the query string, which proxies and edges log. It is sent when you open the panel, and only when your session lists `advice`. The answer is kept in memory per rule until you refresh or sign out.

The version quick fix sends nothing: it edits your manifest from the answer of the package check you already have.

Will my PR pass? reads the repository's gate rule with its git remote alone, as `GET /api/ide/gate?remote=<remote>` (exactly one of `remote` or `repo`, nothing else), and only when your session lists `gate`. The answer is the rule (which severities block, where the rule comes from, block or report) and whether a pipeline is connected; it is kept in memory. Which files and lines your branch changed is worked out on your machine, through the editor's git, and sent nowhere. The verdict is worked out on your machine from the findings the editor already holds.

Not a problem here sends nothing: it writes a comment in your file, with your reason, which you save and commit. Asking an assessor to close the finding as well is a separate request to close a finding (in the table above), made only when you say yes.

Fix with my assistant sends nothing to Valystrum. It hands a prompt to the chat assistant you pick in the editor, on your machine, or copies it: the finding (rule, title, severity, file and line, CWE), the advice Valystrum gave for the rule, and at most 40 lines of the file around the finding. Those lines come only from the saved file as the last check read it, so the secrets that check found are known for exactly that text; the lines stop before any line where Valystrum found a secret (over its whole span) or that looks like one (a key or certificate block to its end, a token, a password set in the code or passed to a database or login call), and when such a line is one of the finding's own there is no code at all. There is no code (and no rule's message, which can quote code) for a secret, a file with unsaved changes, a file not checked as it is saved now, a link, or a file the extension would not send. **What that assistant does with the prompt is up to the assistant, not this extension**: where it sends it, what it keeps and what it changes. The editor's own chat gets the prompt in its input for you to send; another chat extension is opened with the prompt on the clipboard.

The AI inventory and the cryptography inventory are read with the repository's git remote alone and nothing is sent with it. The controls table (which control of your organisation each kind of finding relates to) is read with nothing but your token, as `GET /api/ide/controls`, only when your session lists `controls`; it is kept in memory.

This finding or its advice is wrong sends `POST /api/ide/feedback` with the finding's rule id, the reason you pick and, only if you write one, your note of at most 280 characters: no repository, no file, no line, no code. The extension's version is in the request's header, as with every request. Valystrum refuses a note that looks like it holds a secret, and the extension offers your text again to take it out. It is offered only when your session lists `feedback`.

Check the fix sends the finding's file as it is in the editor now, saved or not, once, as Scan this file does, and by the same rules: a file a save would not send is not sent. It writes nothing in Valystrum and closes nothing.

The agent tool (`valystrum_check_changes`) takes paths from the AI agent that calls it, never code, and sends those files as a save sends them: the text saved on disk (never what is typed and not saved), at most five, and never a file outside the workspace or one a save would not send, including one named through a link, by a short name or in another letter case. An answer that arrives after you signed out or changed account is dropped. Its answer (each file's findings and the verdict) goes to the agent, and what the agent does with it is up to that agent. It is registered only in a workspace you trust.

Every request also carries the contract version it speaks (`Valystrum-Ide-Contract: 1`), the name and version of the extension (`Valystrum-Ide-Client: valystrum-vscode/<version>`) and your access token. Signing in sends the name the editor is registered under ("Editor extension", with the editor's name when it is a known one, for example "Editor extension (VS Code)": Valystrum does not allow another program to register under its own name) and the usual OAuth exchange; nothing about your machine. Valystrum's approval page says "Unverified application" for it, because the address the answer goes to is a program on your own computer; that is expected.

Which files go, and when:

- A file you **save**, after a pause of about a second and a half, and only if its language has rules (by its name; a file without an extension only when its first line is a `#!` line naming `php`: to tell, the extension reads at most the file's first 256 bytes, never through a link, and leaves any other such file unread), it is not empty, binary, generated or over 512,000 bytes, git does not ignore it, it is not in an excluded folder, its path is its own (not reached through a link or junction inside the repository, a Windows short name or another letter case), and it is not in another git repository inside this one (a clone or a submodule in a subfolder). When the editor's git has not opened the repository (a subfolder of it is open, or git is missing or switched off), git cannot say whether it ignores the file, so nothing is sent and the side panel says why.
- **Valystrum: Scan this file** and **Check the fix** send the open file as it is in the editor now, saved or not. **Valystrum: Scan changed files** sends the files git says changed and the files your branch changed against the default branch, at most 25, five to a request, each as saved on disk, and not a file already checked as it is now.
- The **agent tool** sends the files an AI agent names by path, at most five, each as saved on disk, only when the rules for a saved file above allow it and the file is in a folder of the workspace. One check runs at a time, at most six in ten minutes.
- Package names and versions are read from a manifest or lock file when you open it or save it, and sent only for one inside a git repository of a folder you have open, not in an excluded folder, not of another git repository inside it (a clone or a submodule), and not for a remote that carries a password or token. For a `^` or `~` range in `package.json`, the installed version of that dependency is read from the `package-lock.json` beside it. The answer is remembered in memory for six hours.

The repository is found by the folder's git remote, sent as `remote=` (an https or ssh address, any provider); Valystrum works out the repository in your organisation. **The user name and password of the remote never leave your machine**: the extension sends `https://host/path` and nothing else (no user name, no port, no query). The address travels in a query string, which proxies and edges log, so this is done before anything is sent. A remote that carries a password or a token in its address is not sent at all: the extension says so in the side panel and reads nothing for that folder until you take the credentials out of the remote (`git remote set-url origin https://host/owner/repo.git`). The branch is the checked-out branch.

## What happens to a saved file

A saved file is held in memory while it is checked, and then it is gone. No file or file name is stored or written to a log. The check writes no scan and no finding in Valystrum: your pipeline's scan stays the record, and a finding appears in Valystrum only when the pipeline finds it.

A file the scanner cannot read to the end, for example because of a syntax error, is shown as not checked, never as clean.

## What is refused unread

A file that is a secret by its name is not read by the extension, and is not sent. That holds for everything the extension does on your machine too: it does not read such a file (or its text in git) to work out the changed lines, for the verdict, or for a prompt; every finding in it is shown. Valystrum refuses it as well, so the rule holds twice:

- environment files such as `.env`, `.env.production`, `prod.env` and `.envrc` (example files such as `.env.example` are checked);
- keys and certificates, for example `.pem`, `.key`, `.p12`, `.pfx` and SSH private keys;
- credential files such as `.npmrc`, `.netrc` and `.git-credentials`, a kubeconfig and a cloud service account's key file;
- Terraform variable files and Terraform state;
- PHP configuration that holds the database password, `wp-config.php` and Magento's `app/etc/env.php`, and `credentials`, `secret` and `secrets` files as `.php`, `.phtml` or `.tpl`, and a kubeconfig or an environment file kept as a `.tpl` template (such as `.env.tpl`). Valystrum refuses these from the editor from platform v0.63.0; the extension does not send them to any version. Your pipeline still scans them in CI.

When a check finds a secret inside an ordinary file, the answer names the rule, the kind of secret and the line. The secret's value is never in an answer.

## What Valystrum keeps

- Who connected an editor, and when. Each connection and disconnection is in the audit log, and every owner and admin is emailed when someone connects.
- Two counts: how many files were checked and how many findings were shown, per person, repository and day, for 400 days. Never a file's name or content.
- Notes that a finding or its advice is wrong: the rule, the reason, the note, the extension's version, your organisation and the person who sent it, for 400 days. The person is kept only so that their notes can be erased with them and to hold the daily limit of 30; nobody is shown who sent a note.

You can see and end every connection under **Settings**, **Editor extension** in Valystrum. See [See and end editor connections](https://help.valystrum.io/developers/see-and-end-editor-connections/).

## What the extension keeps on your machine

| What | Where | Notes |
|---|---|---|
| The access and refresh tokens | The secret storage of Valystrum Sign-in (the operating system's keychain), always on your own machine | Never in a setting, a file or a log. Renewals are made from your own machine, under one lock that every window on it shares. **Sign out** ends the connection on the server and deletes them. The extension that reads your workspace, which in a remote window runs on the remote machine, gets the access token only (15 minutes) through the editor's authentication API, holds it in memory, and asks Valystrum Sign-in to renew it; it never gets the refresh token or the renewal lock. While a remote window is connected it can get a fresh access token whenever it asks, so whoever controls the remote machine can use the connection until the window is closed or disconnected, or you sign out. |
| The editor's registration with Valystrum (a client id) | Valystrum Sign-in's global state, on your own machine | Not a secret. Registering again is harmless. |
| The last findings read for a repository | The editor's workspace storage | So findings stay visible when Valystrum cannot be reached, with the time they were read. Stored **without** the finding's message and fix text, so no line of code that a message quotes is kept. What is kept: each finding's rule, title, severity, file, lines and columns, and its register row (number, status, the reason and review date of a decision, deadline, link); each secret's kind, file and line; the asset and its attack paths, the controls, the last CI scan's branch and commit; and up to 500 of the repository's packages with their advisories and licence verdicts, which the bill of materials view shows. Kept with the remote (no user name or password) and the branch they were read for, and with the sign-in they were read under, so they are never shown to another account or organisation. Dropped when you sign out, for every folder of the workspace. A copy made by 0.1.1 is not shown: after the update you sign in once more, and the first read makes a new one. |
| A note that the beta wording was shown | The editor's global state | |

Your requests to close findings, an explanation, the advice for a rule, the gate rule, the controls table, the AI and cryptography inventories and the organisation's name are read from Valystrum when needed and are kept in memory only. The files and lines your branch changed, and a fingerprint of each changed file's text (to tell whether it is still the text that was checked), are worked out from git and kept in memory only. There is no telemetry, and the extension writes no log that holds a token or a file's content.

## Who the extension reads as

A connected editor reads your organisation as the person who connected it: only what that person can read. It can change two things in Valystrum: it can send a request to close a finding, as the person could from the finding's page, and it can send a note that a finding or its advice is wrong. It can never decide, approve, reject or withdraw a request, close a finding or change anything else. A connection needs the person's own approval in Valystrum and an account with a second factor, and it reads only the organisation it was approved for. Access tokens last 15 minutes and are renewed in the background; a connection ends after 30 days without use and after 90 days at most.

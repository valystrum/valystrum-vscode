# Security

## Reporting a vulnerability

Please report a vulnerability in this extension, or in the Valystrum platform it calls, by email to
[security@valystrum.com](mailto:security@valystrum.com), the contact Valystrum's
[security.txt](https://app.valystrum.io/.well-known/security.txt) names. Write in English or Dutch. Do not open a
public issue, pull request or discussion for it.

Say which version you use, what you found, and how to reproduce it. A fix ships as a new
release, listed in [CHANGELOG.md](CHANGELOG.md).

## What the extension is built not to do

- It does nothing in a workspace that is not trusted.
- It sends source code only to your Valystrum's check endpoint, only for a file you saved, asked it to scan or asked it to check after a fix, or one an AI agent in the editor named by path (as a save would send it), and never a file that is a secret by its name.
- It never sends a user name or password from a git remote's address, and sends nothing at all for a remote that carries a password or token.
- It never decides anything in Valystrum. It can send two things: a request to close a finding with the person's reason, which an assessor decides in Valystrum, and a note that a finding or its advice is wrong (the rule, a reason and at most 280 characters of the person's words, never code or a file name). It shows an AI provider's explanation as plain text only: no markup, no link, no script.
- It keeps its tokens only in the secret storage of Valystrum Sign-in, the part that runs on your own machine, and never writes a token or a file's content to a log. The part that reads your workspace, which in a remote window runs on the remote machine, gets access tokens only (each valid at most 15 minutes), through the editor's authentication API after you allowed it; never the refresh token or the renewal lock. While a remote window is connected, that part can get a fresh access token whenever it asks, so whoever controls the remote machine can use your connection until the window is closed or disconnected, or you sign out. Valystrum Sign-in's commands answer no token. Another installed extension can run them, so it can start a sign-in to the address in your settings (your browser asks you to approve it) or sign you out, and nothing more.
- It runs no program, executes no shell command and evaluates no code. It reads git (the changed files and lines, the merge base with the default branch, a file's text at the commit Valystrum's last CI scan names) only through the editor's own git extension. It hands git only the merge base git gave it, a commit id from Valystrum's answer used only when it is exactly 40 or 64 hexadecimal characters, or a branch name it checked (the default branch, which also comes from Valystrum's answer): never a range, a ref expression or an option. Its address setting cannot be set by a workspace, so a repository cannot point it at another server.
- **Fix with my assistant** hands a prompt (the finding, its rule, the advice and at most 40 lines around the finding) to the chat assistant you choose, on your machine, or copies it. Valystrum gets nothing for it. The extension does not control what that assistant does with the prompt: where it sends it, what it keeps, or what it changes in your code. The prompt's code comes only from the saved text the last check read, and stops before any line where Valystrum found a secret (over its whole span) or that looks like one (a key or certificate block, a token, a password set in the code); when such a line is the finding's own, there is no code. There is no code at all from a file with unsaved changes, a file not checked as it is saved now, a link, or a file the extension would not send (a secrets file by its name, an ignored or excluded file, one of another repository inside this one).
- The How to fix panel can run only the extension's own commands, its Fix with my assistant button and, where your Valystrum offers it, its "This finding or its advice is wrong" link, with arguments the extension writes; it runs no script, and the server's text in it is escaped.
- The agent tool (`valystrum_check_changes`) takes paths from an AI agent in the editor, never code, and sends a file only as a save would: the text saved on disk, never a file outside the workspace, a secrets file by its name, a file git ignores or one the extension would not send. No way of sending a file (save, Scan this file, Scan changed files, Check the fix, the agent tool) follows a link or junction inside the repository, a Windows short name or another letter case: the file's real path must be the path that was checked. It is registered only in a trusted workspace, runs one check at a time and at most six in ten minutes, and answers "not checked", never pass, when Valystrum is busy. What the agent does with the answer is up to that agent.
- **Not a problem here** edits one file only, the finding's own (it opens that file itself, in the editor, when it is not open), after you typed a reason; the edit is not saved, and is yours to save and commit. It writes nothing where it cannot tell safely that the comment lands on the finding's line and outside a string. The reason is written on one line and cannot close the comment. A secret is never silenced from the editor.
- A repository's settings cannot change the changed-lines filter: it is read from your user settings only, so a repository cannot hide findings you show.
- It collects no telemetry.

A report that shows one of these does not hold is a vulnerability.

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
- It sends source code only to your Valystrum's check endpoint, only for a file you saved or asked it to scan, and never a file that is a secret by its name.
- It keeps its tokens only in the editor's secret storage, and never writes a token or a file's content to a log.
- It runs no program, executes no shell command and evaluates no code. Its address setting cannot be set by a workspace, so a repository cannot point it at another server.
- It collects no telemetry.

A report that shows one of these does not hold is a vulnerability.

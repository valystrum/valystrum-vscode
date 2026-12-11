# Changelog

Versions follow [SemVer](https://semver.org). A version with an odd minor number (0.1.x, 0.3.x) is published as a
pre-release, one with an even minor number as a release.

## 0.1.0 (not released)

The first version, in beta. Not published yet.

- Sign in from the editor through the browser (OAuth with PKCE and a loopback redirect), and sign out, which ends the connection on the server.
- Finds the repository from the git remote and reads its findings from Valystrum, with an offline copy stored without code.
- Findings as editor problems, with a hover that carries what Valystrum knows: asset, internet exposure, attack paths, control, deadline, status.
- A saved file is checked in memory when you save it; Scan this file and Scan changed files.
- Vulnerable packages underlined in manifests and lock files, from names and versions only.
- Side panel by severity, status bar, settings (scan on save, lowest severity, excluded folders, package checks).
- One click registers Valystrum's MCP server in the editor's AI assistant, where the editor supports it.
- The bill of materials view is registered and hidden until the platform offers it.

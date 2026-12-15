# Valystrum Sign-in

The part of the [Valystrum extension](https://marketplace.visualstudio.com/items?itemName=valystrum.valystrum) that always runs on your own machine. It is installed with Valystrum; you do not need to install it yourself.

It signs you in to Valystrum in your own browser, keeps the long-lived refresh token in your own machine's secret storage (the operating system's keychain), renews the access token, and ends the connection on the server when you sign out. The Valystrum extension, which runs where your workspace is, gets a session that carries the access token only (valid 15 minutes), through the editor's own authentication API. In a remote window (Dev Containers, Remote SSH, WSL) only that access token reaches the remote machine; the refresh token and its renewals stay on your machine.

The editor asks you once whether the Valystrum extension may use this sign-in. You see and end the connection under **Accounts** in the editor, or under **Settings**, **Editor extension** in Valystrum.

It does not run in a browser editor (vscode.dev, Codespaces in the browser). See [remote windows](https://github.com/valystrum/valystrum-vscode/blob/main/docs/remote-windows.md) and [what the extension sends and stores](https://github.com/valystrum/valystrum-vscode/blob/main/docs/what-it-sends-and-stores.md).

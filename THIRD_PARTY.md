# Third-party software

The extension bundles no third-party code and has no runtime dependencies: `dist/extension.js` is built from this repository's own source. What follows are the tools used to build, test and package it. They are development tools only; none of them is part of the package.

Each is pinned to an exact version in `package.json`, and `package-lock.json` is committed. Licences were checked when the version was chosen: MIT, Apache-2.0 or BSD only for what is listed directly.

| Tool | Version | Licence | Used for |
|---|---|---|---|
| typescript | 6.0.3 | Apache-2.0 | Type checking, and the compiler of the editor's types |
| esbuild | 0.28.2 | MIT | Bundling the extension into one file |
| @types/vscode | 1.101.0 | MIT | Types of the editor's API (the oldest supported version) |
| @types/node | 22.20.8 | MIT | Types of Node |
| eslint | 10.16.0 | MIT | Lint |
| @eslint/js | 10.0.1 | MIT | Lint rules |
| typescript-eslint | 8.75.0 | MIT | Lint rules for TypeScript |
| @vscode/test-electron | 3.1.0 | MIT | Starting a real VS Code for the extension host tests |
| @vscode/vsce | 4.1.1 | MIT | Packaging the `.vsix` |

## The icon

`media/icon.png` is drawn by `scripts/make-icon.mjs`, which uses nothing but Node's own `zlib`, from Valystrum's own mark (the "V" of two strokes on the dark tile of the app icon). The mark is Valystrum's, not a third party's.

## Used only in the publish workflow

| Tool | Version | Licence | Used for |
|---|---|---|---|
| ovsx | 1.5.0 | EPL-2.0 | Publishing to Open VSX (a locked dev dependency, run only in the approved publish job, never bundled) |

## Transitive packages

The tools above bring packages of their own, all used at development time only. Almost all are MIT, ISC, BSD, Apache-2.0, BlueOak-1.0.0 or 0BSD. These are not, and are listed so that nobody is surprised; none is shipped:

| Package | Licence | Brought by |
|---|---|---|
| @vscode/vsce-sign and its platform package | "See licence in LICENSE.txt" (Microsoft) | @vscode/vsce |
| binaryextensions, editions, istextorbinary, textextensions, version-range | Artistic-2.0 | @vscode/vsce |
| jszip | MIT or GPL-3.0-or-later (used under MIT) | @vscode/vsce |
| pako | MIT and Zlib | @vscode/vsce |

To list every licence again: read `license` in each `node_modules/*/package.json`.

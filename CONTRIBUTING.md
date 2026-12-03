# Contributing

Thank you for helping to improve PixelWhy. Bug reports, ideas, documentation fixes and code are all welcome.

## Set up

You need Node.js 22 or later, Git, and Chrome, Edge or Chromium for the browser tests.

```bash
git clone https://github.com/RadwanAlmsora/pixelwhy.git
cd pixelwhy
npm install
npm run compile
```

Press **F5** in VS Code to start an Extension Development Host with PixelWhy loaded. Open `examples/demo-site` (after running
`git init && git add . && git commit -m "Initial"` in a copy of it) and edit `styles.css` to try the extension.

## Everyday commands

| Command | What it does |
| --- | --- |
| `npm run compile` | Bundles the extension and the MCP server into `dist/`. |
| `npm run watch` | Rebuilds on every change. |
| `npm run typecheck` | Type-checks the whole project. |
| `npm test` | Unit tests (fast, no browser). |
| `npm run test:e2e` | End-to-end tests: real Git repositories, a real browser, a real dev server and a mocked VS Code API. |
| `npm run assets` | Regenerates the README images and the icon from a real scan of the demo site. |
| `npx vsce package` | Builds the `.vsix` file. |

## How the code is organised

- `src/core/` is the engine. It has no dependency on VS Code, so it is also used by the MCP server and by the tests.
- `src/vscode/` and `src/extension.ts` connect the engine to VS Code: commands, tree, report panel, chat tool.
- `src/mcp/` is the Model Context Protocol server.
- `media/` holds the report webview (`report.js`, `report.css`), icons and walkthrough pages.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the main ideas and the safety rules the code must keep.

## Before you open a pull request

1. Run `npm run typecheck`, `npm test` and `npm run test:e2e`.
2. Add or update tests for what you changed. A bug fix should come with a test that fails without it.
3. Keep changes focused, and explain the reason for them in the description.
4. Update `CHANGELOG.md` for user-visible changes.

By contributing you agree that your work is released under the [MIT license](LICENSE).

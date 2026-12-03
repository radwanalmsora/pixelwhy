# Privacy Policy

**PixelWhy: Visual Change Debugger**  
Effective date: December 1, 2026

PixelWhy is built to work entirely on your computer. This policy explains what the extension does with your data, which is: nothing leaves your machine unless you choose to send it somewhere.

## Summary

- PixelWhy has **no telemetry, no analytics, no accounts and no servers**. The author does not receive any information about you or your projects.
- The extension itself makes **no network requests**.
- Screenshots and reports are stored **inside your project**, in a folder you can delete at any time.
- Information reaches an AI agent only if **you connect one** and it calls PixelWhy.

## What PixelWhy reads

To compare your app before and after a change, PixelWhy reads:

- Your Git repository: the base commit (by default `HEAD`), the list of changed files, and the contents of the changed files.
- Files your app needs to run that are not tracked by Git, such as `.env` files, only if they are listed in the `pixelwhy.copyFiles` setting.
- An optional Playwright storage state file (cookies and local storage) if you set `pixelwhy.storageState`, for pages behind a login. It is read locally and never modified or transmitted.
- Your VS Code settings under `pixelwhy.*`, and the same keys from `.vscode/settings.json` when the MCP server is used.

PixelWhy never modifies your working files on its own. The only action that writes to them is **Revert these lines**, which you confirm first and which can be undone with your editor's Undo.

## What PixelWhy stores, and where

| Data | Location | Retention |
| --- | --- | --- |
| Screenshots of your app's pages (before, after and highlighted) and `report.json` with routes, changed areas and causes | `<project>/.pixelwhy/reports/` | The five newest reports are kept; older ones are deleted automatically. Delete the folder at any time. |
| A temporary copy of the base commit, used to run the "before" version of your app. It can include copies of the `.env` files you listed in `pixelwhy.copyFiles`. | `<project>/.pixelwhy/work/` | Deleted when the scan session ends, when you run **Stop Server and Clean Up**, or at the next scan if a crash left it behind. |
| A temporary Git index file used to create the copy without touching your own index | Your operating system's temp folder | Deleted immediately after the copy is created. |
| Fingerprints (SHA-1 hashes) of areas you marked as intended | VS Code workspace storage | Until you clear it or remove the workspace. |
| `pixelwhy-mcp.js`, a one-line launcher script, written only if you run **Connect an AI Agent** | The extension's global storage folder | Until you uninstall the extension. |

The `.pixelwhy` folder contains its own `.gitignore`, so its contents are never committed by accident.

Screenshots can contain whatever your app displays, including personal or confidential data. Use development or test data where possible, and treat `.pixelwhy/reports` like any other build output.

## Network activity

- **PixelWhy** does not contact the author or any third party.
- **Your app** runs locally in a headless browser started by PixelWhy, so it loads whatever your pages normally load (APIs, fonts, scripts, analytics). PixelWhy does not add, remove or block these requests, other than disabling service workers. If your app talks to production services, use a development configuration.
- **Dependencies:** installing or updating the extension downloads it from the marketplace you use. That is governed by that marketplace's policy.

## AI agents and sharing

PixelWhy gives information to an AI tool only when you ask it to:

- **Copy prompt** puts text on your clipboard. **Ask in chat** opens VS Code chat with the same text. The text contains the page, the changed area, file names, changed lines and the paths of local screenshots.
- **`#pixelwhy` in VS Code chat** and the **MCP server** return a text report (file names, line numbers, diffs, local screenshot paths) to the agent that called them. The MCP server can also return small before and after close-ups as images.

Once an agent has this information, its provider's privacy policy applies. If you do not want to share it, do not connect an agent.

## Children

PixelWhy is a developer tool and is not directed at children.

## Security

PixelWhy is designed to limit what it can touch: it runs your app from a disposable copy, deletes it without following links, refuses to write outside it, serves nothing hidden from its built-in static server, and does not run in untrusted workspaces. See [SECURITY.md](SECURITY.md) for details and how to report a vulnerability.

## Changes to this policy

If the extension's data handling changes, this policy will be updated and the change will be listed in [CHANGELOG.md](CHANGELOG.md). The effective date above shows the latest revision.

## Contact

Questions about privacy can be raised by opening an issue at <https://github.com/RadwanAlmsora/pixelwhy/issues>.

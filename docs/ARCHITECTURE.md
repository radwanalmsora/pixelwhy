# Architecture

PixelWhy answers one question: *which of my edits changed this part of the page?* This document explains how, and the rules
the code must keep so that it stays safe.

## Overview

```
 your project (read only)                      .pixelwhy/ (ignored by Git)
 ┌──────────────────────┐                      ┌──────────────────────────────────────────┐
 │ working copy         │──── changes ───────► │ work/<id>/   shadow copy of the base     │
 │ base commit (HEAD)   │──── materialize ───► │              commit, app runs from here  │
 └──────────────────────┘                      │ reports/<id>/ screenshots + report.json  │
                                               └──────────────────────────────────────────┘
                                                      ▲ dev server / static server
                                                      │ headless Chromium (Playwright)
```

| Folder | Role |
| --- | --- |
| `src/core/` | The engine. No dependency on VS Code. Used by the extension, the MCP server, the tests and the asset script. |
| `src/vscode/`, `src/extension.ts` | Commands, sidebar tree, report panel, chat tool, automatic scan, agent setup. |
| `src/mcp/` | A small Model Context Protocol server over stdio, with one tool. |
| `media/` | The report webview (`report.js`, `report.css`), icons, walkthrough pages. |
| `test/unit/`, `test/e2e/` | Fast tests, and tests with real Git repositories, a real browser and a mocked VS Code API. |

## The scan, step by step

1. **List changes** (`git.ts`). `git diff --name-status` against the base commit plus untracked files, filtered by `pixelwhy.exclude`.
2. **Shadow copy** (`shadow.ts`). The base commit is written with `read-tree` and `checkout-index` through a temporary index, so
   the user's index and working tree are never touched. The folder gets its own repository boundary so that build tools that
   respect `.gitignore` do not skip it, and installed packages are linked in. Workspace packages in `node_modules` point to
   their base version inside the copy.
3. **Change units** (`changes.ts`). Each changed file becomes a list of *units*: hunks from `git diff -U0`, or one unit for a new,
   deleted or binary file. Text is handled as latin1 so every byte survives. After the units are built, applying all of
   them must rebuild the file exactly; if not, the file becomes a single unit.
4. **Run the app** (`server.ts`). A static server for plain HTML, or the framework's dev server on a free port, started from the
   shadow copy. Output is captured, and the process tree is killed on exit.
5. **Render** (`capture.ts`, `browser.ts`). A fresh browser context per page, with a fixed clock, seeded `Math.random`, reduced
   motion, no service workers, and developer toolbars hidden. A page is captured until two consecutive screenshots match.
   Baselines are rendered twice; pixels that differ between the two are noise.
6. **Compare** (`diff.ts`). A perceptual color distance (YIQ) per pixel, noise removed, then changed pixels are grouped into areas.
7. **Report** (`session.ts`, `report.ts`). Screenshots and `report.json` go to `.pixelwhy/reports/`.

## Finding the cause

`attribute.ts` and `ddmin.ts` implement delta debugging (Zeller and Hildebrandt, 2002) over the change units.

*Reproduces(S)* means: with only the edits in S applied to the shadow copy, the chosen area looks like it does after all edits.
Concretely, at least 95% of the pixels that changed between before and after inside that area match the new render.

1. Sanity checks: the base state must **not** reproduce the change, and the full state must. Otherwise the area is *unstable*.
2. Search over whole files, then over edits, then over single lines (a multi-line edit is split into one-line edits).
3. Verify both ways: the result reproduces the change alone, and everything except it does not. If both hold, the cause is
   *confirmed*; if only the first holds, it is *sufficient*.
4. A test limit (`pixelwhy.maxAttributionRuns`) stops runaway searches, leaving a *narrowed down* result.

Test renders are cached per page and edit set, so tracing several areas on the same page is much faster than the first.

## Safety rules

These are enforced by code and covered by tests. Please keep them true.

- **Never write to the user's files**, except in `Revert these lines`, which asks first, refuses when the file changed after the
  scan, and uses a `WorkspaceEdit` so that Undo works.
- **Never follow links when deleting.** `safeRemove` walks the tree and unlinks symbolic links and junctions instead of
  entering them.
- **Confine writes to the shadow copy.** Targets are resolved, checked against the shadow root, and their parent directories
  are checked after resolving links.
- **No shell for Git**, literal pathspecs (`:(literal)path`) so names such as `[id]` are not globs, and refs that start with `-` are refused.
- **No hidden files** from the static server, no path traversal, localhost only.
- **Webview:** strict CSP with a nonce, `textContent` for everything that comes from a project, no inline `style` attributes.
- **Clean shutdown:** the dev server, browser and shadow copy are released on cancel, error, idle timeout and deactivation.

## The report view

`media/report.js` is plain JavaScript with no build step. The extension sends it `state`, `progress` and `select` messages; it
sends back `scan`, `cancel`, `explain`, `open`, `revert`, `accept`, `copyPrompt` and `askChat`. Image paths are converted to
webview URIs by the extension. The `test/e2e/report-ui.test.ts` test loads it in Chromium under the same CSP.

## Agents

`src/vscode/lmTool.ts` registers a Language Model Tool for VS Code chat. `src/mcp/` implements the same check as an MCP tool. Both
run the same engine: scan, trace the largest areas (one per page first), and return a text report; the MCP server also returns
before and after close-ups.

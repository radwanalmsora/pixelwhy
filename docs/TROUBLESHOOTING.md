# Troubleshooting

Start with **PixelWhy: Show Log**. It lists every step of the scan and the dev server's own output.

## "No usable browser was found"

PixelWhy uses Google Chrome, Microsoft Edge or Chromium that is already installed. Install one of them, or:

- set `pixelwhy.browserExecutablePath` to a Chromium-based browser, or
- install Playwright's Chromium: `npx playwright-core@1.63.0 install chromium`.

## "The dev server did not answer within 90 seconds"

- Look at the dev server output in the log. A missing dependency or a port conflict shows up there.
- Install your dependencies first: the shadow copy links your `node_modules`, it does not install them.
- Increase `pixelwhy.serverTimeoutSeconds` for slow first builds.
- If your project is not started by its framework's standard command, set `pixelwhy.startCommand`, using `{port}` for the port,
  and `pixelwhy.appDirectory` for monorepos. Example: `pnpm --filter web dev --port {port}`.

## "No web app was found"

Set `pixelwhy.appDirectory` to the folder of the app (relative to the repository root), or set `pixelwhy.startCommand`.

## "No changes to check"

PixelWhy compares your working copy with `pixelwhy.baseRef` (`HEAD`). If your changes are already committed, set it to an earlier
commit or branch, for example `origin/main`.

## Areas that change on every scan

Clocks, ads, avatars and animated content look different each time. Add their selectors to `pixelwhy.maskSelectors`, for
example `[".clock", "[data-testid=ad]"]`. PixelWhy already fixes the date and time and seeds `Math.random`, and it ignores pixels that
differ between two identical renders. A trace that ends in *Unstable area* means the area changes by itself.

## A page needs a login

Create a Playwright storage state file for a signed-in test user and set `pixelwhy.storageState` to its path relative to the
repository root. Use a test account.

## The cause is "Narrowed down" or "Sufficient"

*Narrowed down* means the search reached `pixelwhy.maxAttributionRuns` renders. Raise it. *Sufficient* means the listed lines
reproduce the change alone, but other edits can cause it too; revert them and scan again to find the rest.

## The report says the session ended

The dev server stops after `pixelwhy.keepServerMinutes` of inactivity. You can still look at the report; scan again to trace more causes.

## Windows

Run VS Code with permission to create junctions (the default for your own folders). PixelWhy links `node_modules` with junctions,
which do not need administrator rights. If a shadow copy is left behind after a crash, the next scan removes it, or delete
the `.pixelwhy/work` folder yourself.

## Nothing happens in a remote or virtual workspace

PixelWhy runs where your files live (the "workspace" extension host) and needs a real file system and Git. It does not work in
virtual workspaces such as `vscode.dev` without a backing folder.

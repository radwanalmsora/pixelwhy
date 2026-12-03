# Security Policy

## Supported versions

Security fixes are released for the latest published version.

| Version | Supported |
| --- | --- |
| 0.1.x | Yes |

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**
(<https://github.com/RadwanAlmsora/pixelwhy/security/advisories/new>). Include the version, your operating system,
what you did, what you expected and what happened. A proof of concept helps.

You can expect an acknowledgement within a few days. Fixes are prepared privately, and you are credited in the release
notes unless you prefer otherwise.

## What PixelWhy runs

PixelWhy starts **your project's dev server** (for example `vite` or `next dev`, or the command in `pixelwhy.startCommand`) from a
disposable copy of your base commit, and drives a local headless browser against it. That is the same trust level as running
`npm run dev` yourself. Therefore:

- The extension is **disabled in untrusted workspaces**. Only scan projects you trust.
- `pixelwhy.startCommand` and `.vscode/settings.json` are code-execution settings. The MCP server reads them from the project
  it is asked to check, so only connect it to projects you would run anyway.

## Safeguards built in

- Your files are read, never written, except for **Revert these lines**, which asks first, refuses if the file changed after
  the scan, and goes through the editor's undo stack.
- The shadow copy is created through a temporary Git index, so your index and working tree are untouched.
- Writes are confined to the shadow copy; paths are resolved and checked, and links are never followed outside it.
- Removing the shadow copy never follows symbolic links or Windows junctions, so linked `node_modules` folders stay intact.
- Git is run without a shell, with file names passed as literal pathspecs, and branch names that start with `-` are refused.
- The built-in static server listens on `127.0.0.1` only, rejects path traversal and never serves hidden files such as `.env`.
- The report view uses a strict content security policy with a per-load nonce, and shows all project text with `textContent`.
- The extension makes no network requests and has no telemetry. See [PRIVACY.md](PRIVACY.md).

## Out of scope

- Code that your own dev server, build tools or pages execute. PixelWhy does not sandbox your project.
- Vulnerabilities in a browser, Node.js, Git or VS Code. Please report those to their maintainers.

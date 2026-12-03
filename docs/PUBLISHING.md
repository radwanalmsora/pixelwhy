# Building and publishing

## Build the extension file (.vsix)

### With GitHub Actions

1. Push this project to a GitHub repository (the workflow is `.github/workflows/ci.yml`).
2. Open the **Actions** tab, choose **CI**, and wait for it to finish (or press **Run workflow**).
3. Open the run and download the **pixelwhy-vsix** artifact. It is a zip that contains `pixelwhy-<version>.vsix`.

Pushing a tag such as `v0.1.0` runs **Release**, which attaches the `.vsix` file to a GitHub release.

### On your computer

```bash
npm install
npm test
npx vsce package
```

## Install the .vsix

In VS Code: **Extensions** view, the `...` menu, **Install from VSIX...**. Or: `code --install-extension pixelwhy-0.1.0.vsix`.

## Publish to the Visual Studio Marketplace

The publisher in `package.json` must match your Marketplace publisher ID. Azure DevOps retired global Personal Access Tokens
on December 1, 2026, so use one of these:

**Trusted publishing (recommended).** `vsce publish --oidc` signs in with GitHub's identity, so no token is stored.

1. Open your publisher in the [Marketplace management page](https://marketplace.visualstudio.com/manage) and add a *trusted publisher* policy for this repository and
   the workflow file `publish.yml` (and an environment name if you use one).
2. Run the **Publish** workflow from the Actions tab. It needs the `id-token: write` permission, which it already declares.

**Manual upload.** Open the Marketplace management page, choose **New extension** (or **Update** on an existing one), and upload the `.vsix`.

Before the first publish, check that the icon, README images (they must be PNG or GIF, not SVG) and the repository URL
in `package.json` are correct.

## Publish to Open VSX (Cursor, Windsurf, VSCodium)

Those editors use the [Open VSX](https://open-vsx.org) registry. Create a namespace and token there, then:

```bash
npx ovsx publish pixelwhy-0.1.0.vsix -p <token>
```

## Release checklist

1. Update `version` in `package.json` and add a section to `CHANGELOG.md`.
2. `npm run typecheck && npm test && npm run test:e2e`.
3. `npm run assets` if the UI changed, then commit the new images.
4. Commit, tag (`git tag v0.1.0 && git push --tags`), and let **Release** build the `.vsix`.
5. Publish to the Marketplace and Open VSX.

# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-01

First public preview.

### Added

- Scan your uncommitted changes against a Git base ref: PixelWhy renders your app before and after, in a disposable shadow copy, and reports every visually changed area per page and screen size.
- Report view with a before/after slider, side-by-side and change-highlight modes, numbered areas and light, dark and high-contrast themes.
- **Find the line responsible**: delta debugging over files, edits and single lines, verified in both directions, with confidence levels (confirmed cause, sufficient cause, narrowed down, unstable area).
- Actions on each area: open the line, revert only the traced lines (undoable), mark as intended, copy an agent prompt, ask in VS Code chat.
- Automatic project detection for static sites, Vite, Next.js, Astro, Nuxt, Remix, React Router, Create React App and Angular, plus custom start commands.
- Stable screenshots: fixed clock, seeded randomness, no animations, double-rendered baselines to ignore noise, selectors to mask dynamic content.
- Route discovery from same-origin links, mobile and desktop viewports, light and dark color schemes.
- VS Code chat tool `#pixelwhy` and an MCP server (`check_visual_changes`) so AI agents can check their own work.
- Optional automatic scan after files stop changing.
- Activity bar view, status bar item and a getting-started walkthrough.

# Third-party notices

PixelWhy is released under the [MIT license](LICENSE). The published extension bundles the following third-party
software.

## playwright-core

- Version: 1.63.0
- License: Apache License 2.0
- Copyright (c) Microsoft Corporation
- Source: <https://github.com/microsoft/playwright>

Used to start a local Chromium-based browser and take screenshots. Playwright's license and notice files are included in
the extension package under `node_modules/playwright-core`. PixelWhy does not download browsers; it uses Google Chrome,
Microsoft Edge or a Chromium you already have.

## Development tools

These are used to build and test the project and are not shipped in the extension: TypeScript (Apache-2.0), esbuild (MIT),
`@vscode/vsce` (MIT), and the type definitions `@types/node` and `@types/vscode` (MIT).

## Ideas and references

- The cause search is based on delta debugging: Andreas Zeller and Ralf Hildebrandt, "Simplifying and Isolating
  Failure-Inducing Input", IEEE Transactions on Software Engineering 28(2), 2002.
- Pixel comparison uses the YIQ perceptual color distance described by Yuriy Kotsarenko and Fernando Ramos, "Measuring
  perceived color difference using YIQ NTSC transmission color space in mobile applications", 2010. PixelWhy contains its
  own implementation.

// Bundles the extension, the MCP server and the tests with esbuild.
//   node scripts/build.mjs                 development build
//   node scripts/build.mjs --production    minified build for the VSIX
//   node scripts/build.mjs --watch         rebuild on change
//   node scripts/build.mjs --tests         bundle unit and end-to-end tests
import { readdir, rm } from 'node:fs/promises';
import * as esbuild from 'esbuild';

const flags = new Set(process.argv.slice(2));
const production = flags.has('--production');

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode', 'playwright-core'],
  logLevel: 'warning',
};

if (flags.has('--tests')) {
  await rm('out', { recursive: true, force: true });
  for (const group of ['unit', 'e2e']) {
    const files = await readdir(`test/${group}`);
    await esbuild.build({
      ...common,
      entryPoints: files.filter((f) => f.endsWith('.test.ts')).map((f) => `test/${group}/${f}`),
      outdir: `out/test/${group}`,
      sourcemap: 'inline',
    });
  }
  await esbuild.build({ ...common, entryPoints: ['src/mcp/main.ts'], outfile: 'out/mcp.js' });
} else {
  const options = {
    ...common,
    entryPoints: { extension: 'src/extension.ts', mcp: 'src/mcp/main.ts' },
    outdir: 'dist',
    minify: production,
    sourcemap: !production,
    legalComments: 'none',
    logLevel: 'info',
  };
  if (flags.has('--watch')) {
    const context = await esbuild.context(options);
    await context.watch();
  } else {
    await rm('dist', { recursive: true, force: true });
    await esbuild.build(options);
  }
}

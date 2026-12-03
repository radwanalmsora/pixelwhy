/**
 * `node dist/mcp.js` starts the PixelWhy MCP server on stdio.
 * The project is taken from the tool call, PIXELWHY_WORKSPACE,
 * CLAUDE_PROJECT_DIR or the working directory, in that order.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runCheck } from '../core/check';
import { normalizeConfig, readWorkspaceSettings } from '../core/config';
import { findRepoRoot } from '../core/git';
import { serveStdio, type ToolRunner } from './server';

const { version } = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { version: string };
const log = (level: string, message: string) => process.stderr.write(`[pixelwhy] ${level}: ${message}\n`);

const run: ToolRunner = async (request, { signal, progress }) => {
  const directory = path.resolve(
    request.workspace ?? process.env.PIXELWHY_WORKSPACE ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd(),
  );
  const root = await findRepoRoot(directory);
  const settings = { ...(await readWorkspaceSettings(root)), ...(await readWorkspaceSettings(directory)) };
  const config = normalizeConfig(settings);
  if (request.routes?.length) {
    config.routes = request.routes.map((r) => (r.startsWith('/') ? r : `/${r}`));
    config.discoverRoutes = false;
  }
  const result = await runCheck(directory, config, {
    signal,
    progress,
    explain: request.explain,
    maxExplanations: request.maxExplanations,
    includeImages: request.includeImages !== false,
    logger: { info: (m) => log('info', m), warn: (m) => log('warn', m), error: (m) => log('error', m) },
  });
  return [
    { type: 'text', text: result.text },
    ...result.images.map((image) => ({ type: 'image' as const, data: image.toString('base64'), mimeType: 'image/png' })),
  ];
};

void serveStdio({ version, run, input: process.stdin, output: process.stdout }).then(() => process.exit(0));

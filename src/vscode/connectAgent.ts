import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { exists } from '../core/util';

/** A stable script path, so agent configurations keep working after extension updates. */
function launcherPath(context: vscode.ExtensionContext): string {
  return path.join(context.globalStorageUri.fsPath, 'pixelwhy-mcp.js');
}

async function writeLauncher(context: vscode.ExtensionContext): Promise<string> {
  const file = launcherPath(context);
  const server = path.join(context.extensionPath, 'dist', 'mcp.js');
  const content = `// Written by the PixelWhy extension so MCP clients keep working after updates.\nrequire(${JSON.stringify(server)});\n`;
  const current = await readFile(file, 'utf8').catch(() => '');
  if (current !== content) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return file;
}

/** Points an existing launcher at the installed version. */
export async function refreshMcpLauncher(context: vscode.ExtensionContext): Promise<void> {
  if (await exists(launcherPath(context))) await writeLauncher(context);
}

export function mcpSnippets(script: string): { label: string; detail: string; text: string }[] {
  const json = (value: unknown) => JSON.stringify(value, null, 2);
  return [
    {
      label: 'Claude Code',
      detail: 'Terminal command: claude mcp add',
      text: `claude mcp add pixelwhy -- node "${script}"`,
    },
    {
      label: 'Cursor and other MCP clients',
      detail: 'JSON with an "mcpServers" entry, for example .cursor/mcp.json',
      text: json({ mcpServers: { pixelwhy: { command: 'node', args: [script] } } }),
    },
    {
      label: 'VS Code mcp.json',
      detail: 'For .vscode/mcp.json. VS Code chat can already use #pixelwhy without it.',
      text: json({
        servers: {
          pixelwhy: {
            type: 'stdio',
            command: 'node',
            args: [script],
            env: { PIXELWHY_WORKSPACE: '${workspaceFolder}' },
          },
        },
      }),
    },
  ];
}

export async function connectAgent(context: vscode.ExtensionContext): Promise<void> {
  const script = await writeLauncher(context);
  const choice = await vscode.window.showQuickPick(mcpSnippets(script), {
    title: 'Connect an AI agent to PixelWhy',
    placeHolder: 'Choose your agent. The configuration is copied to the clipboard.',
  });
  if (!choice) return;
  await vscode.env.clipboard.writeText(choice.text);
  void vscode.window.showInformationMessage(
    `Copied the ${choice.label} configuration. Node.js 20 or later must be installed.`,
  );
}

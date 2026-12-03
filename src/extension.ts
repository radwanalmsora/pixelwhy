import * as vscode from 'vscode';
import { changedViews, openRegions } from './core/report';
import { AutoScan } from './vscode/autoScan';
import { connectAgent, refreshMcpLauncher } from './vscode/connectAgent';
import { Controller, type Selection } from './vscode/controller';
import { registerLanguageModelTool } from './vscode/lmTool';
import { createLogger } from './vscode/logger';
import { ReportPanel } from './vscode/reportPanel';
import { ResultsTree, type TreeNode } from './vscode/resultsTree';

let controller: Controller | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('PixelWhy', { log: true });
  const logger = createLogger(output);
  const active = new Controller(context, logger, () => output.show());
  controller = active;
  const panel = new ReportPanel(context, active);
  const tree = new ResultsTree(active);
  const view = vscode.window.createTreeView('pixelwhy.results', { treeDataProvider: tree, showCollapseAll: true });

  const status = vscode.window.createStatusBarItem('pixelwhy.status', vscode.StatusBarAlignment.Left, 0);
  status.name = 'PixelWhy';
  const refreshStatus = () => {
    const report = active.report;
    const changed = report ? changedViews(report) : [];
    const areas = changed.reduce((sum, v) => sum + openRegions(v).length, 0);
    if (active.busy) {
      status.text = '$(loading~spin) PixelWhy';
      status.tooltip = 'PixelWhy is working. Click to see progress.';
      status.command = 'pixelwhy.showLog';
    } else if (areas) {
      status.text = `$(eye) PixelWhy: ${areas}`;
      status.tooltip = `${areas} visual ${areas === 1 ? 'change' : 'changes'}. Click to open the report.`;
      status.command = 'pixelwhy.openReport';
    } else {
      status.text = '$(eye) PixelWhy';
      status.tooltip = 'Scan visual changes';
      status.command = 'pixelwhy.scan';
    }
    view.badge = areas ? { value: areas, tooltip: `${areas} changed areas` } : undefined;
  };
  refreshStatus();
  status.show();

  const command = <T extends unknown[]>(id: string, run: (...args: T) => unknown) =>
    vscode.commands.registerCommand(id, run);

  context.subscriptions.push(
    output,
    active,
    panel,
    view,
    status,
    active.onDidChange(refreshStatus),
    active.onDidRequestReport((selection) => panel.show(selection)),
    command('pixelwhy.scan', () => active.scan({ interactive: true })),
    command('pixelwhy.cancel', () => active.cancel()),
    command('pixelwhy.openReport', () => panel.show()),
    command('pixelwhy.selectRegion', (selection: Selection) => panel.show(selection)),
    command('pixelwhy.explainRegion', async (node: TreeNode) => {
      if (node?.kind !== 'region') return;
      const selection = { viewId: node.view.id, regionId: node.region.id };
      panel.show(selection);
      await active.explain(selection.viewId, selection.regionId);
    }),
    command('pixelwhy.toggleAutoScan', async () => {
      const settings = vscode.workspace.getConfiguration('pixelwhy');
      const enabled = !settings.get<boolean>('autoScan');
      await settings.update('autoScan', enabled, vscode.ConfigurationTarget.Workspace);
      void vscode.window.showInformationMessage(`PixelWhy automatic scan is ${enabled ? 'on' : 'off'}.`);
    }),
    command('pixelwhy.connectAgent', () => connectAgent(context)),
    command('pixelwhy.stop', () => active.stop()),
    command('pixelwhy.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', '@ext:RadwanAlmsora.pixelwhy'),
    ),
    command('pixelwhy.showLog', () => output.show()),
    new AutoScan(active, logger),
  );
  registerLanguageModelTool(context, active);
  refreshMcpLauncher(context).catch((error: unknown) => logger.warn(`Could not update the MCP launcher: ${error}`));
}

export async function deactivate(): Promise<void> {
  await controller?.shutdown();
  controller = undefined;
}

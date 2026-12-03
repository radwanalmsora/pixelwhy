import { randomBytes } from 'node:crypto';
import path from 'node:path';
import * as vscode from 'vscode';
import type { ScanReport } from '../core/types';
import type { Controller, Selection } from './controller';

interface IncomingMessage {
  type?: unknown;
  viewId?: unknown;
  regionId?: unknown;
  file?: unknown;
  line?: unknown;
  endLine?: unknown;
}

export class ReportPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private rootsKey = '';
  private selection: Selection | undefined;
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly controller: Controller,
  ) {
    this.subscriptions = [
      controller.onDidChange(() => this.post()),
      controller.onDidProgress((event) => void this.panel?.webview.postMessage({ type: 'progress', ...event })),
    ];
  }

  show(selection?: Selection): void {
    if (selection) this.selection = selection;
    const key = this.imageRoot() ?? '';
    // Local resource roots are fixed per panel, so a report from another repository needs a new panel.
    if (this.panel && key && this.rootsKey && key !== this.rootsKey) {
      this.panel.dispose();
      this.panel = undefined;
    }
    if (!this.panel) {
      this.create();
    } else {
      this.panel.reveal();
      this.post();
      this.postSelection();
    }
  }

  private imageRoot(): string | undefined {
    const report = this.controller.report;
    return report ? path.join(report.repoRoot, '.pixelwhy', 'reports') : undefined;
  }

  private create(): void {
    const root = this.imageRoot();
    this.rootsKey = root ?? '';
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const workspace = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri);
    const panel = vscode.window.createWebviewPanel('pixelwhy.report', 'PixelWhy Report', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [media, ...workspace, ...(root ? [vscode.Uri.file(root)] : [])],
    });
    panel.iconPath = vscode.Uri.joinPath(media, 'icon.png');
    panel.webview.onDidReceiveMessage((message: IncomingMessage) => void this.receive(message));
    panel.onDidDispose(() => {
      if (this.panel === panel) this.panel = undefined;
    });
    this.panel = panel;
    panel.webview.html = this.html(panel.webview);
  }

  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString('base64');
    const asset = (file: string) =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', file)).toString();
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${asset('report.css')}">
  <title>PixelWhy Report</title>
</head>
<body>
  <div id="app" data-icon="${asset('icon.png')}"></div>
  <script nonce="${nonce}" src="${asset('report.js')}"></script>
</body>
</html>`;
  }

  private forWebview(report: ScanReport, webview: vscode.Webview): ScanReport {
    const uri = (file: string) => webview.asWebviewUri(vscode.Uri.file(file)).toString();
    return {
      ...report,
      views: report.views.map((view) => ({
        ...view,
        images: {
          before: uri(view.images.before),
          after: uri(view.images.after),
          highlight: uri(view.images.highlight),
        },
      })),
    };
  }

  private post(): void {
    const webview = this.panel?.webview;
    if (!webview) return;
    const report = this.controller.report;
    void webview.postMessage({
      type: 'state',
      report: report ? this.forWebview(report, webview) : null,
      live: this.controller.live,
      busy: this.controller.busy,
    });
  }

  private postSelection(): void {
    if (!this.selection) return;
    void this.panel?.webview.postMessage({ type: 'select', ...this.selection });
    this.selection = undefined;
  }

  private async receive(message: IncomingMessage): Promise<void> {
    const viewId = typeof message.viewId === 'string' ? message.viewId : '';
    const regionId = typeof message.regionId === 'string' ? message.regionId : '';
    const controller = this.controller;
    switch (message.type) {
      case 'ready':
        this.post();
        this.postSelection();
        break;
      case 'scan':
        await controller.scan({ interactive: true });
        break;
      case 'cancel':
        controller.cancel();
        break;
      case 'explain':
        await controller.explain(viewId, regionId);
        break;
      case 'open':
        if (typeof message.file === 'string' && typeof message.line === 'number') {
          const endLine = typeof message.endLine === 'number' ? message.endLine : message.line;
          await controller.openLocation(message.file, message.line, endLine);
        }
        break;
      case 'revert':
        await controller.revert(viewId, regionId);
        break;
      case 'accept':
        await controller.accept(viewId, regionId);
        break;
      case 'copyPrompt':
        await controller.copyPrompt(viewId, regionId);
        break;
      case 'askChat':
        await controller.askChat(viewId, regionId);
        break;
    }
  }

  dispose(): void {
    this.panel?.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}

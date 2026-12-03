import * as vscode from 'vscode';
import { changeFingerprint } from '../core/check';
import { changedViews, headline } from '../core/report';
import type { Logger } from '../core/types';
import { errorMessage } from '../core/util';
import type { Controller } from './controller';

const IGNORED = /[\\/](node_modules|\.git|\.pixelwhy|\.next|\.nuxt|\.astro|\.svelte-kit|\.turbo|\.cache|dist|build|out|coverage)([\\/]|$)/;

/** Waits until edits settle (for example, an agent finishing) and then scans. */
export class AutoScan implements vscode.Disposable {
  private watcher: vscode.FileSystemWatcher | undefined;
  private timer: NodeJS.Timeout | undefined;
  private lastFingerprint = '';
  private readonly configListener: vscode.Disposable;

  constructor(
    private readonly controller: Controller,
    private readonly logger: Logger,
  ) {
    this.configListener = vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('pixelwhy.autoScan')) this.refresh();
    });
    this.refresh();
  }

  private refresh(): void {
    const enabled = (vscode.workspace.workspaceFolders ?? []).some((folder) =>
      vscode.workspace.getConfiguration('pixelwhy', folder.uri).get<boolean>('autoScan'),
    );
    if (!enabled) {
      this.stopWatching();
      return;
    }
    if (this.watcher) return;
    this.watcher = vscode.workspace.createFileSystemWatcher('**/*');
    const onFile = (uri: vscode.Uri) => this.schedule(uri);
    this.watcher.onDidChange(onFile);
    this.watcher.onDidCreate(onFile);
    this.watcher.onDidDelete(onFile);
  }

  private schedule(uri: vscode.Uri): void {
    if (IGNORED.test(uri.fsPath)) return;
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) return;
    const settings = vscode.workspace.getConfiguration('pixelwhy', folder.uri);
    if (!settings.get<boolean>('autoScan')) return;
    const delay = settings.get<number>('autoScanDelaySeconds', 20) * 1000;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(folder), delay);
  }

  private async run(folder: vscode.WorkspaceFolder): Promise<void> {
    if (this.controller.busy) {
      this.timer = setTimeout(() => void this.run(folder), 5000);
      return;
    }
    try {
      const fingerprint = await changeFingerprint(folder.uri.fsPath, this.controller.readConfig(folder.uri));
      if (!fingerprint || fingerprint === this.lastFingerprint) return;
      this.lastFingerprint = fingerprint;
      const report = await this.controller.scan({ interactive: false, folder });
      if (report && changedViews(report).length) {
        const choice = await vscode.window.showInformationMessage(`PixelWhy: ${headline(report)}`, 'Show Report');
        if (choice) await vscode.commands.executeCommand('pixelwhy.openReport');
      }
    } catch (error) {
      this.logger.warn(`Automatic scan skipped: ${errorMessage(error)}`);
    }
  }

  private stopWatching(): void {
    clearTimeout(this.timer);
    this.watcher?.dispose();
    this.watcher = undefined;
  }

  dispose(): void {
    this.stopWatching();
    this.configListener.dispose();
  }
}

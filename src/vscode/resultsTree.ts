import path from 'node:path';
import * as vscode from 'vscode';
import { CONFIDENCE_LABELS, changedViews, openRegions, regionNumber } from '../core/report';
import type { RegionResult, ViewResult } from '../core/types';
import type { Controller } from './controller';

export type TreeNode =
  | { kind: 'view'; view: ViewResult }
  | { kind: 'region'; view: ViewResult; region: RegionResult; index: number }
  | { kind: 'info'; label: string; icon: string };

export class ResultsTree implements vscode.TreeDataProvider<TreeNode> {
  private readonly refresh = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.refresh.event;

  constructor(private readonly controller: Controller) {
    controller.onDidChange(() => this.refresh.fire());
  }

  getChildren(node?: TreeNode): TreeNode[] {
    const report = this.controller.report;
    if (!report?.views.length) return [];
    if (node?.kind === 'view') {
      return openRegions(node.view).map((region) => ({
        kind: 'region',
        view: node.view,
        region,
        index: regionNumber(node.view, region),
      }));
    }
    if (node) return [];
    const nodes: TreeNode[] = changedViews(report).map((view) => ({ kind: 'view', view }));
    if (!nodes.length) nodes.push({ kind: 'info', label: 'No visual changes', icon: 'pass' });
    const accepted = report.views.reduce((sum, view) => sum + view.regions.filter((r) => r.accepted).length, 0);
    if (accepted) nodes.push({ kind: 'info', label: `${accepted} marked as intended`, icon: 'check' });
    return nodes;
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    if (node.kind === 'info') {
      const item = new vscode.TreeItem(node.label);
      item.iconPath = new vscode.ThemeIcon(node.icon);
      return item;
    }
    if (node.kind === 'view') {
      const { view } = node;
      const count = openRegions(view).length;
      const item = new vscode.TreeItem(view.route, vscode.TreeItemCollapsibleState.Expanded);
      item.id = `${this.controller.report?.id}-${view.id}`;
      const scheme = view.colorScheme === 'dark' ? ', dark' : '';
      item.description = `${view.viewport.name}${scheme}, ${count} ${count === 1 ? 'area' : 'areas'}`;
      item.iconPath = new vscode.ThemeIcon(view.viewport.width < 600 ? 'device-mobile' : 'device-desktop');
      item.command = { command: 'pixelwhy.selectRegion', title: 'Show', arguments: [{ viewId: view.id }] };
      return item;
    }
    const { view, region, index } = node;
    const cause = region.attribution?.locations[0];
    const item = new vscode.TreeItem(cause ? `${path.posix.basename(cause.file)}:${cause.line}` : `Area ${index}`);
    item.id = `${this.controller.report?.id}-${region.id}`;
    item.description = cause
      ? CONFIDENCE_LABELS[region.attribution!.confidence]
      : `${region.width} × ${region.height} px`;
    item.iconPath = new vscode.ThemeIcon(cause ? 'target' : 'circle-large-outline');
    item.contextValue = 'pixelwhy.region';
    item.command = {
      command: 'pixelwhy.selectRegion',
      title: 'Show',
      arguments: [{ viewId: view.id, regionId: region.id }],
    };
    return item;
  }
}

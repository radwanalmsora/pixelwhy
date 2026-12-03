/**
 * A small in-memory stand-in for the VS Code API, just big enough to run the
 * extension's real activation code. Settings defaults come from package.json,
 * so the manifest and the code are checked against each other.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type Listener<T> = (event: T) => unknown;

class Emitter<T> {
  private listeners: Listener<T>[] = [];
  event = (listener: Listener<T>) => {
    this.listeners.push(listener);
    return { dispose: () => (this.listeners = this.listeners.filter((l) => l !== listener)) };
  };
  fire(data: T) {
    for (const listener of [...this.listeners]) listener(data);
  }
  dispose() {
    this.listeners = [];
  }
}

export class Uri {
  constructor(readonly fsPath: string) {}
  static file(file: string) {
    return new Uri(path.resolve(file));
  }
  static joinPath(base: Uri, ...parts: string[]) {
    return new Uri(path.join(base.fsPath, ...parts));
  }
  toString() {
    return pathToFileURL(this.fsPath).href;
  }
}

export interface MockOptions {
  root: string;
  packageRoot: string;
  settings?: Record<string, unknown>;
  answers?: { warning?: string; information?: string; quickPick?: number };
}

export function createVscodeMock(options: MockOptions) {
  const manifest = JSON.parse(readFileSync(path.join(options.packageRoot, 'package.json'), 'utf8'));
  const defaults: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries<any>(manifest.contributes.configuration.properties)) defaults[key] = spec.default;

  const state = {
    commands: new Map<string, (...args: any[]) => any>(),
    executed: [] as { id: string; args: any[] }[],
    messages: [] as { kind: string; text: string; items: string[] }[],
    posted: [] as any[],
    clipboard: '',
    panels: [] as any[],
    tools: new Map<string, any>(),
    treeProvider: undefined as any,
    treeView: { badge: undefined as any, dispose() {} },
    statusBar: { name: '', text: '', tooltip: '', command: '' as any, show() {}, hide() {}, dispose() {} },
    logs: [] as string[],
    answers: { ...options.answers },
    shown: [] as { file: string; range: any }[],
    settings: { ...options.settings },
  };

  const token = () => ({ isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) });
  const ask = (kind: string, text: string, items: string[]) => {
    state.messages.push({ kind, text, items });
    const wanted = (kind === 'warning' ? state.answers.warning : state.answers.information) ?? '';
    return Promise.resolve(items.includes(wanted) ? wanted : undefined);
  };
  const emptyDocument = (uri: Uri) => {
    let text = readFileSync(uri.fsPath, 'utf8');
    return {
      uri,
      isDirty: false,
      get lineCount() {
        return text.split('\n').length;
      },
      getText: () => text,
      lineAt: (line: number) => ({ text: text.split('\n')[line] ?? '' }),
      positionAt: (offset: number) => ({ offset }),
      save: async () => true,
      set: (value: string) => (text = value),
    };
  };

  const vscode: any = {
    Uri,
    Disposable: class { constructor(private cb: () => void) {} dispose() { this.cb(); } },
    EventEmitter: Emitter,
    ThemeIcon: class { constructor(readonly id: string) {} },
    ThemeColor: class { constructor(readonly id: string) {} },
    TreeItem: class { constructor(public label: string, public collapsibleState?: number) {} },
    Range: class { constructor(public a: any, public b: any, public c?: any, public d?: any) {} },
    WorkspaceEdit: class {
      ops: any[] = [];
      replace(uri: Uri, range: any, text: string) { this.ops.push({ type: 'replace', uri, range, text }); }
      deleteFile(uri: Uri) { this.ops.push({ type: 'delete', uri }); }
    },
    LanguageModelTextPart: class { constructor(public value: string) {} },
    LanguageModelToolResult: class { constructor(public content: any[]) {} },
    StatusBarAlignment: { Left: 1, Right: 2 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    TextEditorRevealType: { Default: 0, InCenter: 1 },
    window: {
      createOutputChannel: () => ({
        info: (m: string) => state.logs.push(m), warn: (m: string) => state.logs.push(m), error: (m: string) => state.logs.push(m),
        show() {}, dispose() {},
      }),
      createStatusBarItem: () => state.statusBar,
      createTreeView: (_id: string, opts: any) => ((state.treeProvider = opts.treeDataProvider), state.treeView),
      withProgress: (_o: unknown, task: any) => task({ report() {} }, token()),
      showInformationMessage: (text: string, ...items: string[]) => ask('information', text, items.filter((i) => typeof i === 'string')),
      showWarningMessage: (text: string, ...rest: any[]) => ask('warning', text, rest.filter((i) => typeof i === 'string')),
      showErrorMessage: (text: string, ...items: string[]) => ask('error', text, items),
      showQuickPick: async (items: any[]) => items[state.answers.quickPick ?? 0],
      showWorkspaceFolderPick: async () => vscode.workspace.workspaceFolders[0],
      activeTextEditor: undefined,
      showTextDocument: async (document: any, opts: any) => {
        state.shown.push({ file: document.uri.fsPath, range: opts?.selection });
        return { document, revealRange() {}, setDecorations() {} };
      },
      createTextEditorDecorationType: () => ({ dispose() {} }),
      createWebviewPanel: () => {
        const received = new Emitter<any>();
        const disposed = new Emitter<void>();
        const panel = {
          webview: {
            options: {}, html: '', cspSource: 'vscode-resource:',
            onDidReceiveMessage: received.event,
            postMessage: async (m: any) => (state.posted.push(m), true),
            asWebviewUri: (uri: Uri) => ({ toString: () => `vscode-resource:${uri.fsPath}` }),
          },
          iconPath: undefined, onDidDispose: disposed.event, reveal() {}, dispose: () => disposed.fire(),
          send: (m: any) => received.fire(m),
        };
        state.panels.push(panel);
        return panel;
      },
    },
    workspace: {
      workspaceFolders: [{ uri: Uri.file(options.root), name: path.basename(options.root), index: 0 }],
      textDocuments: [],
      onDidChangeConfiguration: new Emitter<any>().event,
      createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose() {} }), onDidCreate: () => ({ dispose() {} }), onDidDelete: () => ({ dispose() {} }), dispose() {} }),
      saveAll: async () => true,
      getWorkspaceFolder: () => vscode.workspace.workspaceFolders[0],
      getConfiguration: () => ({
        get: (key: string, fallback?: unknown) => state.settings[key] ?? defaults[`pixelwhy.${key}`] ?? fallback,
        update: async (key: string, value: unknown) => void (state.settings[key] = value),
      }),
      openTextDocument: async (uri: Uri) => emptyDocument(uri),
      applyEdit: async (edit: any) => {
        for (const op of edit.ops) {
          if (op.type === 'delete') rmSync(op.uri.fsPath, { force: true });
          else writeFileSync(op.uri.fsPath, op.text);
        }
        return true;
      },
      fs: { writeFile: async (uri: Uri, content: Uint8Array) => writeFileSync(uri.fsPath, content) },
    },
    commands: {
      registerCommand: (id: string, callback: (...args: any[]) => any) => (state.commands.set(id, callback), { dispose() {} }),
      executeCommand: async (id: string, ...args: any[]) => {
        state.executed.push({ id, args });
        return state.commands.get(id)?.(...args);
      },
    },
    env: { clipboard: { writeText: async (text: string) => void (state.clipboard = text) } },
    lm: { registerTool: (name: string, tool: any) => (state.tools.set(name, tool), { dispose() {} }) },
  };

  const globalStorage = path.join(options.root, '..', `${path.basename(options.root)}-storage`);
  mkdirSync(globalStorage, { recursive: true });
  const store = new Map<string, unknown>();
  const context = {
    subscriptions: [] as { dispose(): void }[],
    extensionPath: options.packageRoot,
    extensionUri: Uri.file(options.packageRoot),
    globalStorageUri: Uri.file(globalStorage),
    workspaceState: {
      get: (key: string, fallback?: unknown) => store.get(key) ?? fallback,
      update: async (key: string, value: unknown) => void store.set(key, value),
    },
  };
  return { vscode, state, context, manifest, globalStorage };
}

let current: any;
let installed = false;

/**
 * Makes `require('vscode')` return the mock. The extension module is loaded once,
 * so the module it receives forwards to whichever mock is current.
 */
export function installVscodeMock(vscode: unknown): void {
  current = vscode;
  if (installed) return;
  installed = true;
  const forwarding = new Proxy(
    {},
    {
      get: (_target, property) => current[property],
      has: (_target, property) => property in current,
      ownKeys: () => Reflect.ownKeys(current),
      getOwnPropertyDescriptor: (_target, property) => ({
        ...Reflect.getOwnPropertyDescriptor(current, property),
        configurable: true,
      }),
    },
  );
  const Module = require('node:module');
  const original = Module._load;
  Module._load = function (request: string, ...rest: unknown[]) {
    return request === 'vscode' ? forwarding : original.call(this, request, ...rest);
  };
}

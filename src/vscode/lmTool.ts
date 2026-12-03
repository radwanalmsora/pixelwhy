import * as vscode from 'vscode';
import type { AgentRequest, Controller } from './controller';

/** Registers `#pixelwhy` for VS Code agent mode. Editors without the API are skipped. */
export function registerLanguageModelTool(context: vscode.ExtensionContext, controller: Controller): void {
  if (typeof vscode.lm?.registerTool !== 'function') return;
  context.subscriptions.push(
    vscode.lm.registerTool<AgentRequest>('pixelwhy_check', {
      prepareInvocation: () => ({
        invocationMessage: 'Checking visual changes with PixelWhy',
        confirmationMessages: {
          title: 'Check visual changes with PixelWhy?',
          message:
            'PixelWhy runs your app from a shadow copy on this computer and compares screenshots before and after your changes.',
        },
      }),
      invoke: async (options, token) =>
        new vscode.LanguageModelToolResult([
          new vscode.LanguageModelTextPart(await controller.checkForAgent(options.input ?? {}, token)),
        ]),
    }),
  );
}

import * as vscode from 'vscode';
import { SnapshotController } from './host/controller';

let controller: SnapshotController | undefined;

export function activate(context: vscode.ExtensionContext): void {
	controller = new SnapshotController(context);
	controller.initialize();
	context.subscriptions.push(controller);
}

export function deactivate(): void {
	controller?.dispose();
	controller = undefined;
}

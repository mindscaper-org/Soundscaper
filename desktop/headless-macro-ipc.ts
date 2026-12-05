/* SPDX-License-Identifier: AGPL-3.0-only */

export const HEADLESS_MACRO_ARGUMENT = '--soundscaper-headless-macro';
export const HEADLESS_MACRO_BRIDGE = 'soundscaperHeadlessMacro';
export const HEADLESS_MACRO_CHANNELS = Object.freeze({
	claim: 'soundscaper:v1:headless-macro:claim',
	row: 'soundscaper:v1:headless-macro:row',
	finish: 'soundscaper:v1:headless-macro:finish',
	cancel: 'soundscaper:v1:event:headless-macro-cancel',
});

export function installHeadlessMacroBridge(
	productId: string,
	argv: readonly string[],
	contextBridge: { exposeInMainWorld(name: string, value: object): void },
	ipc: {
		invoke(channel: string): Promise<unknown>;
		send(channel: string, value: unknown): void;
		on(channel: string, handler: () => void): unknown;
		removeListener(channel: string, handler: () => void): unknown;
	},
): void {
	if (productId !== 'soundscaper' || !argv.includes(HEADLESS_MACRO_ARGUMENT)) return;
	contextBridge.exposeInMainWorld(HEADLESS_MACRO_BRIDGE, {
		claim: () => ipc.invoke(HEADLESS_MACRO_CHANNELS.claim),
		row: (value: unknown) => ipc.send(HEADLESS_MACRO_CHANNELS.row, value),
		finish: (value: unknown) => ipc.send(HEADLESS_MACRO_CHANNELS.finish, value),
		onCancel(listener: () => void) {
			const handler = () => listener();
			ipc.on(HEADLESS_MACRO_CHANNELS.cancel, handler);
			return () => { ipc.removeListener(HEADLESS_MACRO_CHANNELS.cancel, handler); };
		},
	});
}

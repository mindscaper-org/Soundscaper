/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdtempSync, writeSync } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { HEADLESS_MACRO_USAGE, parseHeadlessMacroArguments, readHeadlessMacroSource } from './headless-macro-arguments.ts';
import { HEADLESS_MACRO_CHANNELS } from './headless-macro-ipc.ts';

interface HeadlessApplication {
	setPath(name: 'appData' | 'userData' | 'sessionData' | 'crashDumps', value: string): void;
	setAppLogsPath(path: string): void;
	readonly commandLine: { appendSwitch(name: string, value: string): void };
}

interface HeadlessIpc {
	handle(channel: string, callback: () => unknown): void;
	on(channel: string, callback: (event: unknown, value: unknown) => void): void;
	sendToRenderer(channel: string, value: null): boolean;
	exit(code: number): Promise<void>;
}

const HEADLESS_OZONE_SWITCH = '--ozone-platform=headless';
const STARTUP_TIMEOUT_MS = 90_000;
const CANCELLATION_TIMEOUT_MS = 20_000;
const ROW_STATUSES = new Set(['started', 'completed', 'failed', 'cancelled', 'skipped']);

function errorText(value: unknown): string {
	return (value instanceof Error ? value.message : String(value)).slice(0, 1000);
}

function writeLine(fd: number, line: string): void {
	try { writeSync(fd, `${line}\n`); } catch { /* A closed output pipe cannot prevent shutdown. */ }
}

/** A one-shot launch gets a private desktop profile and path grants from the invoking terminal. */
export function prepareHeadlessMacroLaunch(options: Readonly<{
	argv: readonly string[]; cwd: string; productId: string; app: HeadlessApplication; platform: NodeJS.Platform;
}>) {
	const { app, platform, argv } = options;
	const ozoneSelected = platform === 'linux' && argv.at(-1) === HEADLESS_OZONE_SWITCH;
	let args;
	try {
		args = parseHeadlessMacroArguments(ozoneSelected ? argv.slice(0, -1) : argv, options.cwd);
		if (args === null) return null;
		if (options.productId !== 'soundscaper') throw new Error('Macro scripts require Soundscaper desktop.');
	} catch (error) {
		writeLine(2, errorText(error));
		writeLine(2, HEADLESS_MACRO_USAGE);
		process.exit(2);
	}
	if (args.kind === 'help') {
		writeLine(1, HEADLESS_MACRO_USAGE);
		process.exit(0);
	}

	if (platform === 'linux' && !ozoneSelected && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
		// Chromium selects Ozone before later app.commandLine changes take effect.
		// Exec preserves the terminal streams, signal target and job exit status.
		if (!process.execve) throw new Error('Displayless Soundscaper requires Electron with execve support.');
		process.execve(process.execPath, [...process.argv, HEADLESS_OZONE_SWITCH], process.env);
	}

	const profile = mkdtempSync(join(tmpdir(), 'soundscaper-run-'));
	app.setPath('appData', profile);
	app.setPath('userData', profile);
	app.setPath('sessionData', profile);
	app.setPath('crashDumps', profile);
	app.setAppLogsPath(profile);
	app.commandLine.appendSwitch('user-data-dir', profile);
	let claimed = false;
	let returnCode = 0;
	let settled = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let interrupt: ((code: number) => void) | undefined;
	const onInterrupt = () => interrupt?.(130);
	const onTerminate = () => interrupt?.(143);

	const needsInteraction = async (): Promise<never> => { throw new Error('This operation requires an interactive desktop session.'); };
	return {
		dialog: { showMessageBox: needsInteraction, showOpenDialog: needsInteraction, showSaveDialog: needsInteraction },
		files: {
			async audioInputs(): Promise<readonly string[]> {
				for (const path of args.inputs) {
					if (!(await stat(path)).isFile()) throw new TypeError(`Input must be a regular audio file: ${path}`);
				}
				return args.inputs;
			},
			async outputDirectory(): Promise<string> {
				await mkdir(args.outputDirectory, { recursive: true });
				return args.outputDirectory;
			},
		},
		interrupt(): boolean {
			if (settled || !interrupt) return false;
			onInterrupt();
			return true;
		},
		register({ handle, on, sendToRenderer, exit }: HeadlessIpc): void {
			const settle = (code: number, message?: unknown): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				if (message !== undefined) writeLine(2, JSON.stringify({ error: errorText(message) }));
				void exit(returnCode || code).catch(error => writeLine(2, JSON.stringify({ error: errorText(error) })));
			};
			timer = setTimeout(() => settle(1, 'The macro runner did not start.'), STARTUP_TIMEOUT_MS);
			interrupt = (code: number) => {
				if (returnCode !== 0 || settled) return;
				returnCode = code;
				clearTimeout(timer);
				if (!claimed || !sendToRenderer(HEADLESS_MACRO_CHANNELS.cancel, null)) settle(code);
				else timer = setTimeout(() => settle(code, 'The macro runner did not finish cancelling.'), CANCELLATION_TIMEOUT_MS);
			};
			process.on('SIGINT', onInterrupt);
			process.on('SIGTERM', onTerminate);

			handle(HEADLESS_MACRO_CHANNELS.claim, async () => {
				if (claimed || settled) throw new Error('This macro job is already claimed.');
				claimed = true;
				const source = await readHeadlessMacroSource(args.script);
				if (!settled && !returnCode) clearTimeout(timer);
				return { name: basename(args.script), source, format: args.format };
			});
			on(HEADLESS_MACRO_CHANNELS.row, (_event, value) => {
				if (settled || !claimed || !value || typeof value !== 'object') return;
				const row = value as Record<string, unknown>;
				if (typeof row.name !== 'string' || typeof row.status !== 'string' || !ROW_STATUSES.has(row.status)) return;
				writeLine(1, JSON.stringify({ name: row.name.slice(0, 500), status: row.status,
					...(typeof row.output === 'string' ? { output: row.output.slice(0, 500) } : {}),
					...(typeof row.message === 'string' ? { message: errorText(row.message) } : {}) }));
			});
			on(HEADLESS_MACRO_CHANNELS.finish, (_event, value) => {
				if (settled || !value || typeof value !== 'object') return;
				const result = value as Record<string, unknown>;
				if (claimed && result.ok === true) settle(0);
				else if (result.ok === false) settle(1, typeof result.error === 'string' ? result.error : undefined);
			});
		},
		async cleanup(): Promise<void> {
			settled = true;
			clearTimeout(timer);
			process.off('SIGINT', onInterrupt);
			process.off('SIGTERM', onTerminate);
			await rm(profile, { recursive: true, force: true, maxRetries: 3 });
		},
	};
}

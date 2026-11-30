/* SPDX-License-Identifier: AGPL-3.0-only */

import type { utilityProcess } from 'electron/main';

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { readTracktionEffectState } from './tracktion-effect-state-files.ts';
import { createTracktionOfflineRender, type TracktionAiDenoiseHost, type TracktionOfflineEffectHost, type TracktionOfflineEffectRender } from './tracktion-offline-effects.ts';
import {
	inspectTracktionReply, tracktionCommandTimeout, tracktionEffectCommandScope, TracktionRejectedCommand, type TracktionCommand, type TracktionReply,
} from './tracktion-peer-contract.ts';
import type { TracktionLaunch } from './tracktion-peer.ts';

const READY_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_MS = 4_000;

function launchArguments(options: TracktionLaunch): string[] {
	return [
		options.mode, options.executable, options.projectDirectory,
		options.stateDirectory, options.exchangeDirectory, String(options.mode === 'create' ? options.sampleRate : 0),
		...(options.clipboardDirectory === undefined ? [] : [options.clipboardDirectory]),
	];
}

/** Main supplies an authenticated executable and already granted storage roots. */
export async function startTracktionUtilitySession(fork: typeof utilityProcess.fork, entry: string, options: TracktionLaunch,
	effects?: TracktionOfflineEffectHost, denoise?: TracktionAiDenoiseHost) {
	const child = fork(entry, launchArguments(options), { serviceName: 'soundscaper-tracktion' });
	return await bindTracktionUtility(child, effects, denoise).start(options);
}

/** Start the supervisor while the requested playback Edit is being staged. */
export function prepareTracktionUtilitySession(fork: typeof utilityProcess.fork, entry: string,
	effects?: TracktionOfflineEffectHost, denoise?: TracktionAiDenoiseHost) {
	const child = fork(entry, [], { serviceName: 'soundscaper-tracktion' });
	const utility = bindTracktionUtility(child, effects, denoise);
	return { start: (options: TracktionLaunch) => utility.start(options, launchArguments(options)), close: utility.close };
}

function bindTracktionUtility(child: ReturnType<typeof utilityProcess.fork>, effects?: TracktionOfflineEffectHost,
	denoise?: TracktionAiDenoiseHost) {

	let sequence = 0;
	let started = false;
	let exited = false;
	let closed = false;
	let pending: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined;
	let effectRender: TracktionOfflineEffectRender | undefined;
	let playbackEffects: TracktionOfflineEffectRender | undefined;
	let effectInFlight = false;
	let closing: Promise<void> | undefined;
	let cancelService: (() => void) | undefined;
	const exit = deferred<void>();

	function cancelEffectService(): void {
		cancelService?.();
		cancelService = undefined;
	}

	function fail(error: Error): void {
		closed = true;
		cancelEffectService();
		pending?.reject(error);
		pending = undefined;
		if (!exited) child.kill();
	}

	child.once('spawn', () => {
		if (closed) child.kill();
	});
	child.on('error', () => { fail(new Error('The Tracktion utility process failed.')); });
	child.once('exit', (code) => {
		exited = true;
		closed = true;
		cancelEffectService();
		pending?.reject(new Error(`The Tracktion utility exited with code ${String(code)}.`));
		pending = undefined;
		void Promise.resolve(playbackEffects?.dispose()).catch(console.error).then(exit.resolve);
	});

	child.on('message', (value: unknown) => {
		if (closed) return;
		try {
			if (!pending) throw new TypeError('The Tracktion utility sent an unsolicited message.');
			const ready = sequence === 0;
			const envelope = readClosedDomainRecord(value, 'Tracktion utility response',
				['kind', 'sequence', 'reply', 'request'], ['kind']);
			if (envelope.kind === 'effect') {
				readClosedDomainRecord(value, 'Tracktion utility effect request', ['kind', 'sequence', 'request']);
				if (!effectRender || effectInFlight || envelope.sequence !== sequence) {
					throw new TypeError('The Tracktion utility sent an unexpected effect request.');
				}
				effectInFlight = true;
				const renderPending = pending;
				const renderSequence = sequence;
				void effectRender.respond(envelope.request).then((reply) => {
					effectInFlight = false;
					if (!closed && pending === renderPending) child.postMessage({ kind: 'effectReply', sequence: renderSequence, reply });
				}).catch((error: unknown) => { fail(error instanceof Error ? error : new Error('Invalid Tracktion effect request.')); });
				return;
			}
			if (effectInFlight) throw new TypeError('The Tracktion utility finished before its effect request.');
			readClosedDomainRecord(value, 'Tracktion utility reply', ready ? ['kind'] : ['kind', 'sequence', 'reply']);
			if (ready ? envelope.kind !== 'ready' : envelope.kind !== 'reply' || envelope.sequence !== sequence) {
				throw new TypeError('The Tracktion utility replied out of sequence.');
			}
			const current = pending;
			pending = undefined;
			current.resolve(envelope.reply);
		} catch (error) {
			fail(error instanceof Error ? error : new Error('Invalid Tracktion utility reply.'));
		}
	});

	async function waitForReply(milliseconds: number, send?: () => void): Promise<unknown> {
		const slot = deferred<unknown>();
		pending = slot;
		const timer = setTimeout(() => { fail(new Error('The Tracktion utility timed out.')); }, milliseconds);
		timer.unref();
		try {
			send?.();
			return await slot.promise;
		} catch (error) {
			// A synchronous postMessage failure leaves the slot otherwise unsettled.
			if (pending === slot) pending = undefined;
			fail(error instanceof Error ? error : new Error('The Tracktion utility failed.'));
			throw error;
		} finally {
			clearTimeout(timer);
		}
	}

	let busy = false;
	let clientBusy = false;
	let preparedEffects = false;
	let playing = false;
	let service: Promise<void> | undefined;
	let loadEffectState: ((digest: string) => Promise<Uint8Array>) | undefined;
	async function send<Command extends TracktionCommand>(command: Command): Promise<TracktionReply<Command>> {
		if (closed) throw new Error('The Tracktion utility is closed.');
		if (busy) throw new Error('The Tracktion utility already has a command in flight.');
		busy = true;
		sequence += 1;
		const scope = tracktionEffectCommandScope(command);
		try {
			if (scope === 'playback') effectRender = playbackEffects ??= createTracktionOfflineRender(effects, loadEffectState, scope, denoise);
			if (scope === 'render') effectRender = createTracktionOfflineRender(effects, loadEffectState, scope, denoise);
			const reply = await waitForReply(tracktionCommandTimeout(command) + 1_000, () => {
				child.postMessage({ kind: 'request', sequence, command });
			});
			return inspectTracktionReply(reply, command);
		} catch (error) {
			if (!(error instanceof TracktionRejectedCommand)) {
				fail(error instanceof Error ? error : new Error('Invalid Tracktion command result.'));
			}
			throw error;
		} finally {
			try { if (scope === 'render') await effectRender?.dispose(); }
			finally {
				effectRender = undefined;
				busy = false;
			}
		}
	}

	function scheduleEffectService(backlog = false): void {
		if (!preparedEffects || !playing || closed || clientBusy || service || cancelService) return;
		const run = () => {
			cancelService = undefined;
			let processed = false;
			service = send({ kind: 'servicePlaybackEffects' }).then(reply => {
				playing = reply.playing;
				processed = reply.processed !== 0;
			}, (error: unknown) => {
				fail(error instanceof Error ? error : new Error('The Tracktion playback effect service stopped.'));
			}).finally(() => {
				service = undefined;
				scheduleEffectService(processed);
			});
		};
		if (backlog) {
			const task = setImmediate(run).unref();
			cancelService = () => clearImmediate(task);
		} else {
			const task = setTimeout(run, 1).unref();
			cancelService = () => clearTimeout(task);
		}
	}

	async function request<Command extends TracktionCommand>(command: Command): Promise<TracktionReply<Command>> {
		if (clientBusy) throw new Error('The Tracktion utility already has a command in flight.');
		clientBusy = true;
		cancelEffectService();
		try {
			await service;
			const reply = await send(command);
			if (command.kind === 'preparePlaybackEffects') preparedEffects = reply === true;
			if (reply && typeof reply === 'object' && 'playing' in reply && typeof reply.playing === 'boolean') playing = reply.playing;
			return reply;
		} finally {
			clientBusy = false;
			scheduleEffectService();
		}
	}

	function close(): Promise<void> {
		if (closing) return closing;
		if (exited) return exit.promise;
		cancelEffectService();
		if (!started || pending) fail(new Error('The Tracktion utility closed before finishing its current work.'));
		if (!closed) {
			closed = true;
			try { child.postMessage({ kind: 'close' }); }
			catch { fail(new Error('The Tracktion utility could not be closed cleanly.')); }
		}
		const timer = setTimeout(() => { if (!exited) child.kill(); }, CLOSE_TIMEOUT_MS);
		timer.unref();
		closing = exit.promise.finally(() => { clearTimeout(timer); });
		return closing;
	}

	async function start(options: TracktionLaunch, args?: string[]) {
		if (closed || started) throw new Error('The Tracktion utility cannot open another Edit.');
		started = true;
		loadEffectState = options.allowSavedEffectState ? digest => readTracktionEffectState(options.projectDirectory, digest) : undefined;
		await waitForReply(READY_TIMEOUT_MS, args && (() => {
			function sendLaunch() {
				if (closed) return;
				try { child.postMessage(args); }
				catch { fail(new Error('The Tracktion utility could not receive its Edit.')); }
			}
			if (child.pid !== undefined) sendLaunch();
			else child.once('spawn', sendLaunch);
		}));
		return Object.freeze({ request, close, completion: exit.promise, get stopped() { return closed; } });
	}

	return { start, close };
}

function deferred<Value>() {
	let resolve!: (value: Value) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<Value>((complete, fail) => {
		resolve = complete;
		reject = fail;
	});
	return { promise, resolve, reject };
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomBytes } from 'node:crypto';
import { MessageChannelMain, type MessagePortMain, type WebContents } from 'electron/main';

import { AI_DENOISE_RATE, type AiDenoiseBlock, type AiDenoiseRequest } from '../src/common/editor/first-party-effects/ai-denoise/contract.ts';
import { createTracktionAiDenoiseInstance, type TracktionAiDenoisePort } from './tracktion-ai-denoise.ts';
import type { TracktionAiDenoiseHost } from './tracktion-offline-effects.ts';

export interface TracktionModelPorts {
	open(request: AiDenoiseRequest, port: MessagePortMain, owner: WebContents): Promise<void>;
	close(sessionId: string): void;
}

export function tracktionAiDenoiseHost(model: TracktionModelPorts, owner: WebContents,
	documentLifetime: () => AbortSignal): TracktionAiDenoiseHost {
	return async (channelCount, rate) => {
		const signal = documentLifetime();
		signal.throwIfAborted();
		const sessionId = randomBytes(20).toString('hex');
		const { port1, port2 } = new MessageChannelMain();
		const client = ownModelPort(port1, signal, () => model.close(sessionId));
		try {
			await Promise.all([client.ready, model.open({
				sessionId, sampleRate: AI_DENOISE_RATE, channelCount,
			}, port2, owner)]);
			return createTracktionAiDenoiseInstance(client, rate, channelCount);
		} catch (error) {
			await client.close();
			throw error;
		}
	};
}

function ownModelPort(port: MessagePortMain, signal: AbortSignal, revoke: () => void): TracktionAiDenoisePort & { ready: Promise<unknown> } {
	let closed = false;
	let pending: { type: string; resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout } | undefined;

	function finish(error: Error): void {
		if (closed) return;
		closed = true;
		signal.removeEventListener('abort', abort);
		const current = pending;
		pending = undefined;
		if (current) { clearTimeout(current.timer); current.reject(error); }
		port.close();
		revoke();
	}
	function abort(): void { finish(new Error('The Tracktion denoising document closed.')); }
	function wait(type: string, timeout: number, input?: object): Promise<unknown> {
		return new Promise((resolve, reject) => {
			if (closed || pending) { reject(new Error('The Tracktion denoising port is unavailable.')); return; }
			const timer = setTimeout(() => finish(new Error('The Tracktion denoising port timed out.')), timeout).unref();
			pending = { type, resolve, reject, timer };
			try { if (input) port.postMessage(input); }
			catch { finish(new Error('The Tracktion denoising port rejected its input.')); }
		});
	}

	port.on('close', () => finish(new Error('The Tracktion denoising helper closed.')));
	port.on('message', ({ data }: { data: unknown }) => {
		const type = (data as { type?: unknown } | null)?.type;
		const current = pending;
		if (!current || type !== current.type) {
			finish(new Error('The Tracktion denoising helper did not produce the requested audio.'));
			return;
		}
		clearTimeout(current.timer);
		pending = undefined;
		current.resolve(data);
	});
	signal.addEventListener('abort', abort, { once: true });
	const ready = wait('ready', 32_000);
	port.start();
	return {
		ready,
		process: (block: AiDenoiseBlock) => wait('block', 2_000, block),
		async reset() { await wait('reset', 2_000, { type: 'reset' }); },
		async close() { finish(new Error('The Tracktion denoising insert closed.')); },
	};
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ChunkAudioNodeFactory } from './clip-scheduler.ts';

interface Entry {
	readonly factory: ChunkAudioNodeFactory;
	readonly channelCount: number;
	readonly node: AudioWorkletNode;
}

const MAXIMUM_IDLE_NODES = 8;
const idleByContext = new WeakMap<BaseAudioContext, Entry[]>();
const faulted = new WeakSet<AudioWorkletNode>();

export async function acquireClipStreamWorklet(context: BaseAudioContext, factory: ChunkAudioNodeFactory,
	channelCount: number): Promise<AudioWorkletNode> {
	const idle = idleByContext.get(context);
	const index = idle?.findIndex(entry => entry.factory === factory && entry.channelCount === channelCount) ?? -1;
	if (index >= 0 && idle) {
		const entry = idle.splice(index, 1)[0]!;
		if (!faulted.has(entry.node)) return entry.node;
		retireWorklet(entry.node);
	}
	const node = await factory(context, { channelCount });
	node.addEventListener?.('processorerror', () => { faulted.add(node); }, { once: true });
	return node;
}

export function releaseClipStreamWorklet(context: BaseAudioContext, factory: ChunkAudioNodeFactory,
	channelCount: number, node: AudioWorkletNode, reusable: boolean): void {
	if (!reusable || context.state === 'closed' || faulted.has(node)) { retireWorklet(node); return; }
	let idle = idleByContext.get(context);
	if (!idle) { idle = []; idleByContext.set(context, idle); }
	if (idle.length < MAXIMUM_IDLE_NODES) idle.push({ factory, channelCount, node });
	else retireWorklet(node);
}

function retireWorklet(node: AudioWorkletNode): void {
	try { node.port.postMessage({ type: 'dispose-output' }); }
	catch { node.port.close?.(); }
}

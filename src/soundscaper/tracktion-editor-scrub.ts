/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineScrubAuditioner } from '../common/editor/engine/runtime-types.ts';
import type { TracktionProjectBridge } from './tracktion-project-contract.ts';
import { startTracktionScrub } from './tracktion-transport.ts';

type ReadRange = Parameters<EngineScrubAuditioner>[0];
type Gesture = {
	abort: AbortController;
	range: ReadRange;
	session?: string | null;
	pending?: Promise<boolean>;
	fallbackReady?: boolean;
};

/** A cold drag can move while Tracktion is staging the Edit. Only its latest cursor starts audio. */
export function createTracktionEditorScrub(bridge: TracktionProjectBridge,
	open: (signal: AbortSignal) => Promise<string | null>,
	serialize: <Value>(action: () => Promise<Value>) => Promise<Value>,
	prepareFallback: (signal: AbortSignal) => Promise<void>) {
	let gesture: Gesture | undefined;

	async function audition(request: ReadRange): Promise<boolean> {
		const current = gesture ??= { abort: new AbortController(), range: request };
		current.range = request;
		if (current.pending) return await current.pending;
		const { signal } = current.abort;
		current.pending = serialize(async () => {
			if (signal.aborted) return true;
			if (current.session === undefined) current.session = await open(signal);
			if (signal.aborted) return true;
			const sessionId = current.session;
			if (!sessionId) {
				if (!current.fallbackReady) await prepareFallback(signal);
				if (signal.aborted) return true;
				current.fallbackReady = true;
				return false;
			}
			await startTracktionScrub(bridge, sessionId, () => current.range(), signal);
			return true;
		});
		try { return await current.pending; }
		catch (error) { if (!signal.aborted) throw error; return true; }
		finally { delete current.pending; }
	}

	function end(retireDevice = true): void {
		const previous = gesture;
		if (!previous) return;
		gesture = undefined;
		previous.abort.abort();
		if (!retireDevice) return;
		void serialize(async () => {
			if (previous.session) await bridge.request({ kind: 'stop', sessionId: previous.session });
		}).catch(console.error);
	}

	return { audition, end };
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeParameterAddress } from '../common/editor/parameter-address.ts';
import { tracktionStripToken } from './tracktion-automation-contract.ts';
import type { TracktionTransportCommand } from './tracktion-project-contract.ts';

type Preview = Extract<TracktionTransportCommand, { kind: 'setAutomationPreview' }>;
type PreviewRequest = Preview & Readonly<{ sessionId: string }>;

/** Send the newest fader value per strip without building a queue of slider events. */
export function createTracktionAutomationPreview(bridge: Readonly<{ request(command: PreviewRequest): Promise<unknown> }>, getSessionId: () => string | null,
	serialize: (run: () => Promise<void>) => Promise<void>) {
	const pending = new Map<string, PreviewRequest>();
	const previews = new Map<string, PreviewRequest>();
	let draining = false;

	function set(sessionId: string, target: unknown, value: number): boolean {
		const strip = previewStrip(target);
		if (!strip) return false;
		const { key, id, ...address } = strip;
		const previous = previews.get(key);
		if (previous?.sessionId === sessionId && previous.value === value) return true;
		const command = { kind: 'setAutomationPreview', sessionId, ...address, stripId: previous?.stripId ?? tracktionStripToken(id), value } as const;
		previews.set(key, command);
		send(key, command);
		return true;
	}

	function restore(target: unknown): boolean {
		const strip = previewStrip(target);
		const preview = strip && previews.get(strip.key);
		if (!preview) return false;
		clear(strip.key, preview);
		return true;
	}

	function clearAll(): void {
		for (const [key, preview] of previews) clear(key, preview);
	}

	function clear(key: string, preview: PreviewRequest): void {
		previews.delete(key);
		send(key, { ...preview, value: null });
	}

	function send(key: string, command: PreviewRequest): void {
		pending.set(key, command);
		if (draining) return;
		draining = true;
		void serialize(async () => {
			try {
				for (const [key, command] of pending) {
					pending.delete(key);
					if (getSessionId() !== command.sessionId) continue;
					try { await bridge.request(command); }
					catch (error) {
						if (previews.get(key) === command) previews.delete(key);
						if (getSessionId() === command.sessionId) console.error(error);
					}
				}
			} finally { draining = false; }
		}).catch(console.error);
	}

	return { set, restore, clearAll };
}

function previewStrip(target: unknown) {
	const address = normalizeParameterAddress(target);
	if (address.kind !== 'strip' || address.strip.kind === 'master' || address.parameterId === 'mute') return null;
	const parameter = address.parameterId === 'gain' ? 'gainDb' : 'pan';
	const { id, kind: stripKind } = address.strip;
	return { key: JSON.stringify([stripKind, id, parameter]), id, stripKind, parameter } as const;
}

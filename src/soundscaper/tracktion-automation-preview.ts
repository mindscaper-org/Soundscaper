/* SPDX-License-Identifier: AGPL-3.0-only */

import { projectEffectRacks } from '../common/editor/engine/project-effects.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import { normalizeParameterAddress } from '../common/editor/parameter-address.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';
import { isTracktionFilterControl, isTracktionResonantFilter, tracktionFilterToken, type FilterAddress } from './tracktion-filter-contract.ts';
import type { TracktionTransportCommand } from './tracktion-project-contract.ts';

type Preview = Extract<TracktionTransportCommand, { kind: 'setAutomationPreview' | 'setRoutingPreview' | 'setFilterPreview' }>;
type PreviewRequest = Preview & Readonly<{ sessionId: string }>;

/** Coalesce live overrides by address before they cross the playback bridge. */
export function createTracktionAutomationPreview(bridge: Readonly<{ request(command: PreviewRequest): Promise<unknown> }>, getSessionId: () => string | null,
	serialize: (run: () => Promise<void>) => Promise<void>, canPreviewFilter: (address: FilterAddress) => boolean = () => false) {
	const pending = new Map<string, PreviewRequest>();
	const previews = new Map<string, PreviewRequest>();
	let draining = false;

	function set(sessionId: string, target: unknown, value: number): boolean {
		const address = previewAddress(target);
		if (!address || (address.type === 'filter' && !canPreviewFilter(address.address))) return false;
		const { key } = address;
		const previous = previews.get(key);
		if (previous?.sessionId === sessionId && previous.value === value) return true;
		const command: PreviewRequest = previous ? { ...previous, sessionId, value }
			: address.type === 'edge' ? { kind: 'setRoutingPreview', sessionId, edgeId: tracktionAutomationToken(address.id), value }
			: address.type === 'filter' ? { kind: 'setFilterPreview', sessionId, filterId: tracktionFilterToken(address.address.strip, address.address.effectId),
				control: address.control, value }
				: { kind: 'setAutomationPreview', sessionId, parameter: address.parameter, value,
					...(address.strip.kind === 'master' ? { stripKind: 'master', stripId: null } as const
						: { stripKind: address.strip.kind, stripId: tracktionAutomationToken(address.strip.id) }) };
		previews.set(key, command);
		send(key, command);
		return true;
	}

	function restore(target: unknown): boolean {
		const address = previewAddress(target);
		if (!address) return false;
		const preview = previews.get(address.key);
		if (!preview) return false;
		clear(address.key, preview);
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

function previewAddress(target: unknown) {
	const address = normalizeParameterAddress(target);
	if (address.kind === 'edge') return { type: 'edge', key: JSON.stringify(['edge', address.edgeId]), id: address.edgeId } as const;
	if (address.kind === 'effect' && address.elementId === undefined && isTracktionFilterControl(address.parameterId)) {
		const { strip, effectId, parameterId: control } = address;
		return { type: 'filter', key: JSON.stringify(['filter', strip.kind, 'id' in strip ? strip.id : null, effectId, control]), address, control } as const;
	}
	if (address.kind !== 'strip' || address.parameterId === 'mute') return null;
	const parameter = address.parameterId === 'gain' ? 'gainDb' : 'pan';
	const { strip } = address;
	return { type: 'strip', key: JSON.stringify([strip.kind, 'id' in strip ? strip.id : null, parameter]), strip, parameter } as const;
}

export function hasTracktionResonantFilter(project: EngineProject | undefined, { strip, effectId }: FilterAddress): boolean {
	const id = strip.kind === 'master' ? null : strip.id;
	for (const { scope, targetId, effects } of projectEffectRacks(project)) {
		if (targetId !== id || (strip.kind === 'mixer-node' ? (scope !== 'group' && scope !== 'send') : strip.kind !== scope)) continue;
		return effects.some(effect => effect.id === effectId && isTracktionResonantFilter(effect.type)
			&& effect.enabled !== false && effect.bypassed !== true);
	}
	return false;
}

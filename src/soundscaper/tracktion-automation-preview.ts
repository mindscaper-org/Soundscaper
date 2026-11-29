/* SPDX-License-Identifier: AGPL-3.0-only */

import { projectEffectRacks } from '../common/editor/engine/project-effects.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import { normalizeParameterAddress, type ParameterAddress } from '../common/editor/parameter-address.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';
import { isTracktionFilterControl, isTracktionResonantFilter, tracktionFilterToken } from './tracktion-filter-contract.ts';
import type { TracktionTransportCommand } from './tracktion-project-contract.ts';
import { isTracktionCompressorControl, tracktionRackEffectId } from './tracktion-rack-settings-contract.ts';

type EffectAddress = Extract<ParameterAddress, { kind: 'effect' }>;
type Preview = Extract<TracktionTransportCommand, { kind: 'setAutomationPreview' | 'setRoutingPreview' | 'setFilterPreview' | 'setCompressorPreview' }>;
type PreviewRequest = Preview & Readonly<{ sessionId: string }>;

/** Coalesce live overrides by address before they cross the playback bridge. */
export function createTracktionAutomationPreview(bridge: Readonly<{ request(command: PreviewRequest): Promise<unknown> }>, getSessionId: () => string | null,
	serialize: (run: () => Promise<void>) => Promise<void>, canPreviewEffect: (address: EffectAddress) => boolean = () => false) {
	const pending = new Map<string, PreviewRequest>();
	const previews = new Map<string, PreviewRequest>();
	let draining = false;

	function set(sessionId: string, target: unknown, value: number): boolean {
		const address = previewAddress(target);
		if (!address || ((address.type === 'filter' || address.type === 'compressor') && !canPreviewEffect(address.address))) return false;
		const { key } = address;
		const previous = previews.get(key);
		if (previous?.sessionId === sessionId && previous.value === value) return true;
		const command = previous ? { ...previous, sessionId, value } : { ...previewCommand(address), sessionId, value };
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
	if (address.kind === 'effect' && address.elementId === undefined) {
		const { strip, effectId, parameterId: control } = address;
		const key = JSON.stringify(['effect', strip.kind, 'id' in strip ? strip.id : null, effectId, control]);
		if (isTracktionFilterControl(control)) return { type: 'filter', key, address, control } as const;
		if (isTracktionCompressorControl(control)) return { type: 'compressor', key, address, control } as const;
	}
	if (address.kind !== 'strip' || address.parameterId === 'mute') return null;
	const parameter = address.parameterId === 'gain' ? 'gainDb' : 'pan';
	const { strip } = address;
	return { type: 'strip', key: JSON.stringify([strip.kind, 'id' in strip ? strip.id : null, parameter]), strip, parameter } as const;
}

function previewCommand(target: NonNullable<ReturnType<typeof previewAddress>>) {
	switch (target.type) {
	case 'edge': return { kind: 'setRoutingPreview', edgeId: tracktionAutomationToken(target.id) } as const;
	case 'filter': return { kind: 'setFilterPreview', filterId: tracktionFilterToken(target.address.strip, target.address.effectId), control: target.control } as const;
	case 'compressor': {
		const { strip, effectId } = target.address;
		return { kind: 'setCompressorPreview', rackId: tracktionRackEffectId(strip.kind, 'id' in strip ? strip.id : null, effectId), control: target.control } as const;
	}
	case 'strip': return { kind: 'setAutomationPreview', parameter: target.parameter,
		...(target.strip.kind === 'master' ? { stripKind: 'master', stripId: null } as const
			: { stripKind: target.strip.kind, stripId: tracktionAutomationToken(target.strip.id) }) } as const;
	}
}

export function hasTracktionEffectAutomationPreview(project: EngineProject | undefined, { strip, effectId, parameterId }: EffectAddress): boolean {
	const id = strip.kind === 'master' ? null : strip.id;
	for (const { scope, targetId, effects } of projectEffectRacks(project)) {
		if (targetId !== id || (strip.kind === 'mixer-node' ? (scope !== 'group' && scope !== 'send') : strip.kind !== scope)) continue;
		return effects.some(effect => effect.id === effectId
			&& (effect.type === 'compressor' ? isTracktionCompressorControl(parameterId)
				: isTracktionResonantFilter(effect.type) && isTracktionFilterControl(parameterId))
			&& effect.enabled !== false && effect.bypassed !== true);
	}
	return false;
}

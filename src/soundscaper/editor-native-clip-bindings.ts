/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { inactiveTrackPlaylistClips, retainedClipEffectRacks } from '../common/editor/commands/retained-clip-effect-racks.ts';
import { normalizeNativePluginEffect } from '../common/editor/native-plugin-effect.ts';
import type { SoundscaperNativePluginState } from './editor-native-plugin-state.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

export function nativePluginSlotKey(scope: string, ownerId: unknown, effectId: unknown): string {
	return JSON.stringify([scope, ownerId ?? null, effectId]);
}

export function* inactiveNativeClipBindings(project: unknown) {
	for (const clip of inactiveTrackPlaylistClips(project)) {
		if (clip.kind !== 'audio' || !Array.isArray(clip.effects)) continue;
		for (const raw of clip.effects as unknown[]) {
			if (raw === null || typeof raw !== 'object' || !('type' in raw) || raw.type !== 'native-plugin') continue;
			yield { clip, effect: normalizeNativePluginEffect(raw) };
		}
	}
}

/** A copied clip gets independent saved state, including when duplicating a playlist in place. */
export function forkNativeClipBindings(previous: SoundscaperProject, project: SoundscaperProject,
	playlist?: Readonly<{ trackId: string; id: string }>) {
	const addedSlots = new Set<string>();
	if (!previous.nativePluginStates.length || (!playlist && previous.clips === project.clips)) return { project, addedSlots };
	const track = playlist && project.tracks.find(candidate => candidate.id === playlist.trackId);
	const playlistClips = new Set(track?.type === 'audio' ? track.clipIds : []);
	const previousClips = new Set(previous.clips.map(({ id }) => id));
	const visit = (id: string) => !previousClips.has(id) || playlistClips.has(id);
	if (!project.clips.some(clip => clip.kind === 'audio' && visit(clip.id)
		&& clip.effects?.some(effect => effect.type === 'native-plugin'))) return { project, addedSlots };

	const states = new Map(previous.nativePluginStates.map(state => [state.instanceId, state]));
	const witnesses = new Map<string, string>();
	for (const rack of retainedClipEffectRacks(previous)) {
		if (!Array.isArray(rack)) continue;
		for (const raw of rack as unknown[]) {
			if (raw === null || typeof raw !== 'object' || !('type' in raw) || raw.type !== 'native-plugin') continue;
			const effect = normalizeNativePluginEffect(raw);
			witnesses.set(effect.params.instanceId, serializedBinding(effect));
		}
	}
	const encoder = new TextEncoder();
	const occupied = new Set(project.nativePluginStates.map(({ instanceId }) => instanceId));
	const forked: SoundscaperNativePluginState[] = [];
	const clips = project.clips.map(clip => {
		if (clip.kind !== 'audio' || !visit(clip.id) || !clip.effects?.length) return clip;
		let changed = false;
		const effects = clip.effects.map(raw => {
			if (raw.type !== 'native-plugin') return raw;
			const effect = normalizeNativePluginEffect(raw);
			const original = effect.params.instanceId;
			const state = states.get(original);
			if (!state || serializedBinding(effect) !== witnesses.get(original)) return raw;
			const slot = nativePluginSlotKey('clip', clip.id, effect.id);
			const instanceId = `native-clip-${bytesToHex(sha256(encoder.encode(JSON.stringify([slot, original, playlist?.id]))))}`;
			if (occupied.has(instanceId)) throw new Error('A copied native clip plug-in instance conflicts with an existing instance.');
			occupied.add(instanceId);
			addedSlots.add(slot);
			forked.push({ ...state, instanceId });
			changed = true;
			return { ...effect, params: { ...effect.params, instanceId } };
		});
		return changed ? { ...clip, effects } : clip;
	});
	return { project: forked.length ? { ...project, clips, nativePluginStates: [...project.nativePluginStates, ...forked] } : project, addedSlots };
}

function serializedBinding({ id: _id, ...binding }: ReturnType<typeof normalizeNativePluginEffect>): string {
	return JSON.stringify(binding);
}

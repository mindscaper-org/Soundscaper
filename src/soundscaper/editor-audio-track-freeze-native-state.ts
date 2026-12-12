/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { DataRecord } from './editor-audio-track-freeze-values.ts';
import type { SoundscaperNativePluginState } from './editor-native-plugin-state.ts';

const STATE_DIGEST_KEY = 'soundscaper.audio-freeze.native-state-sha256-v1';

/** Product-owned custody for vendor state outside the shared V1 insert digest. */
export function soundscaperFreezeNativeStateDigest(project: DataRecord, track: DataRecord): string | null {
	const instanceIds = activeNativeInstanceIds(track);
	if (!instanceIds.length) return null;
	return digestNativeStates(instanceIds, nativeStates(project));
}

export function soundscaperFreezeNativeStateMatches(project: DataRecord, track: DataRecord): boolean {
	const extensions = track.opaqueExtensions as DataRecord | undefined;
	if (!extensions || !Object.hasOwn(extensions, STATE_DIGEST_KEY)) return true;
	const digest = extensions[STATE_DIGEST_KEY];
	return typeof digest === 'string' && digest === soundscaperFreezeNativeStateDigest(project, track);
}

export function assertSoundscaperFreezeNativeStateCurrent(project: DataRecord, trackId: string): void {
	const track = tracks(project).find(candidate => candidate.id === trackId);
	if (track && !soundscaperFreezeNativeStateMatches(project, track)) {
		throw new RangeError('The audio freeze native plug-in state changed since the render.');
	}
}

export function updateSoundscaperFreezeNativeState(
	draft: Record<string, unknown>, trackId: string, operation: 'install' | 'clear',
): void {
	mapTracks(draft, (track) => track.id === trackId
		? withBoundDigest(track, operation === 'install' ? soundscaperFreezeNativeStateDigest(draft, track) : null)
		: track);
}

/** Give a legacy freeze its before-edit identity, so undo and reopen can distinguish the two bodies. */
export function preserveLegacySoundscaperFreezeNativeState(
	draft: Record<string, unknown>, previous: DataRecord, instanceId: string,
): void {
	const previousStates = nativeStates(previous);
	if (JSON.stringify(nativeStateIdentity(previousStates.find(state => state.instanceId === instanceId)))
		=== JSON.stringify(nativeStateIdentity(nativeStates(draft).find(state => state.instanceId === instanceId)))) return;
	const affected = new Map<string, string>();
	for (const track of tracks(previous)) {
		if (!Object.hasOwn(track, 'audioFreeze')
			|| Object.hasOwn(track.opaqueExtensions as DataRecord, STATE_DIGEST_KEY)) continue;
		const ids = activeNativeInstanceIds(track);
		if (ids.includes(instanceId)) affected.set(track.id as string, digestNativeStates(ids, previousStates));
	}
	if (affected.size) {
		mapTracks(draft, (track) => {
			const digest = affected.get(track.id as string);
			return digest ? withBoundDigest(track, digest) : track;
		});
	}
}

function activeNativeInstanceIds(track: DataRecord): readonly string[] {
	if (track.type !== 'audio' || track.effectsActive === false || !Array.isArray(track.effects)) return [];
	return (track.effects as readonly DataRecord[]).flatMap((effect) => {
		if (effect.type !== 'native-plugin' || effect.enabled === false || effect.bypassed === true) return [];
		const instanceId = (effect.params as DataRecord | undefined)?.instanceId;
		return typeof instanceId === 'string' ? [instanceId] : [];
	});
}

function digestNativeStates(ids: readonly string[], states: readonly SoundscaperNativePluginState[]): string {
	const byId = new Map(states.map(state => [state.instanceId, state]));
	const payload = ids.map(instanceId => [instanceId, nativeStateIdentity(byId.get(instanceId))]);
	return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(payload))));
}

function nativeStateIdentity(state: SoundscaperNativePluginState | undefined) {
	return state ? [
		state.format, state.stablePluginId, state.binarySha256,
		state.stateBody.sha256, state.stateBody.byteLength, state.enabled, state.bypassed,
	] as const : null;
}

function nativeStates(project: DataRecord): readonly SoundscaperNativePluginState[] {
	return Array.isArray(project.nativePluginStates) ? project.nativePluginStates as readonly SoundscaperNativePluginState[] : [];
}

function tracks(project: DataRecord): readonly DataRecord[] {
	return project.tracks as readonly DataRecord[];
}

function mapTracks(draft: Record<string, unknown>, transform: (track: DataRecord) => DataRecord): void {
	const current = tracks(draft);
	const next = current.map(transform);
	if (next.some((track, index) => track !== current[index])) draft.tracks = next;
}

function withBoundDigest(track: DataRecord, digest: string | null): DataRecord {
	const previous = track.opaqueExtensions as DataRecord;
	if (digest === null ? !Object.hasOwn(previous, STATE_DIGEST_KEY) : previous[STATE_DIGEST_KEY] === digest) return track;
	const opaqueExtensions = { ...previous };
	if (digest === null) delete opaqueExtensions[STATE_DIGEST_KEY];
	else opaqueExtensions[STATE_DIGEST_KEY] = digest;
	return { ...track, opaqueExtensions };
}

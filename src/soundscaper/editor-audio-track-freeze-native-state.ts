/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { DataRecord } from './editor-audio-track-freeze-values.ts';
import type { SoundscaperNativePluginState } from './editor-native-plugin-state.ts';

const STATE_DIGEST_KEY = 'soundscaper.audio-freeze.native-state-sha256-v1';
const LEGACY_STATE_DIGESTS_KEY = 'soundscaper.audio-freeze.legacy-native-state-sha256-v1';
const encoder = new TextEncoder();

/** Product-owned custody for vendor state outside the shared V1 insert digest. */
export function soundscaperFreezeNativeStateDigest(project: DataRecord, track: DataRecord): string | null {
	const instanceIds = activeNativeInstanceIds(track);
	if (!instanceIds.length) return null;
	return digestNativeStates(instanceIds, nativeStates(project));
}

export function soundscaperFreezeNativeStateMatches(project: DataRecord, track: DataRecord): boolean {
	const extensions = track.opaqueExtensions as DataRecord | undefined;
	if (!extensions) return true;
	if (Object.hasOwn(extensions, STATE_DIGEST_KEY)) {
		const digest = extensions[STATE_DIGEST_KEY];
		return typeof digest === 'string' && digest === soundscaperFreezeNativeStateDigest(project, track);
	}
	if (!Object.hasOwn(extensions, LEGACY_STATE_DIGESTS_KEY)) return true;
	const beforeEdits = legacyStateDigests(extensions);
	if (!beforeEdits) return false;
	const states = nativeStates(project);
	return activeNativeInstanceIds(track).every(id => !Object.hasOwn(beforeEdits, id)
		|| beforeEdits[id] === hashIdentity(nativeStateIdentity(states.find(state => state.instanceId === id))));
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

/** Keep the first known body of each insert that may become active again in the saved V1 rack. */
export function preserveLegacySoundscaperFreezeNativeState(
	draft: Record<string, unknown>, previous: DataRecord, instanceId: string,
): void {
	const previousState = nativeStates(previous).find(state => state.instanceId === instanceId);
	if (JSON.stringify(nativeStateIdentity(previousState))
		=== JSON.stringify(nativeStateIdentity(nativeStates(draft).find(state => state.instanceId === instanceId)))) return;
	const affected = new Map<string, string>();
	for (const track of tracks(previous)) {
		if (!Object.hasOwn(track, 'audioFreeze') || !nativeInstanceIds(track, false).includes(instanceId)) continue;
		const extensions = track.opaqueExtensions as DataRecord;
		if (Object.hasOwn(extensions, STATE_DIGEST_KEY)
			|| Object.hasOwn(legacyStateDigests(extensions) ?? {}, instanceId)) continue;
		// The legacy digest is checked only when this insert is active. Account for
		// a temporarily bypassed rack slot without making its new body authoritative.
		const state = previousState && !activeNativeInstanceIds(track).includes(instanceId)
			? { ...previousState, enabled: true, bypassed: false } : previousState;
		affected.set(track.id as string, hashIdentity(nativeStateIdentity(state)));
	}
	if (affected.size) {
		mapTracks(draft, (track) => {
			const digest = affected.get(track.id as string);
			if (!digest) return track;
			const extensions = track.opaqueExtensions as DataRecord;
			return {
				...track, opaqueExtensions: {
					...extensions,
					[LEGACY_STATE_DIGESTS_KEY]: { ...legacyStateDigests(extensions), [instanceId]: digest },
				},
			};
		});
	}
}

function activeNativeInstanceIds(track: DataRecord): readonly string[] {
	return nativeInstanceIds(track, true);
}

function nativeInstanceIds(track: DataRecord, activeOnly: boolean): readonly string[] {
	if (track.type !== 'audio' || !Array.isArray(track.effects) || activeOnly && track.effectsActive === false) return [];
	return (track.effects as readonly DataRecord[]).flatMap((effect) => {
		if (effect.type !== 'native-plugin' || activeOnly && (effect.enabled === false || effect.bypassed === true)) return [];
		const instanceId = (effect.params as DataRecord | undefined)?.instanceId;
		return typeof instanceId === 'string' ? [instanceId] : [];
	});
}

function legacyStateDigests(extensions: DataRecord): DataRecord | null {
	const value = extensions[LEGACY_STATE_DIGESTS_KEY];
	return value && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

function digestNativeStates(ids: readonly string[], states: readonly SoundscaperNativePluginState[]): string {
	const byId = new Map(states.map(state => [state.instanceId, state]));
	const payload = ids.map(instanceId => [instanceId, nativeStateIdentity(byId.get(instanceId))]);
	return hashIdentity(payload);
}

function hashIdentity(payload: unknown): string {
	return bytesToHex(sha256(encoder.encode(JSON.stringify(payload))));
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
	const alreadyBound = digest === null ? !Object.hasOwn(previous, STATE_DIGEST_KEY) : previous[STATE_DIGEST_KEY] === digest;
	if (alreadyBound && !Object.hasOwn(previous, LEGACY_STATE_DIGESTS_KEY)) return track;
	const opaqueExtensions = { ...previous };
	delete opaqueExtensions[LEGACY_STATE_DIGESTS_KEY];
	if (digest === null) delete opaqueExtensions[STATE_DIGEST_KEY];
	else opaqueExtensions[STATE_DIGEST_KEY] = digest;
	return { ...track, opaqueExtensions };
}

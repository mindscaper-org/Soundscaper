/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { DataRecord } from './editor-audio-track-freeze-values.ts';
import type { SoundscaperNativePluginState } from './editor-native-plugin-state.ts';
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';

const STATE_DIGEST_KEY = 'soundscaper.audio-freeze.native-state-sha256-v1';
const LEGACY_STATE_DIGESTS_KEY = 'soundscaper.audio-freeze.legacy-native-state-sha256-v1';
const encoder = new TextEncoder();

/** Product-owned custody for vendor state outside the shared V1 insert digest. */
export function soundscaperFreezeNativeStateDigest(
	project: DataRecord, track: DataRecord, clips = ownedClipRecords(project, track),
): string | null {
	return nativeStateDigest(project, track, activeClipNativeInstanceIds(clips));
}

function nativeStateDigest(
	project: DataRecord, track: DataRecord, clipInstances: readonly string[], loadIndex?: () => NativeStateIndex,
): string | null {
	const trackInstances = activeNativeInstanceIds(track);
	if (!trackInstances.length && !clipInstances.length) return null;
	const shared = loadIndex?.();
	if (shared) return digestIndexedNativeStates(trackInstances, clipInstances, shared.byId);
	const owned = new Set(trackInstances);
	for (const id of clipInstances) owned.add(id);
	const byId = new Map<string, SoundscaperNativePluginState>();
	for (const state of nativeStates(project)) {
		if (owned.has(state.instanceId)) byId.set(state.instanceId, state);
	}
	return digestIndexedNativeStates(trackInstances, clipInstances, byId);
}

export function soundscaperFreezeNativeStateMatches(
	project: DataRecord, track: DataRecord, clips = ownedClipRecords(project, track),
): boolean {
	return nativeStateMatches(project, track, clips);
}

type NativeStateIndex = ReturnType<typeof indexNativeStates>;

export function createFreezeNativeStateMatcher(project: DataRecord) {
	let indexed: NativeStateIndex | undefined;
	const index = () => indexed ??= indexNativeStates(project);
	return (track: DataRecord, clips: readonly DataRecord[]) => nativeStateMatches(project, track, clips, index);
}

function nativeStateMatches(
	project: DataRecord,
	track: DataRecord,
	clips: readonly DataRecord[],
	loadIndex?: () => NativeStateIndex,
): boolean {
	const extensions = track.opaqueExtensions as DataRecord | undefined;
	const clipInstances = activeClipNativeInstanceIds(clips);
	if (extensions && Object.hasOwn(extensions, STATE_DIGEST_KEY)) {
		const digest = extensions[STATE_DIGEST_KEY];
		return typeof digest === 'string' && digest === nativeStateDigest(project, track, clipInstances, loadIndex);
	}
	// An older receipt without the digest cannot establish the state of a clip insert.
	if (clipInstances.length) return false;
	if (!extensions || !Object.hasOwn(extensions, LEGACY_STATE_DIGESTS_KEY)) return true;
	const beforeEdits = legacyStateDigests(extensions);
	if (!beforeEdits) return false;
	const states = loadIndex ? undefined : nativeStates(project);
	return activeNativeInstanceIds(track).every(id => {
		if (!Object.hasOwn(beforeEdits, id)) return true;
		const indexed = loadIndex?.();
		const current = indexed ? indexed.firstDuplicates?.get(id) ?? indexed.byId.get(id)
			: states?.find(state => state.instanceId === id);
		return beforeEdits[id] === hashIdentity(nativeStateIdentity(current));
	});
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
		if (!Object.hasOwn(track, 'audioFreeze')) continue;
		const extensions = track.opaqueExtensions as DataRecord;
		if (Object.hasOwn(extensions, STATE_DIGEST_KEY)
			|| Object.hasOwn(legacyStateDigests(extensions) ?? {}, instanceId)) continue;
		if (!nativeInstanceIds(track, false).includes(instanceId)) continue;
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
	return track.type === 'audio' ? rackNativeInstanceIds(track, activeOnly) : [];
}

function activeClipNativeInstanceIds(clips: readonly DataRecord[]): readonly string[] {
	// Clip ordering is bound by the shared clip digest. Use the same state order for every clip view.
	return clips.flatMap(clip => clip.kind === 'audio' ? rackNativeInstanceIds(clip, true) : []).sort();
}

function rackNativeInstanceIds(owner: DataRecord, activeOnly: boolean): readonly string[] {
	if (!Array.isArray(owner.effects) || (activeOnly && owner.effectsActive === false)) return [];
	return (owner.effects as readonly DataRecord[]).flatMap((effect) => {
		if (effect.type !== 'native-plugin' || activeOnly && (effect.enabled === false || effect.bypassed === true)) return [];
		const instanceId = (effect.params as DataRecord | undefined)?.instanceId;
		return typeof instanceId === 'string' ? [instanceId] : [];
	});
}

function ownedClipRecords(project: DataRecord, track: DataRecord): readonly DataRecord[] {
	if (!Array.isArray(track.clipIds) || !track.clipIds.length || !Array.isArray(project.clips)) return [];
	const ids = new Set<unknown>(track.clipIds);
	return (project.clips as readonly DataRecord[]).filter(clip => ids.has(clip.id));
}

function legacyStateDigests(extensions: DataRecord): DataRecord | null {
	const value = extensions[LEGACY_STATE_DIGESTS_KEY];
	return isNonArrayObject(value) ? value as DataRecord : null;
}

function indexNativeStates(project: DataRecord) {
	const byId = new Map<string, SoundscaperNativePluginState>();
	let firstDuplicates: Map<string, SoundscaperNativePluginState> | undefined;
	for (const state of nativeStates(project)) {
		const id = state.instanceId;
		const previous = byId.get(id);
		if (previous && !firstDuplicates?.has(id)) {
			// Legacy observations used find, while current digests used the last map entry.
			(firstDuplicates ??= new Map()).set(id, previous);
		}
		byId.set(id, state);
	}
	return { byId, firstDuplicates };
}

function digestIndexedNativeStates(trackInstances: readonly string[], clipInstances: readonly string[],
	byId: ReadonlyMap<string, SoundscaperNativePluginState>): string {
	const rows = (ids: readonly string[]) => ids.map(instanceId => [instanceId, nativeStateIdentity(byId.get(instanceId))]);
	const trackRows = rows(trackInstances);
	// Retain the original receipt for a track-only rack. A clip-aware receipt also owns the clip rows.
	return hashIdentity(clipInstances.length ? [trackRows, rows(clipInstances)] : trackRows);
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

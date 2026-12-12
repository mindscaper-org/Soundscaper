/* SPDX-License-Identifier: AGPL-3.0-only */

import { canonicalMediaContentBlob, digestMediaContent } from '../common/media/content-digest.ts';
import { validateVideoSourceCharacteristicsV14 } from '../common/editor/source-characteristics-v14.ts';
import { isMissingMediaAssetError } from '../common/editor/storage/media-asset-load-repository.ts';
import { loadVideoTimingAsset } from '../common/editor/video-timing-storage.ts';

export interface SoundscaperRecoveryVideoStore {
	loadMediaAsset?(storageKey: string): PromiseLike<unknown>;
	getLinkedOriginalBinding?(projectId: string, sourceId: string): PromiseLike<unknown>;
	resolveLinkedVideoOriginal?(projectId: string, source: unknown): PromiseLike<Readonly<{ blob?: unknown }> | null>;
}

/** Use the existing unreported timecode value when the other source characteristics admit unchanged. */
export function repairSoundscaperRecoveryVideoTimecode(source: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> | null {
	const characteristics = source.characteristics;
	if (source.kind !== 'video' || !characteristics || typeof characteristics !== 'object' || Array.isArray(characteristics)
		|| !('startTimecode' in characteristics) || characteristics.startTimecode == null) return null;
	try { validateVideoSourceCharacteristicsV14({ sources: [source] }); return null; }
	catch { /* Check whether the timecode is the only damage to the reported characteristics. */ }
	const repaired = { ...source, characteristics: { ...characteristics, startTimecode: null } };
	try { validateVideoSourceCharacteristicsV14({ sources: [repaired] }); return repaired; }
	catch { return null; }
}

/** Preserve only readable original bytes and the timing authority those bytes require. */
export async function soundscaperRecoveryVideoAvailable(
	store: SoundscaperRecoveryVideoStore,
	project: Readonly<Record<string, unknown>>,
	source: Readonly<Record<string, unknown>>,
	videoDigests?: WeakMap<Blob, string>,
): Promise<boolean> {
	const load = store.loadMediaAsset;
	if (!load) throw new Error('Video recovery media reads are unavailable.');
	const loadMediaAsset = async (key: string): Promise<unknown> => {
		try { return await load.call(store, key); }
		catch (error) {
			if (isMissingMediaAssetError(error)) return null;
			throw error;
		}
	};
	const storageKey = typeof source.storageKey === 'string' && source.storageKey ? source.storageKey : String(source.id);
	const stored = await loadMediaAsset(storageKey);
	const bound = !stored && typeof project.id === 'string'
		&& (!store.getLinkedOriginalBinding || await store.getLinkedOriginalBinding(project.id, String(source.id)));
	const linked = bound && typeof project.id === 'string'
		? await store.resolveLinkedVideoOriginal?.(project.id, source) : null;
	const value = stored ?? linked?.blob;
	if (!value) return false;
	let blob: Blob;
	try { blob = canonicalMediaContentBlob(value); } catch { return false; }
	if (!blob.size || (typeof source.contentSha256 === 'string'
		&& await verifiedVideoDigest(stored, blob, videoDigests) !== source.contentSha256)) return false;
	if (source.timingAsset == null) return true;
	const timing = await loadVideoTimingAsset({ loadMediaAsset }, source.timingAsset,
		{ ...(typeof source.contentSha256 === 'string' ? { sourceSha256: source.contentSha256 } : {}) });
	return timing.status === 'available';
}

async function verifiedVideoDigest(stored: unknown, blob: Blob, videoDigests?: WeakMap<Blob, string>): Promise<string> {
	// An exact immutable stored Blob can share its digest. File snapshots and linked originals require fresh reads.
	const immutable = stored instanceof Blob && Object.getPrototypeOf(stored) === Blob.prototype ? stored : undefined;
	const remembered = immutable && videoDigests?.get(immutable);
	if (remembered !== undefined) return remembered;
	const digest = await digestMediaContent(blob);
	if (immutable) videoDigests?.set(immutable, digest);
	return digest;
}

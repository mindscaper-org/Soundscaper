/* SPDX-License-Identifier: AGPL-3.0-only */

import { serializeScapeProjectDocument } from '../common/editor/scape-project-document.ts';
import { PcmStorageCorruptionError } from '../common/editor/wavpack/pcm.js';
import { isSoundscaperRecoveryBlockedFailure } from './editor-project-recovery-evidence.ts';
import type { SoundscaperProjectRecoveryStore } from './editor-project-recovery-types.ts';
import { createDigest as createScapeDigest, hex as scapeHex } from '../common/media/bytes.ts';
import type { SourcePcmChunk } from '../common/editor/storage/source-read-repository.ts';
import { LinkedOriginalContentUnavailableError } from '../common/editor/storage/linked-original-content-unavailable-error.ts';
import { OWNED_SOURCE_PCM_MAXIMUM_DEPENDENCY_COUNT } from '../common/editor/storage/owned-source-pcm-read-session.ts';
import { SAMPLE_BLOCK_SOURCE_STORAGE } from '../common/editor/storage/sample-block-source.ts';
import { createLegacyRecoveryModelWaveLookup, createRecoveryModelWaveVerifier } from './editor-project-recovery-model-wave.ts';

import { soundscaperRecoveryVideoAvailable } from './editor-project-recovery-video.ts';
import type { SoundscaperRecoveryVideoStore } from './editor-project-recovery-video.ts';

type MediaReadStore = Pick<SoundscaperProjectRecoveryStore, 'readSourceChunks' | 'getSourceMetadata'> & SoundscaperRecoveryVideoStore;
const NATIVE_LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

/** Read canonical PCM and original video. Only confirmed missing/corrupt media may be omitted. */
export async function readSoundscaperRecoveryAvailableMediaSources(
	store: MediaReadStore, project: unknown, availability = new Map<string, boolean>(), videoDigests?: WeakMap<Blob, string>,
): Promise<ReadonlySet<string>> {
	serializeScapeProjectDocument(project);
	const available = new Set<string>();
	const document = record(project);
	if (!document || !Array.isArray(document.sources)) return available;
	const sources: unknown[] = document.sources;
	const legacyBitDepthFor = createLegacyRecoveryModelWaveLookup(document);
	for (const value of sources) {
		const source = record(value);
		if (!source || typeof source.id !== 'string' || (source.kind !== 'audio' && source.kind !== 'video')) continue;
		const storageKey = typeof source.storageKey === 'string' && source.storageKey ? source.storageKey : source.id;
		let cacheKey: string | null = null;
		try {
			if (source.kind === 'video') {
				if (await soundscaperRecoveryVideoAvailable(store, document, source, videoDigests)) available.add(source.id);
				continue;
			}
			const legacyWaveBitDepth = legacyBitDepthFor(source);
			const metadata = record(await store.getSourceMetadata(storageKey));
			// The existing PCM reader interprets legacy metadata without a rate as 48 kHz.
			if (!metadata || (metadata.sampleRate ?? 48_000) !== source.sampleRate
				|| (metadata.frameCount ?? metadata.frameLength) !== source.frameCount
				|| metadata.channelCount !== source.channelCount) {
				throw new PcmStorageCorruptionError('Source PCM metadata differs from its saved geometry.', 'PCM_RECORD_GEOMETRY');
			}
			const audioGeneration = recoveryAudioGeneration(metadata, storageKey);
			if (audioGeneration !== null) {
				cacheKey = JSON.stringify([source.kind, storageKey, source.frameCount, source.channelCount,
					source.sampleRate, source.contentSha256, source.timingAsset, legacyWaveBitDepth, audioGeneration]);
				const previous = availability.get(cacheKey);
				if (previous !== undefined) { if (previous) available.add(source.id); continue; }
			}
			let frames = 0;
			let nextIndex = 0;
			const digest = typeof source.contentSha256 === 'string' ? createScapeDigest() : null;
			const legacyWave = legacyWaveBitDepth === null ? null : await createRecoveryModelWaveVerifier(source, legacyWaveBitDepth);
			for await (const chunk of store.readSourceChunks(storageKey)) {
				if (chunk.index !== nextIndex || chunk.frames < 1 || !Number.isSafeInteger(chunk.frames)
					|| chunk.channels.length !== source.channelCount
					|| chunk.channels.some((channel) => channel.length !== chunk.frames)) {
					throw new PcmStorageCorruptionError('Source PCM geometry is invalid.', 'PCM_RECORD_GEOMETRY');
				}
				frames += chunk.frames;
				if (frames > Number(source.frameCount)) throw new PcmStorageCorruptionError('Source PCM exceeds its saved extent.', 'PCM_RECORD_GEOMETRY');
				if (digest) updateRecoveryPcmDigest(digest, chunk);
				legacyWave?.write(chunk.channels);
				nextIndex += 1;
			}
			if (frames !== source.frameCount) throw new PcmStorageCorruptionError('Source PCM is incomplete.', 'PCM_RECORD_GEOMETRY');
			if (digest && scapeHex(digest.digest()) !== source.contentSha256 && !legacyWave?.matches()) {
				throw new PcmStorageCorruptionError('Source PCM does not match its saved digest.', 'PCM_RECORD_DIGEST');
			}
			available.add(source.id);
			if (cacheKey !== null) availability.set(cacheKey, true);
		} catch (error) {
			const unavailable = unavailableReadFailure(error);
			if (unavailable) throw unavailable;
			if (!isConfirmedMediaDamage(error)
				&& (source.kind !== 'audio' || !await isConfirmedMissingPcmDependency(store, storageKey, error))) throw error;
			if (cacheKey !== null) availability.set(cacheKey, false);
		}
	}
	return available;
}

async function isConfirmedMissingPcmDependency(store: Pick<MediaReadStore, 'getSourceMetadata'>,
	storageKey: string, error: unknown,
): Promise<boolean> {
	const diagnostic = 'Copy-on-write source dependency ';
	if (!(error instanceof Error) || !error.message.startsWith(diagnostic) || !error.message.endsWith(' is missing.')) return false;
	const visited = new Set<string>();
	let id = storageKey;
	while (!visited.has(id) && visited.size < OWNED_SOURCE_PCM_MAXIMUM_DEPENDENCY_COUNT) {
		visited.add(id);
		const metadata = await store.getSourceMetadata(id);
		if (metadata === null) return id !== storageKey && error.message === `${diagnostic}${id} is missing.`;
		const source = record(metadata);
		if (source?.id !== id || (source.storage !== 'copy-on-write' && source.storage !== SAMPLE_BLOCK_SOURCE_STORAGE)
			|| typeof source.baseSourceId !== 'string' || !source.baseSourceId) return false;
		id = source.baseSourceId;
	}
	return false;
}

function recoveryAudioGeneration(metadata: Record<string, unknown> | null, storageKey: string): readonly unknown[] | null {
	// An unversioned record or a source with a separate base has no complete generation witness here.
	if (metadata?.id !== storageKey || metadata.baseSourceId != null
		|| typeof metadata.sourceToken !== 'string' || !metadata.sourceToken) return null;
	return [metadata.sourceToken, metadata.mediaChunkToken, metadata.mediaContentToken, metadata.mediaContentDigestVersion,
		metadata.storage, metadata.path, metadata.pcmEncodingVersion, metadata.chunkFrames];
}

/** The canonical source identity hashes each little-endian packet header and planar sample bits. */
function updateRecoveryPcmDigest(digest: ReturnType<typeof createScapeDigest>, chunk: SourcePcmChunk): void {
	const header = new Uint8Array(4);
	new DataView(header.buffer).setUint32(0, chunk.frames, true);
	digest.update(header);
	for (const channel of chunk.channels) {
		if (NATIVE_LITTLE_ENDIAN) {
			digest.update(new Uint8Array(channel.buffer, channel.byteOffset, channel.byteLength));
			continue;
		}
		const bits = new Uint32Array(channel.buffer, channel.byteOffset, channel.length);
		const bytes = new Uint8Array(channel.byteLength);
		const view = new DataView(bytes.buffer);
		for (const [index, value] of bits.entries()) view.setUint32(index * 4, value, true);
		digest.update(bytes);
	}
}

function isConfirmedMediaDamage(error: unknown): boolean {
	if (isSoundscaperRecoveryBlockedFailure(error)) return false;
	if (error instanceof PcmStorageCorruptionError) return true;
	if (error instanceof LinkedOriginalContentUnavailableError) return true;
	if (!(error instanceof Error)) return false;
	return error.name === 'NotFoundError' || ('code' in error && error.code === 'ENOENT')
		|| /^(?:The requested (?:local )?audio source (?:could not be found|is missing)\.|Source storage chunk \d+ (?:is missing|does not exist)\.|The local audio source (?:is truncated|contains an invalid chunk)\.|The immutable source dependency graph contains a cycle\.|A derived source replacement points beyond its base source\.|The OPFS PCM packet is truncated\.)$/u.test(error.message);
}

function unavailableReadFailure(error: unknown): Error | null {
	const seen = new Set<unknown>();
	let current = error;
	while (current instanceof Error && !seen.has(current)) {
		seen.add(current);
		if (isSoundscaperRecoveryBlockedFailure(current) || current.name === 'TimeoutError'
			|| /(?:storage|database|worker|codec client|PCM generation|OPFS file|PCM read view).*?(?:unavailable|closed|changed|released|failed|not initialized)/iu.test(current.message)) return current;
		current = current.cause;
	}
	return null;
}
function record(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

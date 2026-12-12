/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	createTransientAnalysisPcmAccess,
	type TransientAnalysisPcmSource,
	type TransientAnalysisPcmStore,
} from '../common/editor/controller/analysis/transient-analysis-pcm-access.ts';
import { sameStoredSourceIdentity, type StorageRecord } from '../common/editor/storage/media-records.ts';
import {
	createLegacyRecoveryModelWaveLookup, createRecoveryModelWaveVerifier, legacyRecoveryModelWaveBitDepth,
	type LegacyModelWaveBitDepth,
} from './editor-project-recovery-model-wave.ts';

type DataRecord = Readonly<Record<string, unknown>>;
type WaveDepthLookup = ReturnType<typeof createLegacyRecoveryModelWaveLookup>;

export interface FreezePcmAuthority extends StorageRecord {
	readonly id: string;
}

interface FreezePcmDigest {
	readonly contentSha256: string;
	readonly legacyWaveBitDepth: LegacyModelWaveBitDepth | null;
}

export interface VerifiedFreezePcm extends FreezePcmDigest {
	readonly authority: FreezePcmAuthority;
}

/** Bind a verified freeze input or render to the stored PCM generation. */
export function createSoundscaperFreezePcmAccess(store: TransientAnalysisPcmStore) {
	const pcm = createTransientAnalysisPcmAccess({ store });
	return Object.freeze({ hashSourceContent, verifySource, createInputVerifier, sourcesAreCurrent, dispose: pcm.dispose });

	async function hashSourceContent(
		projectId: string,
		source: DataRecord,
		signal?: AbortSignal,
		inputProject?: DataRecord,
	): Promise<string> {
		const result = await hashPcmContent(projectId, source, signal, inputProject ? value => legacyRecoveryModelWaveBitDepth(inputProject, value) : undefined);
		return result.contentSha256;
	}

	async function hashPcmContent(
		projectId: string,
		source: DataRecord,
		signal?: AbortSignal,
		bitDepthFor?: WaveDepthLookup,
	): Promise<FreezePcmDigest> {
		if (!source || typeof source !== 'object' || Array.isArray(source)) {
			throw new TypeError('audio freeze PCM source must be a record.');
		}
		const readSignal = signal ?? new AbortController().signal;
		readSignal.throwIfAborted();
		const bitDepth = bitDepthFor?.(source) ?? null;
		const legacyWave = bitDepth === null ? null : await createRecoveryModelWaveVerifier(source, bitDepth);
		const actual = await pcm.resolveSourceSha256(
			projectId, { ...source, contentSha256: undefined } as TransientAnalysisPcmSource,
			readSignal, legacyWave?.write,
		);
		if (Object.hasOwn(source, 'contentSha256') && source.contentSha256 !== undefined
			&& source.contentSha256 !== actual) {
			// Legacy model audio retains the authenticated WAV identity used by the freeze record.
			if (typeof source.contentSha256 === 'string' && legacyWave?.matches()) {
				return { contentSha256: source.contentSha256, legacyWaveBitDepth: bitDepth };
			}
			throw new Error(`Stored PCM for ${String(source.id)} does not match its project digest.`);
		}
		return { contentSha256: actual, legacyWaveBitDepth: null };
	}

	function verifySource(
		projectId: string,
		source: DataRecord,
		signal?: AbortSignal,
		inputProject?: DataRecord,
	): Promise<VerifiedFreezePcm> {
		return verifyPcmSource(projectId, source, signal, inputProject ? value => legacyRecoveryModelWaveBitDepth(inputProject, value) : undefined);
	}

	async function verifyPcmSource(
		projectId: string,
		source: DataRecord,
		signal?: AbortSignal,
		bitDepthFor?: WaveDepthLookup,
	): Promise<VerifiedFreezePcm> {
		const storageId = source.storageKey ?? source.id;
		if (typeof storageId !== 'string' || !storageId || storageId.trim() !== storageId) {
			throw new TypeError('A source storage key is required for freeze PCM verification.');
		}
		const authority = await readAuthority(storageId, signal);
		if (!authority) throw new Error(`Stored PCM for ${String(source.id)} is unavailable.`);
		const proof = await hashPcmContent(projectId, source, signal, bitDepthFor);
		return Object.freeze({ ...proof, authority });
	}

	/** Share exact legacy receipts only among tracks in the same verification pass. */
	function createInputVerifier(projectId: string, project: DataRecord, signal?: AbortSignal) {
		const bitDepthFor = createLegacyRecoveryModelWaveLookup(project);
		const legacyReceipts = new Map<string, VerifiedFreezePcm>();
		return async (source: DataRecord): Promise<VerifiedFreezePcm> => {
			const bitDepth = bitDepthFor(source);
			if (bitDepth === null) return await verifyPcmSource(projectId, source, signal);
			const key = JSON.stringify([source.id, source.storageKey, source.frameCount, source.channelCount,
				source.chunkFrames, source.sampleRate, source.byteLength, source.contentSha256, bitDepth]);
			const cached = legacyReceipts.get(key);
			if (cached && await sourcesAreCurrent([cached.authority], signal)) return cached;
			const verified = await verifyPcmSource(projectId, source, signal, () => bitDepth);
			legacyReceipts.set(key, verified);
			return verified;
		};
	}

	async function sourcesAreCurrent(authorities: readonly FreezePcmAuthority[], signal?: AbortSignal,
		observed?: Map<string, FreezePcmAuthority | null>): Promise<boolean> {
		for (const authority of authorities) {
			signal?.throwIfAborted();
			let current = observed?.get(authority.id);
			if (current === undefined) {
				current = await readAuthority(authority.id, signal);
				observed?.set(authority.id, current);
			}
			if (!current || !sameStoredSourceIdentity(current, authority)
				|| current.mediaChunkToken !== authority.mediaChunkToken || current.mediaContentToken !== authority.mediaContentToken
				|| current.sampleRate !== authority.sampleRate || current.frameCount !== authority.frameCount
				|| current.channelCount !== authority.channelCount || current.chunkFrames !== authority.chunkFrames) return false;
		}
		return true;
	}

	async function readAuthority(id: string, signal?: AbortSignal): Promise<FreezePcmAuthority | null> {
		signal?.throwIfAborted();
		const metadata = await store.getSourceMetadata(id);
		signal?.throwIfAborted();
		if (!metadata || metadata.id !== id) return null;
		const { sourceToken, mediaChunkToken, mediaContentToken, baseSourceId, storage, path, pcmEncodingVersion,
			sampleRate, frameCount, channelCount, chunkFrames } = metadata;
		return Object.freeze({ id, sourceToken, mediaChunkToken, mediaContentToken, baseSourceId, storage, path,
			pcmEncodingVersion, sampleRate, frameCount, channelCount, chunkFrames });
	}
}

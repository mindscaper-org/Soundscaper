/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	createTransientAnalysisPcmAccess,
	type TransientAnalysisPcmSource,
	type TransientAnalysisPcmStore,
} from '../common/editor/controller/analysis/transient-analysis-pcm-access.ts';
import { sameStoredSourceIdentity, type StorageRecord } from '../common/editor/storage/media-records.ts';
import { createRecoveryModelWaveVerifier, legacyRecoveryModelWaveBitDepth } from './editor-project-recovery-model-wave.ts';

type DataRecord = Readonly<Record<string, unknown>>;

export interface FreezePcmAuthority extends StorageRecord {
	readonly id: string;
}

/** Bind a verified freeze input or render to the stored PCM generation. */
export function createSoundscaperFreezePcmAccess(store: TransientAnalysisPcmStore) {
	const pcm = createTransientAnalysisPcmAccess({ store });
	return Object.freeze({ hashSourceContent, verifySource, sourcesAreCurrent, dispose: pcm.dispose });

	async function hashSourceContent(
		projectId: string,
		source: DataRecord,
		signal?: AbortSignal,
		inputProject?: DataRecord,
	): Promise<string> {
		if (!source || typeof source !== 'object' || Array.isArray(source)) {
			throw new TypeError('audio freeze PCM source must be a record.');
		}
		const readSignal = signal ?? new AbortController().signal;
		readSignal.throwIfAborted();
		const bitDepth = inputProject ? legacyRecoveryModelWaveBitDepth(inputProject, source) : null;
		const legacyWave = bitDepth === null ? null : await createRecoveryModelWaveVerifier(source, bitDepth);
		const actual = await pcm.resolveSourceSha256(
			projectId, { ...source, contentSha256: undefined } as TransientAnalysisPcmSource,
			readSignal, legacyWave?.write,
		);
		if (Object.hasOwn(source, 'contentSha256') && source.contentSha256 !== undefined
			&& source.contentSha256 !== actual) {
			// Legacy model audio retains the authenticated WAV identity used by the freeze record.
			if (typeof source.contentSha256 === 'string' && legacyWave?.matches()) return source.contentSha256;
			throw new Error(`Stored PCM for ${String(source.id)} does not match its project digest.`);
		}
		return actual;
	}

	async function verifySource(
		projectId: string,
		source: DataRecord,
		signal?: AbortSignal,
		inputProject?: DataRecord,
	): Promise<Readonly<{ contentSha256: string; authority: FreezePcmAuthority }>> {
		const storageId = source.storageKey ?? source.id;
		if (typeof storageId !== 'string' || !storageId || storageId.trim() !== storageId) {
			throw new TypeError('A source storage key is required for freeze PCM verification.');
		}
		const authority = await readAuthority(storageId, signal);
		if (!authority) throw new Error(`Stored PCM for ${String(source.id)} is unavailable.`);
		const contentSha256 = await hashSourceContent(projectId, source, signal, inputProject);
		return Object.freeze({ contentSha256, authority });
	}

	async function sourcesAreCurrent(authorities: readonly FreezePcmAuthority[], signal?: AbortSignal): Promise<boolean> {
		for (const authority of authorities) {
			const current = await readAuthority(authority.id, signal);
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

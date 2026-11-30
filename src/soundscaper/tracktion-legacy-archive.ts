/* SPDX-License-Identifier: AGPL-3.0-only */

import { extractScapeAudio } from '../common/editor/scape-archive-media.ts';
import { readScapeArchiveEnvelope } from '../common/editor/scape-archive-envelope.ts';
import { extractScapeVideo, SCAPE_VIDEO_MAXIMUM_CHUNK_BYTES } from '../common/editor/scape-archive-video.ts';
import { ScapeAudioChunkBudget } from '../common/editor/scape-expanded-byte-budget.ts';
import { indexScapeProjectAssets } from '../common/editor/scape-project-assets.ts';
import { parseScapeProjectDocument } from '../common/editor/scape-project-document.ts';
import { withScapeProjectInput, type ScapeProjectInput } from '../common/editor/scape-project-input.ts';
import { createWavStreamEncoder, inspectWavLayout } from '../common/editor/wav.js';
import { verifyScapeAssetBytes, verifyScapeExtractedAsset } from '../common/scape/asset-bytes.ts';
import { PROJECT_SCHEMA_VERSION, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import { SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND, validateSoundscaperScapeNativePluginStateAssets } from './editor-native-plugin-state-scape.ts';
import { buildLegacyTracktionEdit } from './tracktion-legacy-edit.ts';
import { maximumTracktionEditBytes } from './tracktion-legacy-edit-xml.ts';
import type { TracktionEditProjection } from './tracktion-edit-projection.ts';
import { tracktionSavedPluginStatePath } from './tracktion-saved-plugin-projection.ts';

export { stageTracktionPlaybackPcm } from './tracktion-playback-pcm.ts';

interface LegacyProjectOutput {
	writeFile(path: string, write: (append: (bytes: Uint8Array) => Promise<void>) => Promise<void>, byteLength: number): Promise<void>;
}

/** Write into the caller's unpublished project directory. The caller owns rollback. */
export async function stageLegacyTracktionArchive(
	input: ScapeProjectInput, output: LegacyProjectOutput, signal?: AbortSignal, maximumExpandedBytes?: number, projection?: TracktionEditProjection,
): Promise<{ channelCount: number; hasAiDenoise: boolean }> {
	return await withScapeProjectInput(input, signal, async (entries) => {
		const limits = maximumExpandedBytes === undefined ? {} : { maximumExpandedBytes };
		const { manifest, projectText, entryByName, expandedByteBudget } = await readScapeArchiveEnvelope(entries, limits, signal,
			projection?.renderNativePlugins ? [SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND] : []);
		const encoder = new TextEncoder();
		verifyScapeAssetBytes(encoder.encode(projectText), manifest.project, 'Soundscaper project document');
		if (manifest.project.schemaFamily !== SOUNDSCAPER_PROJECT_SCHEMA_FAMILY || manifest.project.schemaVersion !== PROJECT_SCHEMA_VERSION) {
			throw new Error('Choose a Soundscaper family-v1 project archive.');
		}
		const project = parseScapeProjectDocument(projectText, { currentProjectSchemaFamily: SOUNDSCAPER_PROJECT_SCHEMA_FAMILY });
		const { validateSoundscaperProject } = await import('./editor-project-validation.ts');
		if (!validateSoundscaperProject(project)) throw new Error('The Soundscaper project is invalid.');
		const { edit, media, effectStateBodies, hasAiDenoise, omitMedia } = buildLegacyTracktionEdit(project, projection);
		const editBytes = encoder.encode(edit);
		if (editBytes.length > maximumTracktionEditBytes) throw new Error('The converted Tracktion Edit exceeds 16 MiB.');
		const assets = indexScapeProjectAssets(project, manifest);
		if (effectStateBodies.size) {
			const { descriptors } = validateSoundscaperScapeNativePluginStateAssets(project, manifest);
			for (const descriptor of descriptors) {
				if (!effectStateBodies.has(descriptor.sourceId)) continue;
				const entry = entryByName.get(descriptor.entry);
				if (!entry || entry.uncompressedSize !== descriptor.size) throw new Error('The Tracktion plug-in state body is missing or changed.');
				await output.writeFile(tracktionSavedPluginStatePath(descriptor.sha256), async (append) => {
					let bytesWritten = 0;
					const extracted = await extractScapeVideo(entry, {
						maximumChunkBytes: SCAPE_VIDEO_MAXIMUM_CHUNK_BYTES,
						get bytesWritten() { return bytesWritten; },
						async write(bytes) { await append(bytes); bytesWritten += bytes.byteLength; },
						async commit() { return {}; },
						async abort() {},
					}, signal, expandedByteBudget);
					verifyScapeExtractedAsset(descriptor, extracted.digest, extracted.size, descriptor.sourceId);
				}, descriptor.size);
			}
		}
		const audioChunkBudget = new ScapeAudioChunkBudget();
		for (const [id, { source, path }] of media) {
			signal?.throwIfAborted();
			const asset = assets.get(id);
			const entry = asset && entryByName.get(asset.entry);
			if (!asset || !entry || asset.encoding !== 'audio-f32le-chunks-v1') {
				throw new Error(`The Soundscaper archive must include the audio for ${source.name}.`);
			}
			if (omitMedia(id)) {
				// Authenticate the source even when audition scope or inline notes leave it outside the Edit.
				const extracted = await extractScapeAudio(entry, { write: async () => undefined }, source, signal, expandedByteBudget, audioChunkBudget);
				verifyScapeExtractedAsset(asset, extracted.digest, extracted.size, source.name);
				continue;
			}
			const format = { sampleRate: source.sampleRate, channelCount: source.channelCount, totalFrames: source.frameCount, float: true };
			await output.writeFile(path, async (append) => {
				const wave = createWavStreamEncoder({ ...format, collect: false, onChunk: append });
				await wave.settled();
				const extracted = await extractScapeAudio(entry, {
					async write(channels) {
						wave.write(channels);
						await wave.settled();
					},
				}, source, signal, expandedByteBudget, audioChunkBudget);
				verifyScapeExtractedAsset(asset, extracted.digest, extracted.size, source.name);
				wave.finalize();
				await wave.settled();
			}, inspectWavLayout(format).byteLength);
		}
		signal?.throwIfAborted();
		await output.writeFile('project.tracktionedit', (append) => append(editBytes), editBytes.byteLength);
		return { channelCount: Math.max(2, project.masterChannels), hasAiDenoise };
	});
}

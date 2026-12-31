/* SPDX-License-Identifier: AGPL-3.0-only */

import { ERR_INVALID_CRC32 } from '@zip.js/zip.js/index-native.js';
import { recoveryRecord as record } from './editor-project-recovery-values.ts';
import { createDigest, digestBytes, hex } from '../common/media/bytes.ts';
import { awaitScapeOperation, awaitScapeReadOperation, throwIfScapeAborted } from '../common/scape/abort.ts';
import { verifyScapeAssetBytes, verifyScapeExtractedAsset } from '../common/scape/asset-bytes.ts';
import type { ScapeArchiveEntry, ScapeAssetDescriptor } from '../common/scape/archive-envelope.ts';
import { readScapeArchiveEnvelope } from '../common/editor/scape-archive-envelope.ts';
import type { ScapeArchiveLimits } from '../common/scape/archive-limits.ts';
import type { ScapeArchiveReaderFactory, ScapeArchiveByteSourceReaderFactory } from '../common/editor/scape-archive-reader.ts';
import { isDesktopScapeArchiveByteSource } from '../common/editor/desktop-scape-archive-byte-source.ts';
import { decodeParsedScapeProjectDocument, serializeScapeProjectDocument } from '../common/editor/scape-project-document.ts';
import { withScapeProjectInput, type ScapeProjectInput } from '../common/editor/scape-project-input.ts';
import { classifyProjectSchemaIdentity } from '../common/editor/project-schema-identity.ts';
import { createProjectCopyDocument } from '../common/editor/storage/project-copy-document.ts';
import { createStableId } from '../common/editor/project.js';
import type { ProjectRecoveryChange } from '../common/editor/project-recovery-reason.ts';
import type { FileSizeWarningOptions } from '../common/editor/controller/shared/file-size-warning.ts';
import { isProjectOpenRecoveryBlocked } from '../common/editor/controller/document/project-open-recovery.ts';
import type { ScapeProjectAssetExtension } from '../common/editor/scape-project-asset-extension.ts';
import {
	ASSISTANCE_TRANSCRIPT_SCAPE_ENCODING_V1, ASSISTANCE_TRANSCRIPT_SCAPE_KIND_V1,
} from '../common/editor/assistance/transcript-scape-asset-extension-v1.ts';
import { extractScapeAudio, scapeAudioSourceLayout, type ScapeAudioSource } from '../common/editor/scape-archive-media.ts';
import { ScapeAudioChunkBudget } from '../common/editor/scape-expanded-byte-budget.ts';
import {
	SCAPE_OFFLINE_AUDIO_ENCODING, assertScapeOfflineAudioAsset, scapeOfflineAudioAsset, verifyScapeOfflineAudioAsset,
} from '../common/editor/scape-offline-audio-asset.ts';
import { EXTERNAL_MEDIA_ENCODING, externalMediaForSource, normalizeExternalMedia } from '../common/editor/desktop-external-media.ts';
import { decodeVideoTimingAsset, type VideoTimingIndex } from '../common/editor/video-timing-asset.ts';
import { normalizeVideoTimingAssetReference, VIDEO_TIMING_ASSET_MAXIMUM_BYTES } from '../common/editor/video-timing-asset-reference.ts';
import {
	SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND, soundscaperScapeNativeBodyIds,
} from './editor-native-plugin-state-scape.ts';
import { createLegacyRecoveryModelWaveLookup, createRecoveryModelWaveVerifier } from './editor-project-recovery-model-wave.ts';
import { repairSoundscaperProject, type SoundscaperProjectRepair } from './editor-project-recovery-repair.ts';
import { soundscaperRecoveryTitle } from './editor-project-copy-title.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';
import { createTtsSourceDigestRecovery } from './editor-scape-recovery-tts.ts';
import { sameJsonRepresentation } from '../common/foundation/json-representation.ts';

export interface SoundscaperScapeRecoveryOptions extends FileSizeWarningOptions {
	readonly signal?: AbortSignal;
	readonly archiveLimits?: Partial<ScapeArchiveLimits>;
	readonly archiveReaderFactory?: ScapeArchiveReaderFactory;
	readonly archiveByteSourceReaderFactory?: ScapeArchiveByteSourceReaderFactory;
	readonly projectAssetExtension?: ScapeProjectAssetExtension;
}

const encoder = new TextEncoder();
const externalDescriptorDecoder = new TextDecoder('utf-8', { fatal: true });
const AUDIO_ENCODING = 'audio-f32le-chunks-v1';
const MAXIMUM_EXTERNAL_DESCRIPTOR_BYTES = 64 * 1024;
const mediaKinds = new Set(['audio', 'video', 'video-timing']);
type TimingSummary = Pick<VideoTimingIndex, 'frameCount' | 'timescale' | 'finalFrameDurationTicks'> & Readonly<{ byteLength: number }>;
type SourceFieldRepair = Readonly<{
	field: 'kind' | 'contentSha256' | 'frameCount' | 'frameRate' | 'sourceFrameCount' | 'videoCodec'
		| 'timingAsset.byteLength' | 'timingAsset.finalFrameDurationTicks' | 'timingAsset.timescale' | 'timingDecision.rate';
	reason: string;
}>;
type SourceRepair = Readonly<{ source: Readonly<Record<string, unknown>>; changes: readonly SourceFieldRepair[] }>;
type InvalidExtensionBody = Readonly<{ asset: ScapeAssetDescriptor } & ({ error: Error } | { digest: string; size: number })>;
interface RecoveredArchiveOptions {
	readonly archiveReaderFactory: ScapeArchiveReaderFactory;
	readonly archiveByteSourceReaderFactory: ScapeArchiveByteSourceReaderFactory;
	readonly collision: 'copy';
}

/** Reuse strict archive admission and import. Only verified media enters a fresh repaired document. */
export async function recoverSoundscaperScape<Result>(
	input: ScapeProjectInput,
	options: SoundscaperScapeRecoveryOptions,
	consume: (input: ScapeProjectInput, overrides: Readonly<RecoveredArchiveOptions>) => Promise<Result>,
): Promise<(Result & { readonly recoveryChanges: readonly ProjectRecoveryChange[] }) | null> {
	const signal = options.signal;
	const assertCurrent = () => {
		throwIfScapeAborted(signal);
		options.assertCurrent?.();
	};
	assertCurrent();
	return withScapeProjectInput(input, signal, async (entries) => {
		const envelope = await readScapeArchiveEnvelope(entries, options.archiveLimits, signal,
			options.projectAssetExtension?.assetKinds, isDesktopScapeArchiveByteSource(input), options, undefined,
			{ missingAssetKinds: [...mediaKinds, SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND] });
		assertCurrent();
		verifyScapeAssetBytes(encoder.encode(envelope.projectText), envelope.manifest.project, 'project document');
		const original = record(decodeParsedScapeProjectDocument(envelope.projectDocument, 'soundscaper'));
		if (!original || classifyProjectSchemaIdentity(original, 'soundscaper').disposition !== 'current') return null;
		const ttsSourceDigests = createTtsSourceDigestRecovery(original);
		const sources: readonly unknown[] = Array.isArray(original.sources) ? original.sources : [];
		const sourcesById = new Map<string, Readonly<Record<string, unknown>>>();
		for (const value of sources) {
			const source = record(value);
			if (typeof source?.id === 'string') sourcesById.set(source.id, source);
		}
		const legacyBitDepthFor = createLegacyRecoveryModelWaveLookup(original);
		const audioChunkBudget = new ScapeAudioChunkBudget();
		const fallbackSourceIds = authoredFallbackSourceIds(original);
		const physicalEntryNames = new Set(entries.map(({ filename }) => filename));
		let originalGeometryAdmitted: boolean | undefined;
		const verifiedOfflineSourceIds = new Set<string>();
		const restoredOfflineBodies = new Map<string, ScapeArchiveEntry>();
		const verifiedAssets = new Map<string, ScapeAssetDescriptor>();
		const nativeBodies = new Map<string, { asset: ScapeAssetDescriptor; verified: boolean }>();
		let nativeBodyIdFor: ReturnType<typeof soundscaperScapeNativeBodyIds> | undefined;
		const verifiedTiming = new Map<string, TimingSummary>();
		const repairedSources = new Map<string, SourceRepair>();
		const invalidExtensionBodies: InvalidExtensionBody[] = [];
		for (const asset of envelope.manifest.assets) {
			assertCurrent();
			const nativeBodyId = asset.kind === SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND
				? (nativeBodyIdFor ??= soundscaperScapeNativeBodyIds(original))(asset) : null;
			const nativeBody = nativeBodyId ? { asset, verified: false } : null;
			if (nativeBodyId && nativeBody) nativeBodies.set(nativeBodyId, nativeBody);
			if (nativeBody && !physicalEntryNames.has(asset.entry)) {
				// A discarded snapshot can be the sole owner of an absent plug-in body.
				invalidExtensionBodies.push({ asset, error: new Error(`The Scape archive is missing ${asset.entry}.`) });
				continue;
			}
			const entry = envelope.entryByName.get(asset.entry);
			if (!entry?.getData) throw new Error('The recovery archive contains an unreadable entry.');
			const digest = createDigest();
			let size = 0, budgetFailure = false;
			const bounded = <Args extends unknown[]>(consume: (...args: Args) => void) => (...args: Args) => {
				try { consume(...args); } catch (error) { budgetFailure = true; throw error; }
			};
			const consumeBytes = bounded((length: number, label: string) => {
				envelope.expandedByteBudget.consume(length, label);
				if (length > asset.size - size) throw new RangeError('A recovery asset exceeds its declared size.');
				size += length;
			});
			try {
				const source = sourcesById.get(asset.sourceId);
				if (asset.encoding === SCAPE_OFFLINE_AUDIO_ENCODING) {
					if (source?.kind === 'audio' && !fallbackSourceIds.has(asset.sourceId)) {
						if (physicalEntryNames.has(asset.entry)) {
							await verifyScapeOfflineAudioAsset(source, asset, entry, { consume: consumeBytes }, signal);
						} else {
							// The envelope supplies a virtual missing entry for ownership and limit checks.
							if (!(originalGeometryAdmitted ??= isValidRecoveryProject(original))) continue;
							assertScapeOfflineAudioAsset(source, asset);
							const { body } = scapeOfflineAudioAsset(source);
							verifyScapeAssetBytes(body, asset, 'offline audio reference');
							consumeBytes(body.byteLength, asset.entry);
							restoredOfflineBodies.set(asset.sourceId, textEntry(asset.entry, body));
						}
						verifiedOfflineSourceIds.add(asset.sourceId);
					}
					continue;
				}
				const managedAudio = asset.kind === 'audio' && asset.encoding === AUDIO_ENCODING;
				const missingAudioKind = managedAudio && source !== undefined && source.kind === undefined
					&& !Object.hasOwn(source, 'kind') && source.contentSha256 === asset.sha256;
				if (managedAudio && source && (source.kind === 'audio' || missingAudioKind)) {
					// The manifest digest becomes canonical PCM evidence only after the framed body verifies.
					const audio = missingAudioKind ? { ...source, kind: 'audio' } : source;
					const frameCount = inferMissingAudioFrameCount(audio, asset);
					const descriptor = frameCount === null ? audio : { ...audio, frameCount };
					const needsWaveProof = typeof source.contentSha256 === 'string' && source.contentSha256 !== asset.sha256;
					const bitDepth = needsWaveProof ? legacyBitDepthFor(source) : null;
					const legacyWave = bitDepth === null ? null
						: await awaitScapeReadOperation(() => createRecoveryModelWaveVerifier(source, bitDepth), signal);
					const extracted = await extractScapeAudio(entry, { write(channels) {
						legacyWave?.write(channels);
						return Promise.resolve();
					} }, descriptor as unknown as ScapeAudioSource, signal,
						{ consume: consumeBytes }, { consume: bounded((id: string) => { audioChunkBudget.consume(id); }) });
					verifyScapeExtractedAsset(asset, extracted.digest, extracted.size, asset.entry);
					if (needsWaveProof && !legacyWave?.matches()) continue;
					if (descriptor !== source) {
						const changes: SourceFieldRepair[] = [];
						if (missingAudioKind) changes.push({ field: 'kind', reason: 'Restored the missing audio source kind from verified PCM.' });
						if (frameCount !== null) changes.push({ field: 'frameCount',
							reason: 'Restored the missing audio frame count from verified PCM packets.' });
						repairedSources.set(asset.sourceId, { source: descriptor, changes });
					}
				} else {
					const timing = asset.kind === 'video-timing';
					const external = (asset.kind === 'audio' || asset.kind === 'video') && asset.encoding === EXTERNAL_MEDIA_ENCODING;
					const captureScript = ttsSourceDigests?.requiresBody(asset);
					const maximumCapture = timing ? VIDEO_TIMING_ASSET_MAXIMUM_BYTES : external ? MAXIMUM_EXTERNAL_DESCRIPTOR_BYTES
						: captureScript ? asset.size : 0;
					const body = maximumCapture && asset.size <= maximumCapture ? new Uint8Array(asset.size) : null;
					await awaitScapeOperation(entry.getData(new WritableStream({ write(bytes) {
						signal?.throwIfAborted();
						consumeBytes(bytes.byteLength, asset.entry);
						digest.update(bytes);
						body?.set(bytes, size - bytes.byteLength);
					} }), { signal, strictness: 'strict', checkOverlappingEntry: true }), signal);
					const bodyDigest = hex(digest.digest());
					if (!mediaKinds.has(asset.kind) && (size !== asset.size || bodyDigest !== asset.sha256)) {
						// The repaired document may no longer own this body. Retain the integrity evidence until planning.
						invalidExtensionBodies.push({ asset, digest: bodyDigest, size });
						continue;
					}
					verifyScapeExtractedAsset(asset, bodyDigest, size, asset.entry);
					if (external && !matchesRecoveredExternalSource(source, body)) continue;
					if (timing && body) {
						const { frameCount, timescale, finalFrameDurationTicks } = decodeVideoTimingAsset(body);
						verifiedTiming.set(asset.sourceId, { frameCount, timescale, finalFrameDurationTicks, byteLength: size });
					}
					if (captureScript && body) await ttsSourceDigests?.authenticateBody(asset, body, signal);
				}
				verifiedAssets.set(asset.sourceId, asset);
				if (nativeBody) nativeBody.verified = true;
			} catch (error) {
				signal?.throwIfAborted();
				if (budgetFailure || isProjectOpenRecoveryBlocked(error)) throw error;
				if (nativeBody && error instanceof Error && error.message === ERR_INVALID_CRC32) invalidExtensionBodies.push({ asset, error });
				else if (!mediaKinds.has(asset.kind)) throw error;
			}
		}
		assertCurrent();
		const available = new Set<string>();
		const verifiedVideoOriginals = new Set<string>();
		for (const [id, source] of sourcesById) {
			const asset = verifiedAssets.get(id);
			if (!asset || repairedSources.has(id)) continue;
			const missingVideoKind = asset.kind === 'video' && !Object.hasOwn(source, 'kind');
			if (asset.kind !== source.kind && !missingVideoKind) continue;
			if ((source.kind === 'audio' && (asset.encoding === AUDIO_ENCODING || asset.encoding === EXTERNAL_MEDIA_ENCODING))
				|| (source.kind === 'video' && matchesRecoveredVideo(source, asset, verifiedAssets, verifiedTiming))) {
				available.add(id);
				if (asset.kind === 'video' && asset.encoding !== EXTERNAL_MEDIA_ENCODING) verifiedVideoOriginals.add(id);
			} else if (asset.kind === 'video') {
				const repaired = repairVerifiedVideoSource(source, asset, verifiedAssets, verifiedTiming);
				if (repaired) repairedSources.set(id, repaired);
			}
		}
		const verifiedAudioDigest = (id: string) => {
			const descriptor = verifiedAssets.get(id);
			return descriptor?.kind === 'audio' && descriptor.encoding === AUDIO_ENCODING ? descriptor.sha256 : null;
		};
		const hasVerifiedAudioOriginal = (id: string) => verifiedAudioDigest(id) !== null;
		const speech = ttsSourceDigests?.prepare(available, verifiedAudioDigest);
		// A verified offline descriptor retains edit geometry without proving PCM custody.
		const retainableSourceIds = new Set([...available, ...verifiedOfflineSourceIds]);
		const repairInput = speech?.project ?? original;
		const verifiedSourceGraph = validateRepairedSources(repairInput, speech?.project.sources ?? sources, repairedSources);
		let admitted: SoundscaperProjectRepair | null = null;
		if (verifiedSourceGraph) {
			for (const id of verifiedSourceGraph.changesBySource.keys()) {
				retainableSourceIds.add(id);
				if (repairedSources.get(id)?.source.kind === 'video') verifiedVideoOriginals.add(id);
			}
			if (verifiedSourceGraph.project.sources.every(({ id }) => retainableSourceIds.has(id))) {
				admitted = { project: verifiedSourceGraph.project, changes: [] };
			}
		} else admitted = speech?.admit() ?? null;
		const repaired = admitted ?? repairSoundscaperProject(verifiedSourceGraph?.project ?? repairInput, retainableSourceIds, {
			verifiedVideoOriginals,
			hasVerifiedAudioOriginal,
			hasVerifiedAudioTranscript({ sourceId, body }) {
				const descriptor = verifiedAssets.get(body.storageKey);
				return hasVerifiedAudioOriginal(sourceId)
					&& descriptor?.kind === ASSISTANCE_TRANSCRIPT_SCAPE_KIND_V1
					&& descriptor.encoding === ASSISTANCE_TRANSCRIPT_SCAPE_ENCODING_V1
					&& descriptor.entry === `assistance-transcript/${body.sha256}.json`
					&& descriptor.mimeType === body.mimeType && descriptor.size === body.byteLength
					&& descriptor.sha256 === body.sha256;
			},
			hasVerifiedNativePluginStateBody(body) {
				const native = nativeBodies.get(body.bodyId);
				return native?.verified === true && native.asset.size === body.byteLength && native.asset.sha256 === body.sha256;
			},
		});
		const retained = new Set(repaired.project.sources.map(({ id }) => id));
		const sourceChanges: ProjectRecoveryChange[] = [];
		for (const [id, repairs] of verifiedSourceGraph?.changesBySource ?? []) {
			if (retained.has(id)) sourceChanges.push(...repairs);
		}
		for (const [index, source] of repaired.project.sources.entries()) {
			if (restoredOfflineBodies.has(source.id)) sourceChanges.push(Object.freeze({
				path: `sources[${index}]`, reasonCode: 'data-reset',
				reason: 'Restored the missing offline audio reference from verified project geometry.',
			}));
		}
		const changes = speech || sourceChanges.length ? Object.freeze([
			...(speech?.retainedChanges(repaired.project) ?? []), ...sourceChanges, ...repaired.changes,
		]) : repaired.changes;
		if (!changes.length) {
			verifyExtensionBody(invalidExtensionBodies[0]);
			return null;
		}
		const project = createProjectCopyDocument(repaired.project, {
			id: createStableId('project'), title: soundscaperRecoveryTitle(repaired.project.title), timestamp: new Date().toISOString(),
		});
		const projectBytes = encoder.encode(serializeScapeProjectDocument(project));
		const timingKeys = new Set(repaired.project.sources.map(videoTimingKey).filter((key) => key !== null));
		const extension = options.projectAssetExtension;
		const extensionBodies = new Map(envelope.manifest.assets.filter(asset => extension?.assetKinds.includes(asset.kind))
			.map(asset => [asset.sourceId, asset]));
		const store = {
			getMediaAssetMetadata: (id: string) => extensionBodies.get(id) ?? null,
			getNativePluginStateBodyMetadata: (id: string) => {
				const asset = nativeBodies.get(id)?.asset;
				return asset ? { byteLength: asset.size, sha256: asset.sha256 } : null;
			},
		};
		const extensionAssets = await awaitScapeReadOperation(() => extension?.planExportAssets({ project, store, signal }), signal);
		const extensionEntries = new Map(extensionAssets?.map(asset => [asset.entry, asset.sourceId] as const));
		verifyExtensionBody(invalidExtensionBodies.find(({ asset }) => extensionEntries.has(asset.entry)));
		const assets: ScapeAssetDescriptor[] = [];
		for (const asset of envelope.manifest.assets) {
			if (mediaKinds.has(asset.kind)) {
				if ((asset.kind === 'video-timing' ? timingKeys : retained).has(asset.sourceId)) assets.push(asset);
				continue;
			}
			const sourceId = extensionEntries.get(asset.entry);
			if (sourceId === undefined) continue;
			assets.push(asset.kind === SOUNDSCAPER_SCAPE_NATIVE_PLUGIN_STATE_KIND && sourceId !== asset.sourceId ? { ...asset, sourceId } : asset);
		}
		const manifest = { ...envelope.manifest, assets,
			project: { ...envelope.manifest.project, size: projectBytes.byteLength, sha256: digestBytes(projectBytes) } };
		const names = new Set(assets.map(({ entry }) => entry));
		const recoveredEntries = entries.filter(({ filename }) => names.has(filename));
		for (const [id, entry] of restoredOfflineBodies) {
			if (retained.has(id)) recoveredEntries.push(entry);
		}
		recoveredEntries.push(textEntry('project.json', projectBytes), textEntry('manifest.json', encoder.encode(JSON.stringify(manifest))));
		const openRecoveredArchive = () => ({
			async *getEntriesGenerator() { yield* recoveredEntries; return true; },
			async close() {},
		});
		assertCurrent();
		const result = await consume(input, { archiveReaderFactory: openRecoveredArchive,
			archiveByteSourceReaderFactory: openRecoveredArchive, collision: 'copy' });
		return Object.freeze({ ...result, recoveryChanges: changes });
	}, { blob: options.archiveReaderFactory, byteSource: options.archiveByteSourceReaderFactory });
}

function authoredFallbackSourceIds(project: Readonly<Record<string, unknown>>): ReadonlySet<string> {
	const requirements = record(project.featureRequirements)?.requirements;
	const sourceIds = new Set<string>();
	if (!Array.isArray(requirements)) return sourceIds;
	for (const value of requirements) {
		const requirement = record(value);
		const sourceId = record(requirement?.fallback)?.sourceId;
		if (requirement?.disposition === 'rendered-fallback' && typeof sourceId === 'string') sourceIds.add(sourceId);
	}
	return sourceIds;
}

function verifyExtensionBody(body: InvalidExtensionBody | undefined) {
	if (!body) return;
	if ('error' in body) throw body.error;
	verifyScapeExtractedAsset(body.asset, body.digest, body.size, body.asset.entry);
}

function matchesRecoveredExternalSource(source: Readonly<Record<string, unknown>> | undefined, body: Uint8Array | null) {
	if (!source || !body) return false;
	const expected = externalMediaForSource(source);
	const actual = normalizeExternalMedia(JSON.parse(externalDescriptorDecoder.decode(body)) as unknown);
	return expected !== null && sameJsonRepresentation(expected, actual);
}

/** Propose the only frame count the managed PCM layout can encode at this byte length. */
function inferMissingAudioFrameCount(source: Readonly<Record<string, unknown>>, asset: ScapeAssetDescriptor) {
	if (source.kind !== 'audio' || Object.hasOwn(source, 'frameCount') || source.contentSha256 !== asset.sha256
		|| typeof source.chunkFrames !== 'number' || typeof source.channelCount !== 'number') return null;
	const { chunkFrames, channelCount } = source;
	const full = scapeAudioSourceLayout({ id: asset.sourceId, frameCount: chunkFrames, chunkFrames, channelCount });
	const fullPacketBytes = BigInt(full.archiveBytes);
	const byteLength = BigInt(asset.size);
	const packets = (byteLength + fullPacketBytes - 1n) / fullPacketBytes;
	const pcmBytes = byteLength - packets * BigInt(full.archiveBytes - full.rawPcmBytes);
	const frameBytes = BigInt(channelCount * Float32Array.BYTES_PER_ELEMENT);
	if (pcmBytes <= 0n || pcmBytes % frameBytes !== 0n) return null;
	const frameCount = Number(pcmBytes / frameBytes);
	return Number.isSafeInteger(frameCount) ? frameCount : null;
}

function matchesRecoveredVideo(source: Readonly<Record<string, unknown>>, original: ScapeAssetDescriptor,
	verifiedAssets: ReadonlyMap<string, ScapeAssetDescriptor>, verifiedTiming: ReadonlyMap<string, TimingSummary>) {
	if (!Object.hasOwn(source, 'frameRate')) return false;
	const decision = record(source.timingDecision);
	if (original.encoding === 'original' && decision?.mode === 'exact' && !Object.hasOwn(decision, 'rate')) return false;
	if (original.encoding === 'original' && !Object.hasOwn(source, 'videoCodec')
		&& typeof record(source.characteristics)?.videoCodec === 'string') return false;
	if (original.encoding !== EXTERNAL_MEDIA_ENCODING && source.contentSha256 !== undefined
		&& original.sha256 !== source.contentSha256) return false;
	if (source.timingAsset == null) return true;
	try {
		const reference = normalizeVideoTimingAssetReference(source.timingAsset);
		const timing = verifiedAssets.get(reference.storageKey);
		const summary = verifiedTiming.get(reference.storageKey);
		return timing?.kind === 'video-timing' && timing.sha256 === reference.sha256
			&& timing.size === reference.byteLength && timing.encoding === reference.encoding
			&& source.contentSha256 === reference.sourceSha256
			&& source.sourceFrameCount === reference.frameCount
			&& summary?.frameCount === reference.frameCount && summary.timescale === reference.timescale
			&& String(summary.finalFrameDurationTicks) === reference.finalFrameDurationTicks;
	} catch { return false; }
}

function repairVerifiedVideoSource(source: Readonly<Record<string, unknown>>, original: ScapeAssetDescriptor,
	verifiedAssets: ReadonlyMap<string, ScapeAssetDescriptor>, verifiedTiming: ReadonlyMap<string, TimingSummary>,
): SourceRepair | null {
	const reference = record(source.timingAsset);
	const decision = record(source.timingDecision);
	if (original.encoding !== 'original' || decision?.mode !== 'exact'
		|| typeof reference?.storageKey !== 'string') return null;
	const summary = verifiedTiming.get(reference.storageKey);
	const missingDigest = !Object.hasOwn(source, 'contentSha256');
	if (!summary || (missingDigest ? reference.sourceSha256 : source.contentSha256) !== original.sha256) return null;
	const repaired = { ...source };
	const timing = { ...reference };
	const changes: SourceFieldRepair[] = [];
	if (!Object.hasOwn(source, 'kind')) {
		repaired.kind = 'video';
		changes.push({ field: 'kind', reason: 'Restored the missing picture source kind from the verified original and its timing asset.' });
	}
	const reportedCodec = record(source.characteristics)?.videoCodec;
	if (!Object.hasOwn(source, 'videoCodec') && typeof reportedCodec === 'string') {
		repaired.videoCodec = reportedCodec;
		changes.push({ field: 'videoCodec', reason: 'Restored the missing picture codec from its saved source characteristics.' });
	}
	if (missingDigest) {
		repaired.contentSha256 = original.sha256;
		changes.push({ field: 'contentSha256', reason: 'Restored the original picture digest from the verified media and its timing asset.' });
	}
	if (!Object.hasOwn(reference, 'byteLength')) {
		timing.byteLength = summary.byteLength;
		repaired.timingAsset = timing;
		changes.push({ field: 'timingAsset.byteLength', reason: 'Restored the missing picture timing length from the verified timing asset.' });
	}
	if (!Object.hasOwn(reference, 'finalFrameDurationTicks')) {
		timing.finalFrameDurationTicks = String(summary.finalFrameDurationTicks);
		repaired.timingAsset = timing;
		changes.push({ field: 'timingAsset.finalFrameDurationTicks', reason: 'Restored the missing final picture duration from the verified timing asset.' });
	}
	if (!Object.hasOwn(reference, 'timescale')) {
		timing.timescale = summary.timescale;
		repaired.timingAsset = timing;
		changes.push({ field: 'timingAsset.timescale', reason: 'Restored the missing picture timescale from the verified timing asset.' });
	}
	if (!Object.hasOwn(source, 'sourceFrameCount')) {
		repaired.sourceFrameCount = summary.frameCount;
		changes.push({ field: 'sourceFrameCount', reason: 'Restored the missing picture frame count from the verified timing asset.' });
	}
	const missingFrameRate = !Object.hasOwn(source, 'frameRate');
	const missingDecisionRate = !Object.hasOwn(decision, 'rate');
	if (missingFrameRate && !missingDecisionRate) {
		repaired.frameRate = decision.rate;
		changes.push({ field: 'frameRate', reason: 'Restored the missing picture frame rate from its saved exact timing decision.' });
	}
	if (missingDecisionRate && !missingFrameRate) {
		repaired.timingDecision = { ...decision, rate: source.frameRate };
		changes.push({ field: 'timingDecision.rate', reason: 'Restored the missing exact timing decision rate from the saved picture frame rate.' });
	}
	return changes.length && matchesRecoveredVideo(repaired, original, verifiedAssets, verifiedTiming)
		? { source: repaired, changes } : null;
}

/** Prove the complete saved source and clip graph before omitting unrelated bodies that did not verify. */
function validateRepairedSources(original: Readonly<Record<string, unknown>>, sources: readonly unknown[],
	repairs: ReadonlyMap<string, SourceRepair>,
): Readonly<{ project: SoundscaperProject; changesBySource: ReadonlyMap<string, readonly ProjectRecoveryChange[]> }> | null {
	if (!repairs.size) return null;
	const admitted: Readonly<Record<string, unknown>>[] = [];
	const changesBySource = new Map<string, readonly ProjectRecoveryChange[]>();
	for (const [index, value] of sources.entries()) {
		const source = record(value);
		if (typeof source?.id !== 'string') return null;
		const repair = repairs.get(source.id);
		admitted.push(repair?.source ?? source);
		if (repair) changesBySource.set(source.id, repair.changes.map(({ field, reason }) => Object.freeze({
			path: `sources[${index}].${field}`, reasonCode: 'data-reset', reason,
		})));
	}
	const project = { ...original, sources: admitted };
	return isValidRecoveryProject(project) ? { project, changesBySource } : null;
}

function isValidRecoveryProject(project: unknown): project is SoundscaperProject {
	try { return validateSoundscaperProject(project); }
	catch { return false; }
}


function videoTimingKey(value: unknown) {
	if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'video' || !('timingAsset' in value)) return null;
	const reference = value.timingAsset;
	return reference && typeof reference === 'object' && 'storageKey' in reference && typeof reference.storageKey === 'string'
		? reference.storageKey : null;
}

function textEntry(filename: string, bytes: Uint8Array): ScapeArchiveEntry {
	return { filename, directory: false, encrypted: false, compressionMethod: 0,
		compressedSize: bytes.byteLength, uncompressedSize: bytes.byteLength,
		async getData(writable, options) {
			options?.signal?.throwIfAborted();
			if (options?.checkOverlappingEntryOnly) return;
			const writer = writable.getWriter();
			try { await writer.write(bytes); await writer.close(); }
			finally { writer.releaseLock(); }
		} };
}

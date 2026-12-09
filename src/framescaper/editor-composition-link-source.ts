/* SPDX-License-Identifier: AGPL-3.0-only */
import { createVideoSource, createAudioSource } from '../common/editor/project-media-factory.ts';
import { createVideoTimingAssetPublication, validateVideoTimingAssetBytes, VIDEO_TIMING_ASSET_MAXIMUM_FRAMES, VIDEO_TIMING_ASSET_MAXIMUM_TIMESCALE } from '../common/editor/video-timing-asset.ts';
import { normalizeMotionCompositionOffer, createMotionCompositionOffer } from '../common/editor/motion-link-protocol.ts';
import { digestBytes as digestScapeBytes } from '../common/media/bytes.ts';
import { motionCompositionHasAudio } from '../common/editor/motion-composition-audio.ts';
import { secondsToSampleFrame, divideRationals } from '../common/editor/timeline-time.ts';
import { normalizeFramescaperSuccessorProject } from './editor-project-successor.ts';
import { createFramescaperCompositionLink, type FramescaperCompositionLink } from './editor-project-successor-link.ts';

const MIME = 'application/vnd.motionscaper.composition';
const CODEC = 'Motion composition';
const AUDIO_MIME = 'application/vnd.motionscaper.composition-audio';
type SourceRecord = Readonly<Record<string, unknown> & { id: string }>;
/** The video leaf describes exact timeline placement; the typed link alone owns its unencoded scene. */
export function createFramescaperCompositionSource(options: Readonly<{ sourceId: string; audioSourceId?: string; offer: unknown; sampleRate: number; name?: string }>) {
	const offer = normalizeMotionCompositionOffer(options.offer); const output = offer.output;
	if (options.audioSourceId === options.sourceId) throw new RangeError('Composition picture and audio source IDs must be distinct.');
	if (output.durationFrames > VIDEO_TIMING_ASSET_MAXIMUM_FRAMES || output.frameRate.num > VIDEO_TIMING_ASSET_MAXIMUM_TIMESCALE) throw new RangeError('Linked composition exceeds the exact Framescaper timing-index admission.');
	const contentSha256 = digestScapeBytes(new TextEncoder().encode(JSON.stringify({ kind: MIME, compositionId: offer.compositionId, revisionDigest: offer.revision.digest })));
	const duration = divideRationals(output.durationFrames, output.frameRate);
	const publication = createVideoTimingAssetPublication(contentSha256, { timescale: output.frameRate.num,
		presentationTicks: Array.from({ length: output.durationFrames }, (_, index) => BigInt(index) * BigInt(output.frameRate.den)), finalFrameDurationTicks: BigInt(output.frameRate.den) });
	const source = createVideoSource({ id: options.sourceId, name: options.name ?? offer.revision.project.compositions.find(entry => entry.id === offer.compositionId)!.name,
		mimeType: MIME, videoCodec: CODEC, storageKey: `motion-composition:${options.sourceId}:${contentSha256}`, contentSha256,
		sampleRate: options.sampleRate, sampleFrameCount: secondsToSampleFrame(duration, options.sampleRate, 'enclosingEnd'), sourceFrameCount: output.durationFrames,
		frameRate: output.frameRate, width: output.width, height: output.height, hasAudio: motionCompositionHasAudio(offer.revision.project, offer.compositionId),
		timingAsset: publication.reference, timingDecision: { mode: 'exact', rate: output.frameRate }, proxyAttachment: null }, options.sampleRate);
	const audioSource = options.audioSourceId === undefined ? undefined : Object.freeze(createAudioSource({
		id: options.audioSourceId, name: source.name, mimeType: AUDIO_MIME,
		storageKey: `motion-composition-audio:${options.audioSourceId}:${contentSha256}`, contentSha256,
		sampleRate: offer.revision.project.sampleRate, originalSampleRate: offer.revision.project.sampleRate,
		frameCount: secondsToSampleFrame(duration, offer.revision.project.sampleRate, 'enclosingEnd'), channelCount: 2, chunkFrames: 4096, sampleFormat: 'float32',
	}));
	return Object.freeze({ source: Object.freeze(source), audioSource, link: createFramescaperCompositionLink(options.sourceId, offer.compositionId, offer.revision, { audioSourceId: options.audioSourceId }),
		timing: Object.freeze({ ...publication, index: validateVideoTimingAssetBytes(publication.reference, publication.bytes) }), offer });
}

/** Resolve before any encoded-media loader. A virtual marker without authenticated link intent is a refusal. */
export function resolveFramescaperCompositionSource(value: unknown, sourceValue: Readonly<{ id: string }>) {
	const project = normalizeFramescaperSuccessorProject(value);
	return resolvePicture(sourceValue, (project.sources as readonly SourceRecord[]).find(entry => entry.id === sourceValue.id),
		project.compositionLinks.find(entry => entry.sourceId === sourceValue.id));
}

/** Batch consumers admit one snapshot before examining its encoded, picture and PCM descriptors. */
export function createFramescaperCompositionSourceResolver(value: unknown) {
	const project = normalizeFramescaperSuccessorProject(value);
	const sources = new Map((project.sources as readonly SourceRecord[]).map(source => [source.id, source]));
	const pictures = new Map<string, FramescaperCompositionLink>();
	const companions = new Map<string, FramescaperCompositionLink>();
	for (const link of project.compositionLinks) {
		pictures.set(link.sourceId, link);
		if (link.audioSourceId !== undefined) companions.set(link.audioSourceId, link);
	}
	return Object.freeze({ project,
		picture(sourceValue: Readonly<{ id: string }>) {
			return resolvePicture(sourceValue, sources.get(sourceValue.id), pictures.get(sourceValue.id));
		},
		audio(sourceValue: Readonly<{ id: string }>) {
			const link = companions.get(sourceValue.id);
			return resolveAudio(sourceValue, sources.get(sourceValue.id), link, link && sources.get(link.sourceId));
		},
	});
}

function resolvePicture(sourceValue: Readonly<{ id: string }>, source: SourceRecord | undefined, link: FramescaperCompositionLink | undefined) {
	if (!link) {
		if (source && source.videoCodec === CODEC) throw new RangeError('Motion composition source requires its retained typed link authority.');
		return null;
	}
	if (!source || source.kind !== 'video') throw new RangeError('Composition link requires its exact video placement descriptor.');
	const expected = createFramescaperCompositionSource({ sourceId: source.id, audioSourceId: link.audioSourceId, offer: createMotionCompositionOffer(link.compositionId, link.snapshot), sampleRate: Number(source.sampleRate), name: String(source.name) });
	for (const key of ['kind', 'id', 'mimeType', 'videoCodec', 'storageKey', 'contentSha256', 'sampleRate', 'sampleFrameCount', 'sourceFrameCount', 'frameRate', 'width', 'height', 'hasAudio', 'timingAsset', 'timingDecision'] as const) {
		if (JSON.stringify(Reflect.get(sourceValue, key)) !== JSON.stringify(expected.source[key]) || JSON.stringify(source[key]) !== JSON.stringify(expected.source[key])) throw new RangeError(`Composition source descriptor differs from its retained contract: ${key}.`);
	}
	return expected;
}

/** The PCM companion uses the saved scene's native grid; it never names an encoded audio body. */
export function resolveFramescaperCompositionAudioSource(value: unknown, sourceValue: Readonly<{ id: string }>) {
	const project = normalizeFramescaperSuccessorProject(value);
	const sources = project.sources as readonly SourceRecord[];
	const link = project.compositionLinks.find(entry => entry.audioSourceId === sourceValue.id);
	return resolveAudio(sourceValue, sources.find(entry => entry.id === sourceValue.id), link, link && sources.find(entry => entry.id === link.sourceId));
}

function resolveAudio(sourceValue: Readonly<{ id: string }>, source: SourceRecord | undefined, link: FramescaperCompositionLink | undefined, picture: SourceRecord | undefined) {
	if (!link) {
		if (source?.mimeType === AUDIO_MIME) throw new RangeError('Motion composition audio requires its retained typed link authority.');
		return null;
	}
	if (!source || source.kind !== 'audio' || !picture) throw new RangeError('Composition link requires its exact audio companion descriptor.');
	const expected = createFramescaperCompositionSource({ sourceId: link.sourceId, audioSourceId: source.id,
		offer: createMotionCompositionOffer(link.compositionId, link.snapshot), sampleRate: Number(picture.sampleRate), name: String(source.name) });
	for (const key of ['kind', 'id', 'mimeType', 'storageKey', 'contentSha256', 'sampleRate', 'originalSampleRate', 'frameCount', 'channelCount', 'chunkFrames', 'sampleFormat'] as const) {
		if (JSON.stringify(Reflect.get(sourceValue, key)) !== JSON.stringify(expected.audioSource![key]) || JSON.stringify(source[key]) !== JSON.stringify(expected.audioSource![key])) throw new RangeError(`Composition audio descriptor differs from its retained contract: ${key}.`);
	}
	return expected;
}

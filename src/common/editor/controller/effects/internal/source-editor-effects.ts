/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioBufferLike } from '../../source/source-audio.ts';
import type { EffectSelectionProject, EffectTarget } from '../effect-selection-service.ts';
import type { ReadProductSourceAudio, SourceEditorAudioWindow, SourceEditorAudioWindowRequest } from './source-editor-audio-window.ts';
import { SOURCE_CHUNK_FRAMES } from '../../../source-pcm-contract.ts';
import { raceAbortableRead } from '../../../../foundation/abort-race.ts';
import { roundRational } from '../../../timeline-time.ts';
import type { ClipSourceClockRewrite } from '../../../clip-source-timing.ts';

const SOURCE_TRACK_PREFIX = 'source-editor:';

export interface SourceEditorSelection {
	readonly clipId: string;
	readonly startFrame: number;
	readonly endFrame: number;
}
export interface SourceEditorAudioSource {
	readonly id: string;
	readonly storageKey?: string;
	readonly frameCount: number;
	readonly channelCount: number;
	readonly sampleRate: number;
}
interface Dependencies<Buffer extends AudioBufferLike> {
	readonly getProject: () => EffectSelectionProject;
	readonly loadSourceBuffer: (source: SourceEditorAudioSource) => Promise<Buffer | null>;
	readonly loadSourceWindow?: (source: SourceEditorAudioSource, request: SourceEditorAudioWindowRequest) => Promise<SourceEditorAudioWindow | null>;
	readonly readProductSourceAudio?: ReadProductSourceAudio;
	readonly publishDocumentSnapshot: () => void;
}
interface SelectedSource extends SourceEditorSelection {
	readonly projectId: string;
	readonly sourceId: string;
	readonly sourceFrameCount: number;
}

/** Source coordinates are kept separate from the project's timeline selection. */
export function createSourceEditorEffects<Buffer extends AudioBufferLike>(dependencies: Dependencies<Buffer>) {
	let selection: SelectedSource | null = null;
	const clockRewrites = new Map<string, ClipSourceClockRewrite>();
	const clockKey = (projectId: string, clipId: string, from: string, to: string) => JSON.stringify([projectId, clipId, from, to]);
	function mappedSelection(previous: SelectedSource, rewrite: ClipSourceClockRewrite): SelectedSource {
		const mapped = (frame: number) => roundRational(BigInt(frame) * BigInt(rewrite.numerator), BigInt(rewrite.denominator), 'point');
		const startFrame = Math.max(0, Math.min(rewrite.frameCount - 1, mapped(previous.startFrame)));
		return { ...previous, sourceId: rewrite.sourceId, sourceFrameCount: rewrite.frameCount,
			startFrame, endFrame: Math.max(startFrame + 1, Math.min(rewrite.frameCount, mapped(previous.endFrame))) };
	}
	function setSourceSelection(request: SourceEditorSelection | null): void {
		if (request === null) selection = null;
		else {
			const project = dependencies.getProject();
			const clip = project.clips.find((item) => item.id === request.clipId);
			const source = clip ? findSource(project, clip.sourceId) : null;
			if (!clip || clip.kind !== 'audio' || !source) throw new RangeError('Select an audio clip to edit its source.');
			if (!Number.isFinite(request.startFrame) || !Number.isFinite(request.endFrame)) throw new RangeError('Source selection requires finite frames.');
			const startFrame = Math.max(0, Math.min(source.frameCount - 1, Math.round(Math.min(request.startFrame, request.endFrame))));
			const endFrame = Math.max(startFrame + 1, Math.min(source.frameCount, Math.round(Math.max(request.startFrame, request.endFrame))));
			selection = { projectId: project.id, clipId: clip.id, sourceId: source.id, sourceFrameCount: source.frameCount, startFrame, endFrame };
		}
		dependencies.publishDocumentSnapshot();
	}
	function stageSourceSelectionClockRewrite(rewrite: ClipSourceClockRewrite): () => void {
		const previous = selection;
		if (!previous || previous.projectId !== dependencies.getProject().id
			|| !rewrite.clipIds.includes(previous.clipId) || previous.sourceId !== rewrite.previousSourceId) return () => undefined;
		const forward = clockKey(previous.projectId, previous.clipId, previous.sourceId, rewrite.sourceId);
		const backward = clockKey(previous.projectId, previous.clipId, rewrite.sourceId, previous.sourceId);
		const before = [clockRewrites.get(forward), clockRewrites.get(backward)];
		clockRewrites.set(forward, rewrite);
		clockRewrites.set(backward, { ...rewrite, previousSourceId: rewrite.sourceId, sourceId: previous.sourceId,
			frameCount: previous.sourceFrameCount, numerator: rewrite.denominator, denominator: rewrite.numerator });
		const staged = mappedSelection(previous, rewrite);
		selection = staged;
		return () => {
			if (selection === staged) selection = previous;
			for (const [index, key] of [forward, backward].entries()) {
				const saved = before[index]; if (saved) clockRewrites.set(key, saved); else clockRewrites.delete(key);
			}
		};
	}
	function target(): EffectTarget | null {
		if (!selection) return null;
		const project = dependencies.getProject();
		if (project.id !== selection.projectId) return null;
		const clip = project.clips.find((item) => item.id === selection?.clipId);
		if (!clip) return null;
		const source = findSource(project, clip.sourceId);
		const track = project.tracks.find((item) => item.type === 'audio' && item.clipIds?.includes(clip.id));
		if (!source || !track) return null;
		if (source.id !== selection.sourceId) {
			const clock = clockRewrites.get(clockKey(project.id, clip.id, selection.sourceId, source.id));
			if (clock) selection = mappedSelection(selection, clock);
			else {
				const startFrame = Math.min(selection.startFrame, source.frameCount - 1);
				const endFrame = Math.max(startFrame + 1, Math.min(source.frameCount,
					selection.endFrame + source.frameCount - selection.sourceFrameCount));
				selection = { ...selection, sourceId: source.id, sourceFrameCount: source.frameCount, startFrame, endFrame };
			}
		}
		let privateTrackId = `${SOURCE_TRACK_PREFIX}${source.id}`;
		while (project.tracks.some(item => item.id === privateTrackId)) privateTrackId = `${SOURCE_TRACK_PREFIX}${privateTrackId}`;
		return {
			track: { ...track, id: privateTrackId },
			sourceId: source.id, sourceTrackId: track.id, sourceClipId: clip.id, sourceFrameCount: source.frameCount,
			sourceSampleRate: source.sampleRate,
			startFrame: selection.startFrame, endFrame: selection.endFrame,
			durationFrames: selection.endFrame - selection.startFrame,
			channelCount: source.channelCount, hasAudio: true,
		};
	}
	async function readSource(sourceId: string): Promise<Buffer> {
		const source = findSource(dependencies.getProject(), sourceId);
		if (!source) throw new RangeError('The selected source is no longer available.');
		const buffer = await dependencies.loadSourceBuffer(source);
		if (!buffer || buffer.length !== source.frameCount || buffer.numberOfChannels !== source.channelCount || buffer.sampleRate !== source.sampleRate) {
			throw new RangeError('The selected source audio is unavailable or incomplete.');
		}
		return buffer;
	}
	async function loadSourceAudio(clipId: string): Promise<Buffer> {
		const clip = dependencies.getProject().clips.find((item) => item.id === clipId);
		if (!clip || clip.kind !== 'audio') throw new RangeError('Select an audio clip to load its source.');
		return readSource(clip.sourceId);
	}
	async function loadSourceAudioWindow(clipId: string, request: SourceEditorAudioWindowRequest): Promise<SourceEditorAudioWindow | null> {
		const project = dependencies.getProject();
		const clip = project.clips.find(item => item.id === clipId);
		const source = clip?.kind === 'audio' ? findSource(project, clip.sourceId) : null;
		if (!source) throw new RangeError('Select an audio clip to load its source.');
		const result = await dependencies.loadSourceWindow?.(source, request) ?? null;
		const current = dependencies.getProject();
		return !request.signal?.aborted && current.id === project.id && current.clips.some(item => item.id === clipId && item.sourceId === source.id) ? result : null;
	}
	async function renderRange(trackId: string, startFrame: number, endFrame: number, signal?: AbortSignal | null): Promise<Float32Array[] | null> {
		const selected = target();
		if (!selected?.sourceId || selected.track.id !== trackId) return null;
		const sourceId = selected.sourceId;
		const source = findSource(dependencies.getProject(), sourceId);
		if (!source) throw new RangeError('The selected source is no longer available.');
		const windowed = await readWindows(source, startFrame, endFrame, signal);
		if (windowed) return windowed;
		const buffer = await readSource(sourceId);
		return Array.from({ length: buffer.numberOfChannels }, (_, index) => {
			const output = new Float32Array(endFrame - startFrame);
			const from = Math.max(0, startFrame);
			const to = Math.min(buffer.length, endFrame);
			if (to > from) output.set(buffer.getChannelData(index).subarray(from, to), from - startFrame);
			return output;
		});
	}
	async function readWindows(source: SourceEditorAudioSource, startFrame: number, endFrame: number, signal?: AbortSignal | null): Promise<Float32Array[] | null> {
		signal?.throwIfAborted();
		const loadSourceWindow = dependencies.loadSourceWindow;
		if (!loadSourceWindow) return null;
		const first = Math.max(0, startFrame), last = Math.min(endFrame, source.frameCount);
		const request = { startFrame: first, endFrame: last, ...(signal ? { signal } : {}) };
		const rendered = first < last && await dependencies.readProductSourceAudio?.(source, request);
		signal?.throwIfAborted();
		if (rendered && first === startFrame && last === endFrame) return [...rendered.channels];
		const output = Array.from({ length: source.channelCount }, () => new Float32Array(endFrame - startFrame));
		if (rendered) {
			for (let channel = 0; channel < output.length; channel++) output[channel]!.set(rendered.channels[channel]!, first - startFrame);
			return output;
		}
		let available = true;
		for (let from = Math.max(0, startFrame); from < Math.min(source.frameCount, endFrame); from += SOURCE_CHUNK_FRAMES) {
			const to = Math.min(source.frameCount, endFrame, from + SOURCE_CHUNK_FRAMES);
			const window = await raceAbortableRead(() => loadSourceWindow(source, {
				startFrame: from, endFrame: to, ...(signal ? { signal } : {}),
			}), signal ?? undefined);
			signal?.throwIfAborted();
			if (!window) { available = false; break; }
			for (let channel = 0; channel < source.channelCount; channel++) output[channel]!.set(window.channels[channel]!, from - startFrame);
		}
		return available ? output : null;
	}
	async function expandResult(resultTarget: EffectTarget, channels: Float32Array[], signal?: AbortSignal | null): Promise<Float32Array[]> {
		signal?.throwIfAborted();
		const sourceId = resultTarget.sourceId;
		if (!sourceId) return channels;
		const source = findSource(dependencies.getProject(), sourceId);
		if (!source) throw new RangeError('The selected source is no longer available.');
		const { startFrame, endFrame } = resultTarget;
		if (startFrame === 0 && endFrame === source.frameCount) return channels;
		const windowed = await readWindows(source, 0, source.frameCount, signal);
		const buffer = windowed ? null : await raceAbortableRead(() => readSource(sourceId), signal ?? undefined);
		return channels.map((channel, index) => {
			const original = windowed?.[index] ?? buffer!.getChannelData(index);
			const merged = new Float32Array(startFrame + channel.length + source.frameCount - endFrame);
			merged.set(original.subarray(0, startFrame));
			merged.set(channel, startFrame);
			merged.set(original.subarray(endFrame), startFrame + channel.length);
			return merged;
		});
	}
	function readSourceSelection(): SourceEditorSelection | null {
		const current = target();
		return current?.sourceClipId ? { clipId: current.sourceClipId, startFrame: current.startFrame, endFrame: current.endFrame } : null;
	}
	function readSourceSelectionDuration(): number | null {
		const current = target();
		return current?.sourceSampleRate ? current.durationFrames / current.sourceSampleRate : null;
	}
	function readSourceSelectionSampleRate(): number | null { return target()?.sourceSampleRate ?? null; }
	return Object.freeze({ setSourceSelection, stageSourceSelectionClockRewrite, readSourceSelection, target, readSourceSelectionDuration, readSourceSelectionSampleRate, loadSourceAudio, loadSourceAudioWindow, renderRange, expandResult });
}

function findSource(project: EffectSelectionProject, sourceId: string): SourceEditorAudioSource | null {
	const source = project.sources?.find((candidate) => candidate.id === sourceId);
	if (!source || (source.kind !== undefined && source.kind !== 'audio')
		|| typeof source.frameCount !== 'number' || !Number.isSafeInteger(source.frameCount) || source.frameCount < 1
		|| typeof source.channelCount !== 'number' || !Number.isSafeInteger(source.channelCount) || source.channelCount < 1) return null;
	return { id: sourceId, frameCount: source.frameCount, channelCount: source.channelCount,
		sampleRate: typeof source.sampleRate === 'number' ? source.sampleRate : project.sampleRate,
		...(typeof source.storageKey === 'string' ? { storageKey: source.storageKey } : {}) };
}

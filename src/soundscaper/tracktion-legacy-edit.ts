/* SPDX-License-Identifier: AGPL-3.0-only */

import { PROJECT_FEATURE_CAPABILITY_IDS } from '../common/editor/project-feature-capabilities.ts';
import type { AudioClipLeaf, AudioSourceLeaf, AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { buildLegacyTracktionRouting } from './tracktion-legacy-routing.ts';

type Attributes = Readonly<Record<string, string | number | boolean>>;

interface EditMedia {
	readonly path: string;
	readonly source: AudioSourceLeaf;
}

function unsupported(feature: string): never {
	throw new Error(`This Soundscaper project uses ${feature}, which Tracktion project conversion does not support yet.`);
}

export function buildLegacyTracktionEdit(project: SoundscaperProject) {
	const { sampleRate, master, tempo } = project;
	if (project.masterChannels !== 2 || sampleRate < 8_000 || sampleRate > 192_000) unsupported('this project audio format');
	if (project.nativePluginStates.length || master.effects.length) unsupported('plug-in or effect state');
	if (project.automationLanes.length) unsupported('automation lanes');
	if (project.sequences.length !== 1 || project.trackFolders.length) unsupported('multiple sequences or track folders');
	if (project.tempoMap.events.length !== 1 || !Array.isArray(project.signatureMap.events)
		|| project.signatureMap.events.length !== 1) unsupported('tempo or time signature changes');
	if (project.takeGroups.length || project.projectBin.clips.length || project.timelineAnnotations.length
		|| project.masteringSequences.length || project.assistanceAssets.length
		|| project.featureRequirements.requirements.some(({ featureId }) => featureId !== PROJECT_FEATURE_CAPABILITY_IDS.audioMixerGraph)
		|| Object.keys(project.opaqueExtensions as object).length) unsupported('additional project editing data');
	const { trackPlaylists, sessionSnapshots, subprojects } = project.metadata;
	if ([trackPlaylists, sessionSnapshots, subprojects].some((value) => Array.isArray(value) && value.length)) {
		unsupported('playlists, snapshots or subprojects');
	}

	const tracks = project.tracks.map((track) => {
		if (track.type !== 'audio') unsupported(`${track.type} tracks`);
		if (track.effects.length || track.audioFreeze) unsupported('track effects or freeze state');
		if (Object.keys(track.opaqueExtensions).length) unsupported('track extensions');
		return track;
	});
	const routing = buildLegacyTracktionRouting(project, tracks);

	const clips = new Map(project.clips.map((clip) => [clip.id, clip]));
	const media = new Map(project.sources.map((source, index): [string, EditMedia] => {
		if (source.kind !== 'audio' || source.channelCount > 2 || source.sampleRate < 8_000 || source.sampleRate > 192_000
			|| !source.frameCount) unsupported('this source audio format');
		if (Object.keys(source.opaqueExtensions).length) unsupported('audio source extensions');
		return [source.id, { source, path: `media/${(index + 1).toString(16).padStart(32, '0')}.wav` }];
	}));
	let id = 0;
	const nextId = () => ++id;
	const volume = (strip: Pick<AudioTrackLeaf, 'gain' | 'pan'>, muted = false) =>
		element('PLUGIN', { type: 'volume', id: nextId(), enabled: true, volume: faderPosition(muted ? 0 : strip.gain), pan: strip.pan });
	const masterVolume = element('MASTERVOLUME', {}, volume(master, master.mute));
	const timeline = tracks.map((track) => {
		const trackId = nextId();
		const fader = volume(track);
		const trackClips = track.clipIds.map((clipId) => {
			const clip = clips.get(clipId);
			if (clip?.kind !== 'audio') return unsupported('non-audio clips');
			return clip;
		});
		requireNonOverlappingAudio(trackClips);
		const waves = trackClips.map((clip) => {
			const item = media.get(clip.sourceId);
			if (!item) throw new Error('The Soundscaper clip is missing its audio source.');
			return waveClip(clip, item, sampleRate, nextId());
		});
		const destination = outputDevice(routing.destination({ kind: 'track', id: track.id }));
		return element('TRACK', { id: trackId, name: track.name, mute: track.mute, solo: track.solo, ...colour(track.color) },
			[fader, destination, ...waves].join('\n'));
	});
	const buses = project.mixer.groups.map((bus) => {
		const destination = outputDevice(routing.destination({ kind: 'mixer-node', id: bus.id }));
		return element('TRACK', { id: nextId(), name: bus.name, mute: bus.mute, solo: bus.solo, ...colour(bus.color) },
			[volume(bus), destination].join('\n'));
	});
	const edit = element('EDIT', { soundscaperProjectSampleRate: sampleRate, alwaysUseRelativePaths: true }, [
		element('TEMPOSEQUENCE', {}, [
			element('TEMPO', { startBeat: 0, bpm: tempo.bpm, curve: 1 }),
			element('TIMESIG', { startBeat: 0, ...tempo.timeSignature }),
		].join('\n')),
		element('TRANSPORT', { looping: project.loop.enabled, loopPoint1: project.loop.startFrame / sampleRate,
			loopPoint2: project.loop.endFrame / sampleRate }),
		masterVolume,
		...timeline,
		...buses,
	].join('\n'));
	return { edit, media };
}

function outputDevice(name: string): string {
	return element('OUTPUTDEVICES', {}, element('DEVICE', { name }));
}

function waveClip(clip: AudioClipLeaf, { source, path }: EditMedia, sampleRate: number, id: number): string {
	const { durationFrames, timelineStartFrame, gain } = clip;
	if (clip.anchor !== 'sample' || durationFrames === undefined || timelineStartFrame === undefined
		|| clip.warpMap || clip.stretchToTempo || clip.speedRatio !== 1 || clip.pitchCents !== 0
		|| durationFrames * source.sampleRate !== clip.sourceDurationFrames * sampleRate) unsupported('musical or retimed audio clips');
	if (clip.inverted || clip.envelope.length || clip.effects?.length || clip.groupId || clip.avLinkId || clip.binItemId
		|| Object.keys(clip.opaqueExtensions).length) unsupported('audio clip processing or links');
	const offset = clip.reversed ? source.frameCount - clip.sourceStartFrame - clip.sourceDurationFrames : clip.sourceStartFrame;
	return element('AUDIOCLIP', {
		id, source: path, name: clip.title, start: timelineStartFrame / sampleRate, length: durationFrames / sampleRate,
		offset: offset / source.sampleRate, sync: 1, isReversed: clip.reversed, elastiqueMode: 0,
		mute: gain === 0, gain: gain === 0 ? 0 : 20 * Math.log10(gain),
		fadeIn: clip.fadeInFrames / sampleRate, fadeOut: clip.fadeOutFrames / sampleRate,
		fadeInType: fadeType(clip.fadeInFrames, clip.fadeInShape), fadeOutType: fadeType(clip.fadeOutFrames, clip.fadeOutShape),
		...colour(clip.color),
	});
}

function requireNonOverlappingAudio(clips: readonly AudioClipLeaf[]): void {
	const byTime = [...clips].sort((a, b) => (a.timelineStartFrame ?? 0) - (b.timelineStartFrame ?? 0));
	for (let index = 1; index < byTime.length; index += 1) {
		const previous = byTime[index - 1]!;
		if ((byTime[index]?.timelineStartFrame ?? 0) < (previous.timelineStartFrame ?? 0) + (previous.durationFrames ?? 0)) {
			unsupported('overlapping clips on the same track');
		}
	}
}

function colour(color: string): Attributes {
	return /^#[\da-f]{6}$/iu.test(color) ? { colour: `ff${color.slice(1)}` } : {};
}

function fadeType(frames: number, shape: number | undefined): number {
	if (!frames || shape === undefined) return 1;
	if (shape === 1) return 2;
	return unsupported('custom fade curves');
}

// Tracktion VolumeAndPan stores the fader position rather than linear gain.
function faderPosition(gain: number): number {
	return gain === 0 ? 0 : Math.exp((20 * Math.log10(gain) - 6) / 20);
}

function element(tag: string, attributes: Attributes, content?: string): string {
	const props = Object.entries(attributes).map(([key, value]) => {
		const text = typeof value === 'boolean' ? String(Number(value)) : String(value);
		return ` ${key}="${escapeAttribute(text)}"`;
	}).join('');
	return content === undefined ? `<${tag}${props}/>` : `<${tag}${props}>\n${content}\n</${tag}>`;
}

function escapeAttribute(text: string): string {
	for (const character of text) {
		const value = character.codePointAt(0)!;
		if ((value < 32 && character !== '\t' && character !== '\r' && character !== '\n')
			|| (value >= 0xd800 && value <= 0xdfff) || value === 0xfffe || value === 0xffff) {
			throw new Error('A Soundscaper name contains a character that Tracktion cannot save.');
		}
	}
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
		.replaceAll('\t', '&#9;').replaceAll('\n', '&#10;').replaceAll('\r', '&#13;');
}

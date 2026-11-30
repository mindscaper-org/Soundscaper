/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { readClipLoop, withoutClipLoop } from '../common/editor/audio-clip-loop.ts';
import { automaticClipCrossfadeRanges, type ClipCrossfadeRanges } from '../common/editor/audio-clip-overlap.ts';
import type { AudioWarpRuntimeProject } from '../common/editor/audio-warp-runtime.ts';

import { MIDI_COMPACT_SCORE_FEATURE_ID } from '../common/editor/midi-compact-score.ts';
import { readMidiClip, removeMidiClipData } from '../common/editor/midi-model.ts';
import type { SignatureMap } from '../common/editor/musical-grid.ts';
import type { StripRef } from '../common/editor/parameter-address.ts';
import { PROJECT_FEATURE_CAPABILITY_IDS } from '../common/editor/project-feature-capabilities.ts';
import type { AudioClipLeaf, AudioSourceLeaf, AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import { AUDIO_EDITOR_PROJECT_MAXIMUM_SAMPLE_RATE, isAudioEditorProjectSampleRate } from '../common/editor/project-sample-rate.ts';
import { createRuntimeProjectionContext, resolveRuntimeClipProjection } from '../common/editor/runtime-clip-projection.ts';
import { resolveTerminalChannelWidths } from '../common/editor/terminal-channel-widths.ts';
import type { RationalInput } from '../common/editor/timeline-time.ts';
import { hasOnlyCrossProductHandoffProvenance } from '../common/transfer/cross-product-handoff-provenance.ts';
import { soundscaperNativePluginFeatureId } from './editor-native-plugin-requirements.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { hasOnlyAudacityClipMetadata, hasOnlyAudacityProjectMetadata, hasOnlyAudacityTrackMetadata, isAudacitySourceMetadata } from './tracktion-audacity-metadata.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';
import { isTracktionPlaybackRate, type TracktionEditProjection } from './tracktion-edit-projection.ts';
import { materializeTracktionFolderState } from './tracktion-folder-snapshot.ts';
import { buildLegacyTracktionAutomation, legacyFaderPosition, tracktionClosedMute } from './tracktion-legacy-automation.ts';
import { legacyTracktionClipTime } from './tracktion-legacy-clip-time.ts';
import { colour, element } from './tracktion-legacy-edit-xml.ts';
import { legacyTracktionClipRack, legacyTracktionEffects, type DenoiseInsert } from './tracktion-legacy-effects.ts';
import { legacyTracktionClipEnvelope, legacyTracktionFades } from './tracktion-legacy-fades.ts';
import { legacyTracktionMarkers } from './tracktion-legacy-markers.ts';
import { legacyMidiClips, legacyMidiInstrument, legacyMidiInstrumentPlugin } from './tracktion-legacy-midi.ts';
import { legacyMidiPorts } from './tracktion-legacy-midi-mix.ts';
import { legacyMidiNeedsClipSynth } from './tracktion-legacy-midi-notes.ts';
import { legacyMidiClipTiming } from './tracktion-legacy-midi-timing.ts';
import { buildLegacyTracktionRouting } from './tracktion-legacy-routing.ts';
import { buildLegacyTracktionTempo } from './tracktion-legacy-tempo.ts';
import { createTracktionPitchGuide } from './tracktion-pitch-guide.ts';
import { createTracktionSavedPluginProjection } from './tracktion-saved-plugin-projection.ts';
import { cutPreviewTracks, selectTracktionProgramme } from './tracktion-selected-programme.ts';

interface EditMedia {
	readonly path: string;
	readonly source: AudioSourceLeaf;
}

function unsupported(feature: string): never {
	throw new UnsupportedTracktionProjection(`This Soundscaper project uses ${feature}, which Tracktion project conversion does not support yet.`);
}

export interface TracktionWavePlacement {
	readonly trackId: number;
	readonly start: number;
}

export function buildLegacyTracktionEdit(input: SoundscaperProject, { previewTrackId, includeTrackPan,
	playbackRate = 1, timelineOnly = false, renderNativePlugins = false, desktopHosted = false, virtualAudioSources }: TracktionEditProjection = {},
	movableClips?: Map<number, TracktionWavePlacement>) {
	const materialized = timelineOnly ? materializeTracktionFolderState(input) : input;
	const project = previewTrackId === undefined ? materialized : selectTracktionProgramme(materialized, previewTrackId);
	const { sampleRate, master, tempoMap } = project;
	let hasAiDenoise = false;
	const denoise: DenoiseInsert | undefined = desktopHosted ? (id, channels, mapping) => {
		hasAiDenoise = true;
		return element('PLUGIN', { type: 'soundscaperAiDenoise', id, enabled: true,
			soundscaperDenoiseChannels: channels, soundscaperPreserveChannels: true, ...mapping });
	} : undefined;
	if (!isTracktionPlaybackRate(playbackRate)) throw new RangeError('The Tracktion playback rate is out of range.');
	const varispeed = playbackRate !== 1;
	const projectBinOutsideTimeline = timelineOnly || varispeed;
	if (project.masterChannels > 32 || !isAudioEditorProjectSampleRate(sampleRate)) unsupported('this project audio format');
	if (!timelineOnly && project.nativePluginStates.length) unsupported('plug-in state');
	if (!timelineOnly && (project.sequences.length !== 1 || project.trackFolders.length)) unsupported('multiple sequences or track folders');
	const signatureMap = project.signatureMap as unknown as SignatureMap;
	const dynamicMusicalTiming = tempoMap.events.length > 1 || signatureMap.events.length > 1;
	const tempoSequence = buildLegacyTracktionTempo(tempoMap, signatureMap, sampleRate);
	const pluginFeatures = new Set(project.nativePluginStates.map(({ instanceId, format }) => soundscaperNativePluginFeatureId(instanceId, format)));
	if (project.takeGroups.length || (!projectBinOutsideTimeline && project.projectBin.clips.length)
		|| (!timelineOnly && project.masteringSequences.length) || project.assistanceAssets.length
		|| project.featureRequirements.requirements.some(({ featureId }) =>
			featureId !== PROJECT_FEATURE_CAPABILITY_IDS.audioMixerGraph && featureId !== MIDI_COMPACT_SCORE_FEATURE_ID
			&& featureId !== PROJECT_FEATURE_CAPABILITY_IDS.audioAutomation && featureId !== PROJECT_FEATURE_CAPABILITY_IDS.audioEffects
			&& featureId !== PROJECT_FEATURE_CAPABILITY_IDS.audioClipEffects
			&& featureId !== PROJECT_FEATURE_CAPABILITY_IDS.musicalTimeline
			&& featureId !== PROJECT_FEATURE_CAPABILITY_IDS.timelineAnnotations
			&& featureId !== PROJECT_FEATURE_CAPABILITY_IDS.audioWarp
			&& !pluginFeatures.has(featureId)
			&& !(timelineOnly && featureId === PROJECT_FEATURE_CAPABILITY_IDS.sequenceTiming)
			&& !(timelineOnly && featureId === PROJECT_FEATURE_CAPABILITY_IDS.audioTrackFreeze)
			&& !(timelineOnly && featureId === PROJECT_FEATURE_CAPABILITY_IDS.masteringSequences)
			&& !(timelineOnly && featureId === PROJECT_FEATURE_CAPABILITY_IDS.trackFolders)
			&& !(projectBinOutsideTimeline && featureId === PROJECT_FEATURE_CAPABILITY_IDS.projectBin))
		|| (Object.keys(project.opaqueExtensions as object).length
			&& !(timelineOnly && (hasOnlyCrossProductHandoffProvenance(project)
				|| hasOnlyAudacityProjectMetadata(project.opaqueExtensions))))) unsupported('additional project editing data');
	const { trackPlaylists, sessionSnapshots, subprojects } = project.metadata;
	if ([trackPlaylists, sessionSnapshots, subprojects].some((value) => Array.isArray(value) && value.length)) {
		unsupported('playlists, snapshots or subprojects');
	}

	const tracks = project.tracks.flatMap((track) => {
		if (track.type === 'label') return [];
		if (track.type !== 'audio') unsupported(`${track.type} tracks`);
		if (!timelineOnly && track.audioFreeze) unsupported('track freeze state');
		return [track];
	});
	if (previewTrackId !== undefined && !tracks.some(({ id }) => id === previewTrackId)) {
		throw new Error('The Soundscaper preview track is unavailable.');
	}
	const widths = resolveTerminalChannelWidths(project, project.masterChannels);
	const savedPlugins = createTracktionSavedPluginProjection(renderNativePlugins ? project.nativePluginStates : []);
	const pitchGuide = createTracktionPitchGuide(project, playbackRate);
	let id = 0;
	const nextId = () => ++id;
	const groups = new Map<string, number>();
	const timing = createRuntimeProjectionContext();
	const beatFrame = (beat: RationalInput) => timing.resolveBeatFrame(beat, tempoMap, sampleRate);
	const automation = buildLegacyTracktionAutomation(project, beatFrame, playbackRate);
	const routing = buildLegacyTracktionRouting(project, tracks, widths.tracks, nextId, automation.edges, includeTrackPan !== false);
	const previewTracks = previewTrackId === undefined ? undefined : cutPreviewTracks(project, routing.mixer, previewTrackId);

	const clips = new Map(project.clips.map((clip) => [clip.id, clip]));
	const media = new Map(project.sources.map((source, index): [string, EditMedia] => {
		if (source.kind !== 'audio' || source.channelCount > 32 || !Number.isSafeInteger(source.sampleRate)
			|| source.sampleRate < 1 || source.sampleRate > AUDIO_EDITOR_PROJECT_MAXIMUM_SAMPLE_RATE
			|| !source.frameCount) unsupported('this source audio format');
		// These operations commit their processed PCM. The source annotations are used by the editor document.
		if (Object.entries(source.opaqueExtensions).some(([key, value]) => {
			if (!timelineOnly) return true;
			if (key === 'sampleEditRevision') return typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1;
			return key !== 'org.soundscaper.local-assistance-audio-v1' && key !== 'org.soundscaper.local-assistance-tts-v1'
				&& !isAudacitySourceMetadata(key, value);
		})) {
			unsupported('audio source extensions');
		}
		return [source.id, { source, path: `media/${(index + 1).toString(16).padStart(32, '0')}.wav` }];
	}));
	const midiFallbacks = new Set<string>();
	const retainedSources = new Set<string>();
	const reversedMedia = new Map<string, string>();
	const volume = (source: StripRef, strip: Pick<AudioTrackLeaf, 'gain' | 'pan'>, muted: boolean, curves: string | undefined) => {
		const vcaGain = routing.vcaGain(source);
		const speakerMix = routing.panSpeakerMix(source);
		return element('PLUGIN', { type: 'volume', id: nextId(), enabled: true, volume: legacyFaderPosition(strip.gain),
			...(speakerMix && { soundscaperSpeakerMix: speakerMix }),
			pan: strip.pan, soundscaperPanChannels: routing.panWidth(source), ...(vcaGain !== 1 && { soundscaperVcaGain: vcaGain }) },
		muted ? tracktionClosedMute : curves);
	};
	const { explicitMutes } = routing;
	const profileEffects = desktopHosted && timelineOnly;
	const profileSends = profileEffects ? new Set(routing.mixer.sends.map(({ id }) => id)) : null;
	const muteState = (strip: Pick<AudioTrackLeaf, 'mute' | 'solo'>) =>
		({ mute: !explicitMutes && strip.mute, solo: !explicitMutes && strip.solo });
	const stripPlugins = (source: StripRef, strip: Pick<AudioTrackLeaf, 'gain' | 'pan' | 'mute' | 'effectsActive'>
		& { readonly effects: readonly Readonly<Record<string, unknown>>[] }, channelCount: number): string[] => {
		const sends = routing.sends(source);
		const curves = automation.strip(source);
		const faderMuted = explicitMutes && (!routing.soloOpen(source) || (strip.mute && !curves?.mute));
		const send = ({ bus, level, enabled, curve, edgeId, channelMap, discreteMap, speakerMix, renderMonoFold }: (typeof sends)[number]) =>
			element('PLUGIN', { type: 'auxsend', id: nextId(), enabled, busNum: bus, auxSendSliderPos: legacyFaderPosition(level),
				...(channelMap && { soundscaperChannelMap: channelMap }),
				...(discreteMap && { soundscaperDiscreteChannelMap: discreteMap }),
				...(speakerMix && { soundscaperSpeakerMix: speakerMix }),
				...(renderMonoFold && { soundscaperFoldOutputForRender: true }),
				...(edgeId !== undefined && { soundscaperEdgeId: tracktionAutomationToken(edgeId) }) }, curve);
		return [...sends.filter(({ position }) => position === 'pre-effects').map(send),
			...legacyTracktionEffects(strip.effects, strip.effectsActive !== false, nextId, sampleRate, {
			...(profileEffects && { cpuProfileScope: source.kind === 'mixer-node'
				? (profileSends?.has(source.id) ? 'send' : 'group') : source.kind }),
			strip: source, detectorFor: effectId => routing.detector(source, effectId), automationFor: effectId => automation.effect(source, effectId),
			pitchGuide, denoise,
			signalChannels: routing.inputWidth(source), declaredChannels: routing.rackTargetWidth(source),
			installedEffect: channelCount === 2 ? savedPlugins.plugin : undefined,
		}),
			...sends.filter(({ position }) => position === 'pre-fader').map(send),
			volume(source, strip, faderMuted, curves?.xml),
			...sends.filter(({ position }) => position === 'post-fader').map(send)];
	};
	const masterStrip = { kind: 'master' } as const;
	const masterCurves = routing.masterOnTrack ? undefined : automation.strip(masterStrip, true);
	const masterMuted = (master.mute && !masterCurves?.mute) || routing.masterOutputSilent || !routing.soloOpen(masterStrip);
	const masterVolume = routing.masterOnTrack ? '' : element('MASTERVOLUME', {},
		volume(masterStrip, master, masterMuted, masterCurves?.xml));
	const masterEffects = routing.masterOnTrack ? [] : legacyTracktionEffects(master.effects, master.effectsActive !== false, nextId, sampleRate, {
		...(profileEffects && { cpuProfileScope: 'master' as const }),
		strip: masterStrip, detectorFor: effectId => routing.detector(masterStrip, effectId), automationFor: effectId => automation.effect(masterStrip, effectId),
		pitchGuide, denoise,
		signalChannels: routing.inputWidth(masterStrip), declaredChannels: project.masterChannels,
		installedEffect: project.masterChannels === 2 ? savedPlugins.plugin : undefined,
	});
	let hasClipTails = false;
	const timeline = tracks.map((track) => {
		const trackId = nextId();
		const midiInstrument = legacyMidiInstrument(track, timelineOnly);
		const instrument = midiInstrument === 'source' ? undefined : midiInstrument;
		if (!midiInstrument && Object.keys(track.opaqueExtensions).length
			&& !(timelineOnly && hasOnlyAudacityTrackMetadata(track.opaqueExtensions))) unsupported('track extensions');
		const source = { kind: 'track', id: track.id } as const;
		const plugins = stripPlugins(source, track, widths.tracks.get(track.id) ?? project.masterChannels);
		const trackClips = (!previewTracks || previewTracks.has(track.id) ? track.clipIds : []).map((clipId) => {
			const clip = clips.get(clipId);
			if (clip?.kind !== 'audio') return unsupported('non-audio clips');
			if (!timelineOnly && clip.stretchToTempo) unsupported('automatic clip tempo matching in native Edit conversion');
			if (clip.anchor === 'musical') {
				const { timelineStartFrame, durationFrames } = resolveRuntimeClipProjection(project, clip, timing);
				return { ...clip, timelineStartFrame, durationFrames };
			}
			return clip;
		});
		const crossfades = instrument && !timelineOnly ? undefined : automaticClipCrossfadeRanges(trackClips, {
			id: clip => clip.id, startFrame: clip => clip.timelineStartFrame ?? 0, durationFrames: clip => clip.durationFrames ?? 0,
		});
		const midiRacks = new Map<string, NonNullable<ReturnType<typeof legacyTracktionClipRack>>>();
		const clipRack = (clip: (typeof trackClips)[number]) => legacyTracktionClipRack(clip, nextId, sampleRate,
			media.get(clip.sourceId)?.source.channelCount ?? 2,
			media.get(clip.sourceId)?.source.channelCount === 2 ? savedPlugins.plugin : undefined, routing.clipDetectors, pitchGuide, denoise);
		if (instrument) for (const clip of trackClips) {
			const rack = clipRack(clip);
			if (rack) midiRacks.set(clip.id, rack);
		}
		const midiClips = midiInstrument && trackClips.map(clip => {
			const score = readMidiClip(clip);
			if (!score) return unsupported('audio clips on a MIDI instrument track');
			// Reverse acts on the synthesized signal, including its envelopes and tails.
			// Warp also acts on source samples and needs the original synthesized audio.
			if (!instrument || (timelineOnly && (clip.reversed || clip.warpMap || readClipLoop(clip)))) return undefined;
			const source = media.get(clip.sourceId)?.source;
			if (!source) throw new Error('The Soundscaper clip is missing its audio source.');
			const timing = legacyMidiClipTiming(project, clip, source, playbackRate);
			if (timing.formantStretch) {
				if (timelineOnly) return undefined;
				unsupported('MIDI clip’s formant-preserving transform');
			}
			const ports = legacyMidiPorts(score, clip, source, timing);
			return { ports, timing, needsClipSynth: ports.length > 1 || ports.some(port => port.mix || legacyMidiNeedsClipSynth(port.score)) };
		});
		const clipSynth = instrument && (midiRacks.size > 0
			|| midiClips?.some(midi => !midi || midi.needsClipSynth || midi.timing.oscillatorRate !== 1
				|| midi.timing.transpose !== 0)
			|| trackClips.some(clip => clip.fadeInFrames || clip.fadeOutFrames
			|| clip.gain !== 1 || clip.envelope.length || crossfades?.has(clip.id)));
		const synth = instrument && !clipSynth ? legacyMidiInstrumentPlugin(instrument.waveform, nextId()) : '';
		const items = trackClips.flatMap((clip, index) => {
			const item = media.get(clip.sourceId);
			if (!item) throw new Error('The Soundscaper clip is missing its audio source.');
			let groupID: number | undefined;
			if (clip.groupId) {
				if (!timelineOnly) unsupported('clip groups in native Edit conversion');
				// Cut Preview splits a disposable copy. Tracktion's split requires an ungrouped clip.
				if (previewTrackId === undefined) {
					groupID = groups.get(clip.groupId);
					if (groupID === undefined) {
						groupID = nextId();
						groups.set(clip.groupId, groupID);
					}
				}
			}
			const midi = midiClips?.[index];
			if (midi && instrument) {
				midiFallbacks.add(clip.sourceId);
				const rack = midiRacks.get(clip.id);
				if (rack && rack.tail > 0) hasClipTails = true;
				return legacyMidiClips(project, clip, midi.ports, instrument, nextId, { groupID, varispeed, timelineOnly, timing: midi.timing,
					...(clipSynth && { clipSynth: true, crossfades: crossfades?.get(clip.id), rack }),
					nativeBeatAtTime: dynamicMusicalTiming ? tempoSequence.beatAtTime : undefined });
			}
			if (!midiInstrument && readMidiClip(clip)) unsupported('MIDI clips without a supported instrument');
			retainedSources.add(clip.sourceId);
			const clipXmlId = nextId();
			if (movableClips && clip.anchor === 'sample' && groupID === undefined && clip.timelineStartFrame !== undefined) {
				movableClips.set(clipXmlId, { trackId, start: clip.timelineStartFrame });
			}
			const rack = instrument ? midiRacks.get(clip.id) : clipRack(clip);
			if (rack && rack.tail > 0) hasClipTails = true;
			const wave = midiInstrument ? removeMidiClipData(clip) : clip;
			const reversedPath = wave.reversed && virtualAudioSources?.has(clip.sourceId) ? `media/f${item.path.slice(7)}` : undefined;
			if (reversedPath) reversedMedia.set(clip.sourceId, reversedPath);
			return waveClip(wave, item, project, playbackRate, clipXmlId, groupID, timelineOnly, crossfades?.get(clip.id), rack, reversedPath);
		});
		const destination = outputDevice(routing.destination(source));
		return element('TRACK', { id: trackId, name: track.name, soundscaperStripId: tracktionAutomationToken(track.id), ...muteState(track), ...colour(track.color) },
			[synth, ...plugins, destination, routing.outputGain(source), ...items].join('\n'));
	});
	const auxiliaryInput = (bus: number, width = 2) => element('PLUGIN', { type: 'auxreturn', id: nextId(), enabled: true, busNum: bus,
		...(width > 2 && { soundscaperAuxInputChannels: width }) });
	const buses = routing.buses.map((bus) => {
		const id = nextId();
		const source = { kind: 'mixer-node', id: bus.id } as const;
		const auxiliary = routing.auxNumbers.get(bus.id);
		const input = auxiliary === undefined ? '' : auxiliaryInput(auxiliary, routing.inputWidth(source));
		const destination = outputDevice(routing.destination(source));
		return element('TRACK', { id, name: bus.name, soundscaperStripId: tracktionAutomationToken(bus.id), soundscaperMixerStrip: true, ...muteState(bus), ...colour(bus.color) },
			[input, ...stripPlugins(source, bus, bus.channelCount), destination, routing.outputGain(source)].join('\n'));
	});
	const masterBus = routing.masterAuxInput;
	const masterTrack = routing.masterOnTrack ? element('TRACK', { id: nextId(), name: 'Master', soundscaperMasterStrip: true },
		[masterBus === undefined ? '' : auxiliaryInput(masterBus, routing.inputWidth(masterStrip)), ...stripPlugins(masterStrip, master, project.masterChannels),
			outputDevice(routing.destination(masterStrip)),
			routing.outputGain(masterStrip)].join('\n')) : '';
	const detectorTracks = routing.detectors.map(({ trackId, bus, width }) => element('TRACK', { id: trackId, name: 'Gate detector' },
		auxiliaryInput(bus, width) + outputDevice('(none)')));
	const masterReturn = routing.masterOnTrack || masterBus === undefined ? '' : element('TRACK', { id: nextId(), name: 'Master input' },
		auxiliaryInput(masterBus, routing.inputWidth(masterStrip)) + outputDevice('(default audio output)'));
	const edit = element('EDIT', { soundscaperProjectSampleRate: sampleRate, alwaysUseRelativePaths: true,
		...(project.masterChannels > 2 && { soundscaperMasterChannels: project.masterChannels }),
		...(routing.mainAuxInput !== undefined && { soundscaperMainAuxBus: routing.mainAuxInput }),
		...(routing.mainSpeakerMix && { soundscaperMainSpeakerMix: routing.mainSpeakerMix }),
		...(hasClipTails ? { soundscaperClipTails: true } : {}) }, [
		tempoSequence.xml,
		element('TRANSPORT', { looping: project.loop.enabled, loopPoint1: project.loop.startFrame / sampleRate / playbackRate,
			loopPoint2: project.loop.endFrame / sampleRate / playbackRate }),
		legacyTracktionMarkers(project, playbackRate, nextId),
		masterVolume,
		routing.masterOnTrack ? '' : routing.outputGain(masterStrip),
		...(masterEffects.length ? [element('MASTERPLUGINS', {}, masterEffects.join('\n'))] : []),
		...(routing.auxiliaryBuses.length ? [element('AUXBUSNAMES', {}, routing.auxiliaryBuses.map((bus, index) =>
			element('NAME', { bus: index, name: bus.name })).join('\n'))] : []),
		...timeline,
		...buses,
		masterTrack,
		...detectorTracks,
		masterReturn,
	].join('\n'));
	return { edit, media, reversedMedia, hasAiDenoise, effectStateBodies: savedPlugins.bodies, effectInstances: savedPlugins.instances, omitMedia: (sourceId: string) => (timelineOnly || previewTrackId !== undefined || varispeed || midiFallbacks.has(sourceId))
		&& !retainedSources.has(sourceId) };
}

function outputDevice(name: string): string {
	return element('OUTPUTDEVICES', {}, element('DEVICE', { name }));
}

function waveClip(clip: AudioClipLeaf, { source, path }: EditMedia, project: AudioWarpRuntimeProject, playbackRate: number,
	id: number, groupID: number | undefined, timelineOnly: boolean, crossfades: ClipCrossfadeRanges | undefined,
	rack: ReturnType<typeof legacyTracktionClipRack>, reversedPath: string | undefined): string {
	const { sampleRate } = project;
	const { durationFrames, timelineStartFrame, gain } = clip;
	if (durationFrames === undefined || timelineStartFrame === undefined) unsupported('unresolved audio clips');
	const extensions = readClipLoop(clip) ? withoutClipLoop(clip.opaqueExtensions) : clip.opaqueExtensions;
	if (clip.avLinkId || (!timelineOnly && clip.binItemId)
		|| (Object.keys(extensions).length && !(timelineOnly && hasOnlyAudacityClipMetadata(extensions)))) unsupported('audio clip processing or links');
	if (playbackRate !== 1 && (timelineStartFrame + durationFrames) / sampleRate / playbackRate > 48 * 3600) {
		unsupported('a playback timeline longer than 48 hours');
	}
	const { offset, speed, pitch, stretchMode, warp, loop, stretchPlaybackRate, stretchSampleRate } =
		legacyTracktionClipTime(project, { ...clip, durationFrames, timelineStartFrame }, source, playbackRate);
	const canFilterDownsampling = !warp && stretchMode === 0;
	const { windows, ...fades } = legacyTracktionFades(clip, crossfades, durationFrames, sampleRate * playbackRate, offset);
	const envelope = legacyTracktionClipEnvelope(clip.envelope, durationFrames, sampleRate * playbackRate, offset);
	const children = [warp, windows, envelope].filter(Boolean).concat(rack?.plugins ?? []);
	return element('AUDIOCLIP', {
		id, source: reversedPath ?? path, name: clip.title, start: timelineStartFrame / sampleRate / playbackRate, length: durationFrames / sampleRate / playbackRate,
		...(groupID !== undefined && { groupID }),
		offset, speed, sync: clip.anchor === 'sample' || playbackRate !== 1 ? 1 : 0,
		...(canFilterDownsampling && { soundscaperFilterDownsampling: true }),
		...(loop && { ...loop, soundscaperClipLoop: true }),
		...(stretchPlaybackRate !== undefined && { soundscaperStretchPlaybackRate: stretchPlaybackRate }),
		...(stretchSampleRate !== undefined && { soundscaperStretchSampleRate: stretchSampleRate }),
		isReversed: clip.reversed && !reversedPath, elastiqueMode: stretchMode,
		...(pitch && { pitchChange: pitch }),
		...(pitch && clip.preserveFormants && { elastiqueOptions: '1/0/0/1/64' }),
		...((rack || envelope) && { soundscaperClipRackTail: rack?.tail ?? 0 }),
		mute: gain === 0, gain: gain === 0 ? 0 : 20 * Math.log10(gain),
		...fades,
		...colour(clip.color),
	}, children.length ? children.join('\n') : undefined);
}

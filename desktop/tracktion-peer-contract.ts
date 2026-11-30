/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionAudioDeviceCommand, TracktionAudioDeviceReply, TracktionAudioSetup } from '../src/soundscaper/tracktion-audio-device-contract.ts';
import type { DynamicsAnalysisWindow } from '../src/common/editor/engine/dynamics-analysis-telemetry.ts';
import { isAudioEditorProjectSampleRate } from '../src/common/editor/project-sample-rate.ts';
import { isTracktionAutomationValue, TRACKTION_AUTOMATION_RANGES, type TracktionAutomationCommand,
	type TracktionAutomationPage } from '../src/soundscaper/tracktion-automation-contract.ts';
import type { TracktionEffectEdit, TracktionEffectPage } from '../src/soundscaper/tracktion-effect-contract.ts';
import type { TracktionLiveInput } from '../src/soundscaper/tracktion-live-input-contract.ts';
import { readTracktionEqSpectrum, type TracktionEqSpectrum, type TracktionEqSpectrumRequest } from '../src/soundscaper/tracktion-parametric-eq-contract.ts';
import { readTracktionDynamicsAnalysis, type TracktionDynamicsAnalysisRequest } from '../src/soundscaper/tracktion-rack-settings-contract.ts';
import { readTracktionRouting, readTracktionTrackMix, type TracktionRoutingCommand, type TracktionTrackMix,
	type TracktionTrackRouting } from '../src/soundscaper/tracktion-routing-contract.ts';
import {
	TRACKTION_CLIP_PAGE_LIMIT, TRACKTION_PASTE_REPLY_LIMIT, TRACKTION_RANGE_REMOVAL_REPLY_LIMIT, TRACKTION_TRACK_PAGE_SIZE,
	type TracktionAutomationPointResult, type TracktionClipCommand, type TracktionClipPage,
	type TracktionEditResult, type TracktionMixCommand, type TracktionProjectPage, type TracktionPasteCommand, type TracktionRangeCommand,
	type TracktionRecordingCommand, type TracktionRecordingResult, type TracktionRenderCommand,
	type TracktionTransportCommand, type TracktionTransportObservation, type TracktionTransportView,
} from '../src/soundscaper/tracktion-project-contract.ts';
import { readClosedDomainArray, readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { readTracktionEffectTimings, type TracktionEffectTimingPage } from './tracktion-cpu-profile.ts';
import type { TracktionRenderClipInput } from '../src/soundscaper/tracktion-snapshot-render-contract.ts';
import type { TracktionMidiAuditionCommand } from '../src/soundscaper/tracktion-midi-audition-contract.ts';

import { readTracktionAudioDeviceReply } from './tracktion-audio-device-wire.ts';
import { readTracktionLiveInput, readTracktionLiveInputBlock, type TracktionLiveInputWireBlock } from './tracktion-live-input-wire.ts';
import { readTracktionHostedOutput } from './tracktion-hosted-output-wire.ts';
import type { TracktionHostedOutputCommand, TracktionHostedOutputPacket } from '../src/soundscaper/tracktion-hosted-output-contract.ts';
import type { TracktionEffectScope, TracktionOfflineEffectIdentity } from './tracktion-offline-effects.ts';

export const TRACKTION_CONTROL_BYTES = 64 * 1024;
const PAGE_SIZE = 32;

type Revision = Readonly<{ revision: number }>;
type UseAudioProfile = Readonly<{ kind: 'useAudioProfile' }> & TracktionAudioSetup;

export type TracktionCommand =
	| Readonly<{ kind: 'project'; offset: number }>
	| (Revision & Readonly<{ kind: 'clips'; trackId: string; offset: number }>)
	| (Revision & Readonly<{ kind: 'addTrack'; name: string }>)
	| (Revision & Readonly<{ kind: 'duplicateTrack'; trackId: string }>)
	| (Revision & Readonly<{ kind: 'insertOfflineEffect'; trackId: string }> & TracktionOfflineEffectIdentity)
	| TracktionMixCommand
	| TracktionRoutingCommand
	| TracktionAutomationCommand
	| TracktionEffectEdit
	| (Revision & Readonly<{
		kind: 'import'; trackId: string; asset: string; name: string; start: number; sourceOffset: number; frames: number;
	}>)
	| (Revision & Readonly<{ kind: 'importFile'; trackId: string; asset: string; name: string; start: number }>)
	| (Revision & TracktionClipCommand)
	| (Revision & TracktionRangeCommand)
	| (Revision & TracktionPasteCommand)
	| (Revision & Readonly<{ kind: 'undo' | 'redo' | 'save' }>)
	| (Revision & TracktionRenderCommand & Readonly<{ asset: string }>)
	| (Revision & Readonly<{ kind: 'renderPcm' | 'renderPcmFile'; asset: string; start: number; end: number; clipInput?: TracktionRenderClipInput; playbackRate?: number }>)
	| (Revision & Readonly<{ kind: 'archive'; asset: string }>)
	| TracktionMidiAuditionCommand
	| TracktionAudioDeviceCommand
	| UseAudioProfile
	| Readonly<{ kind: 'openCapture'; channelCount: number }>
	| Readonly<{ kind: 'readCapture'; frames: number }>
	| TracktionHostedOutputCommand
	| Readonly<{ kind: 'preparePlaybackEffects' }>
	| Readonly<{ kind: 'servicePlaybackEffects' }>
	| Readonly<{ kind: 'transportObservation' }>
	| Readonly<{ kind: 'effectTimings'; offset: number }>
	| TracktionTransportCommand
	| TracktionEqSpectrumRequest
	| TracktionDynamicsAnalysisRequest
	| TracktionRecordingCommand;

export type TracktionReply<Command extends TracktionCommand> = Command extends { kind: 'openCapture' } ? TracktionLiveInput
	: Command extends { kind: 'effectTimings' } ? TracktionEffectTimingPage
	: Command extends TracktionEqSpectrumRequest ? TracktionEqSpectrum | null
	: Command extends TracktionDynamicsAnalysisRequest ? DynamicsAnalysisWindow | null
	: Command extends { kind: 'readCapture' } ? TracktionLiveInputWireBlock
	: Command extends { kind: 'readHostedOutput' } ? TracktionHostedOutputPacket<string>
	: Command extends { kind: 'prepareHostedOutput' } ? TracktionTransportView
	: Command extends { kind: 'setPlaybackWorkers' } ? Readonly<{ workerCount: number }>
	: Command extends { kind: 'completeHostedPlayback' } ? TracktionTransportObservation
	: Command extends { kind: 'preparePlaybackEffects' } ? boolean
	: Command extends { kind: 'servicePlaybackEffects' } ? Readonly<{ processed: number; playing: boolean }>
	: Command extends { kind: 'project' } ? TracktionProjectPage
	: Command extends { kind: 'trackAutomation' } ? TracktionAutomationPage
		: Command extends { kind: 'clips' } ? TracktionClipPage
		: Command extends { kind: 'offlineEffects' } ? TracktionEffectPage
		: Command extends { kind: 'trackMix' } ? TracktionTrackMix
		: Command extends { kind: 'trackRouting' } ? TracktionTrackRouting
			: Command extends TracktionAudioDeviceCommand ? TracktionAudioDeviceReply<Command>
	: Command extends UseAudioProfile | TracktionMidiAuditionCommand ? null
					: Command extends { kind: 'transportObservation' } ? TracktionTransportObservation
						: Command extends TracktionTransportCommand | { kind: 'startRecording' } ? TracktionTransportView
							: Command extends { kind: 'setAutomationPoint' } ? TracktionAutomationPointResult
								: Command extends { kind: 'finishRecording' } ? TracktionRecordingResult : TracktionEditResult;

const transportKinds = new Set<TracktionCommand['kind']>([
	'transportStatus', 'prepareOutput', 'prepareHostedOutput', 'play', 'playSelection', 'stop', 'seek', 'setLoop', 'setPlaybackMonitoring',
	'setAutomationPreview', 'setRoutingPreview', 'setFilterPreview', 'setCompressorPreview', 'setRackControl', 'startRecording',
	'setRackEffectSettings', 'setParametricEq', 'auditionParametricEqBand',
]);

export class TracktionRejectedCommand extends Error {}

export function tracktionEffectCommandScope(command: TracktionCommand): TracktionEffectScope | null {
	switch (command.kind) {
		case 'preparePlaybackEffects': case 'servicePlaybackEffects': case 'readHostedOutput':
		case 'stop': case 'completeHostedPlayback': return 'playback';
		case 'render': case 'renderPcm': case 'renderPcmFile': return 'render';
		default: return null;
	}
}

export function tracktionCommandTimeout(command: TracktionCommand): number {
	if (command.kind === 'preparePlaybackEffects') return 150_000;
	return ['render', 'renderPcm', 'renderPcmFile', 'archive', 'copyRange', 'cutRange', 'pasteRange'].includes(command.kind) ? 120_000 : 15_000;
}

export function inspectTracktionReply<Command extends TracktionCommand>(
	parsed: unknown,
	command: Command,
): TracktionReply<Command> {
	const header = readClosedDomainRecord(parsed, 'Tracktion reply', ['ok', 'error', 'detail', 'value'], ['ok']);
	if (header.ok === false) {
		const failure = readClosedDomainRecord(parsed, 'Tracktion refusal', ['ok', 'error', 'detail']);
		const detail = boundedText(failure.detail);
		if (failure.error === 'request') throw new TracktionRejectedCommand(detail);
		if (failure.error === 'session') throw new Error(detail);
		throw new TypeError('Unknown Tracktion refusal.');
	}
	if (header.ok !== true) throw new TypeError('Invalid Tracktion success flag.');
	const { value } = readClosedDomainRecord(parsed, 'Tracktion success', ['ok', 'value']);
	if (command.kind === 'effectTimings') return readTracktionEffectTimings(value, command.offset) as TracktionReply<Command>;
	if (command.kind === 'openCapture') return readTracktionLiveInput(value, command.channelCount) as TracktionReply<Command>;
	if (command.kind === 'readParametricEqSpectrum') return readTracktionEqSpectrum(value) as TracktionReply<Command>;
	if (command.kind === 'readDynamicsAnalysis') return readTracktionDynamicsAnalysis(value) as TracktionReply<Command>;
	if (command.kind === 'readCapture') return readTracktionLiveInputBlock(value, command.frames) as TracktionReply<Command>;
	if (command.kind === 'readHostedOutput') return readTracktionHostedOutput(value, command.blocks) as TracktionReply<Command>;
	if (command.kind === 'setPlaybackWorkers') {
		const { workerCount } = readClosedDomainRecord(value, 'Tracktion playback workers', ['workerCount']);
		const count = nonnegativeInteger(workerCount);
		if (count > command.workers) throw new TypeError('Tracktion exceeded the playback worker limit.');
		return { workerCount: count } as TracktionReply<Command>;
	}
	if (command.kind === 'completeHostedPlayback') return readTracktionTransport(value, false) as TracktionReply<Command>;
	if (command.kind === 'preparePlaybackEffects') {
		if (typeof value !== 'boolean') throw new TypeError('Invalid Tracktion playback effect preparation.');
		return value as TracktionReply<Command>;
	}
	if (command.kind === 'servicePlaybackEffects') {
		const { processed, playing } = readClosedDomainRecord(value, 'Tracktion playback effect service', ['processed', 'playing']);
		if (typeof playing !== 'boolean') throw new TypeError('Invalid Tracktion playback effect state.');
		return { processed: nonnegativeInteger(processed), playing } as TracktionReply<Command>;
	}
	// The command's discriminator selects the closed reply schema.
	if (command.kind === 'project') return readTracktionProjectPage(value, command.offset) as TracktionReply<Command>;
	if (command.kind === 'clips') return readTracktionClipPage(value, command) as TracktionReply<Command>;
	if (command.kind === 'offlineEffects') return readTracktionEffects(value, command) as TracktionReply<Command>;
	if (command.kind === 'trackMix') return readTracktionTrackMix(value) as TracktionReply<Command>;
	if (command.kind === 'trackRouting') return readTracktionRouting(value) as TracktionReply<Command>;
	if (command.kind === 'trackAutomation') return readTracktionAutomation(value, command) as TracktionReply<Command>;
	if (command.kind === 'audioHosts' || command.kind === 'audioDevices' || command.kind === 'setAudioSetup') {
		return readTracktionAudioDeviceReply(value, command) as TracktionReply<Command>;
	}
	if (command.kind === 'useAudioProfile' || command.kind === 'renderMidiAudition') {
		if (value !== null) throw new TypeError(`Invalid Tracktion ${command.kind} acknowledgement.`);
		return value as TracktionReply<Command>;
	}
	if (command.kind === 'transportObservation' || transportKinds.has(command.kind)) {
		return readTracktionTransport(value, command.kind !== 'transportObservation') as TracktionReply<Command>;
	}
	if (!('revision' in command)) throw new TypeError('A Tracktion edit command requires a revision.');
	const fields = command.kind === 'setAutomationPoint' ? ['revision', 'itemId', 'pointIndex'] : ['revision', 'itemId'];
	const permitsInsertion = command.kind === 'addTrack' || command.kind === 'duplicateTrack';
	const finishesRecording = command.kind === 'finishRecording';
	const discarding = finishesRecording && command.discard;
	const rangeRemovesClips = (command.kind === 'deleteRange' || command.kind === 'cutRange') && command.trackId !== null;
	const overlapPaste = command.kind === 'pasteRange' && command.mode === 'overlap';
	const historyCommand = command.kind === 'undo' || command.kind === 'redo';
	const editedClipField = command.kind === 'trim' ? 'trimmedClip' : command.kind === 'importFile' ? 'importedClip'
		: command.kind === 'moveClip' || command.kind === 'duplicateClip' ? 'placedClip'
		: finishesRecording && !discarding ? 'recordedClip' : undefined;
	const permitsHistory = permitsInsertion || editedClipField !== undefined || command.kind === 'split' || rangeRemovesClips || overlapPaste
		|| historyCommand || command.kind === 'setTrackMix' || command.kind === 'setAutomationPoint'
		|| command.kind === 'removeAutomationPoint' || command.kind === 'clearAutomation' || command.kind === 'deleteClip'
		|| command.kind === 'setTrackOutput' || command.kind === 'setTrackCompressor';
	const allowed = permitsHistory ? [...fields, 'history'] : [...fields];
	if (permitsInsertion) allowed.push('insertion');
	if (editedClipField) allowed.push(editedClipField);
	if (command.kind === 'split') allowed.push('splitClips');
	if (rangeRemovesClips) allowed.push('removedClipIds');
	if (overlapPaste) allowed.push('pastedClips');
	if (historyCommand) allowed.push('timelineUnchanged');
	if (finishesRecording) allowed.push('transport');
	const result = readClosedDomainRecord(value, 'Tracktion edit result', allowed, fields);
	const revision = nonnegativeInteger(result.revision);
	const advanced = revision - command.revision;
	// A racing Discard can remove a take that PipeWire already recovered.
	if (advanced < 0 || advanced > (discarding ? 2 : 1) || (discarding && advanced === 1)) {
		throw new TypeError('A Tracktion edit returned an invalid revision.');
	}
	const edited = advanced === 1;
	if ((command.kind === 'copyRange' && edited) || ((command.kind === 'cutRange' || command.kind === 'pasteRange') && !edited)) {
		throw new TypeError('A Tracktion clipboard command returned an invalid revision.');
	}
	const createsItem = permitsInsertion || command.kind === 'import' || command.kind === 'importFile'
		|| command.kind === 'split' || command.kind === 'duplicateClip' || command.kind === 'insertOfflineEffect'
		|| (command.kind === 'finishRecording' && edited && !command.discard);
	const itemId = createsItem ? readItemId(result.itemId) : null;
	if ((!createsItem && result.itemId !== null) || (createsItem && !edited)) {
		throw new TypeError('A Tracktion edit returned an invalid created item.');
	}
	const history = result.history === undefined ? {} : { history: readEditHistory(result.history) };
	const { timelineUnchanged } = result;
	if (timelineUnchanged !== undefined && (timelineUnchanged !== true || !edited || result.history === undefined)) {
		throw new TypeError('Invalid Tracktion history timeline acknowledgement.');
	}
	const transport = result.transport === undefined ? undefined : readTracktionTransport(result.transport, false);
	if (transport?.recording) throw new TypeError('A finished Tracktion recording is still armed.');
	const edit = { revision, itemId, ...history, ...(transport && { transport }), ...(timelineUnchanged === true && { timelineUnchanged }) };
	if (command.kind === 'setAutomationPoint') {
		const pointIndex = nonnegativeInteger(result.pointIndex);
		if (!edited && command.index !== pointIndex) throw new TypeError('Tracktion returned an inconsistent unchanged automation point.');
		return Object.freeze({ revision, itemId: null, pointIndex, ...history }) as TracktionReply<Command>;
	}
	if (editedClipField && result[editedClipField] !== undefined) {
		const placement = readIndexedClip(result[editedClipField]);
		const expectedId = command.kind === 'trim' || command.kind === 'moveClip' ? command.clipId : itemId;
		if (!edited || placement.clip.id !== expectedId) throw new TypeError('Tracktion returned an inconsistent edited clip.');
		return Object.freeze({ ...edit, [editedClipField]: placement }) as TracktionReply<Command>;
	}
	if (command.kind === 'split' && result.splitClips !== undefined) {
		const reply = readClosedDomainRecord(result.splitClips, 'Tracktion split clips', ['left', 'right']);
		const left = readIndexedClip(reply.left);
		const right = readIndexedClip(reply.right);
		if (!edited || left.clip.id !== command.clipId || right.clip.id !== itemId || left.clip.id === right.clip.id
			|| left.index === right.index || left.clip.end !== command.frame || right.clip.start !== command.frame) {
			throw new TypeError('Tracktion returned inconsistent split clips.');
		}
		return Object.freeze({ ...edit, splitClips: Object.freeze({ left, right }) }) as TracktionReply<Command>;
	}
	if (rangeRemovesClips && result.removedClipIds !== undefined) {
		const removedClipIds = readClosedDomainArray(result.removedClipIds, 'Tracktion removed clip IDs', 1, TRACKTION_RANGE_REMOVAL_REPLY_LIMIT).map(readItemId);
		if (!edited || new Set(removedClipIds).size !== removedClipIds.length) throw new TypeError('Tracktion returned inconsistent removed clips.');
		return Object.freeze({ ...edit, removedClipIds: Object.freeze(removedClipIds) }) as TracktionReply<Command>;
	}
	if (overlapPaste && result.pastedClips !== undefined) {
		const pastedClips = readClosedDomainArray(result.pastedClips, 'Tracktion pasted clips', 1, TRACKTION_PASTE_REPLY_LIMIT).map(readIndexedClip);
		const ids = new Set(pastedClips.map(({ clip }) => clip.id));
		if (ids.size !== pastedClips.length || pastedClips.some(({ clip, index }, position) => clip.start < command.start
			|| index <= (pastedClips[position - 1]?.index ?? -1))) throw new TypeError('Tracktion returned inconsistent pasted clips.');
		return Object.freeze({ ...edit, pastedClips: Object.freeze(pastedClips) }) as TracktionReply<Command>;
	}
	const insertion = result.insertion === undefined ? {} : { insertion: readTrackInsertion(result.insertion, itemId) };
	return Object.freeze({ ...edit, ...insertion }) as TracktionReply<Command>;
}

function readIndexedClip(value: unknown) {
	const { clip, index } = readClosedDomainRecord(value, 'Tracktion edited clip', ['clip', 'index']);
	return Object.freeze({ clip: readClip(clip), index: nonnegativeInteger(index) });
}

function readEditHistory(value: unknown) {
	const { canUndo, canRedo } = readClosedDomainRecord(value, 'Tracktion edit history', ['canUndo', 'canRedo']);
	if (typeof canUndo !== 'boolean' || typeof canRedo !== 'boolean') throw new TypeError('Invalid Tracktion edit history.');
	return Object.freeze({ canUndo, canRedo });
}

function readTrackInsertion(value: unknown, itemId: string | null) {
	const { track, index } = readClosedDomainRecord(value, 'Tracktion track insertion', ['track', 'index']);
	const inserted = readTrack(track);
	if (inserted.id !== itemId) throw new TypeError('Tracktion returned an inconsistent inserted track.');
	return Object.freeze({ track: inserted, index: nonnegativeInteger(index) });
}

const observationRequiredFields = ['playing', 'recording', 'frame'] as const;
const observationFields = [...observationRequiredFields, 'interruptedTake', 'outputInterrupted', 'loopOrPunchRecording', 'shortPlaybackLoop'] as const;
const transportRequiredFields = ['ready', ...observationRequiredFields] as const;
const transportFields = ['ready', 'latencyFrames', ...observationFields] as const;

function readTracktionTransport(value: unknown, includeReadiness: boolean): TracktionTransportObservation {
	const { ready, playing, recording, frame, latencyFrames, interruptedTake, outputInterrupted, loopOrPunchRecording, shortPlaybackLoop } = readClosedDomainRecord(
		value, 'Tracktion transport', includeReadiness ? transportFields : observationFields,
		includeReadiness ? transportRequiredFields : observationRequiredFields,
	);
	if ((includeReadiness && typeof ready !== 'boolean') || typeof playing !== 'boolean' || typeof recording !== 'boolean') {
		throw new TypeError('Invalid Tracktion transport state.');
	}
	if (outputInterrupted !== undefined && outputInterrupted !== true) throw new TypeError('Invalid Tracktion output state.');
	if (loopOrPunchRecording !== undefined && loopOrPunchRecording !== true) throw new TypeError('Invalid Tracktion loop or punch recording state.');
	if (shortPlaybackLoop !== undefined && shortPlaybackLoop !== true) throw new TypeError('Invalid Tracktion short playback loop state.');
	const transport = { playing, recording, frame: nonnegativeInteger(frame), ...(typeof ready === 'boolean' ? { ready } : {}),
		...(latencyFrames !== undefined && { latencyFrames: nonnegativeInteger(latencyFrames) }),
		...(outputInterrupted ? { outputInterrupted: true as const } : {}),
		...(loopOrPunchRecording === true ? { loopOrPunchRecording: true as const } : {}),
		...(shortPlaybackLoop === true ? { shortPlaybackLoop: true as const } : {}) };
	if (interruptedTake === undefined) return Object.freeze(transport);
	if (recording) throw new TypeError('An interrupted Tracktion recording is still armed.');
	const { revision, itemId } = readClosedDomainRecord(interruptedTake, 'Interrupted Tracktion take', ['revision', 'itemId']);
	return Object.freeze({
		...transport,
		interruptedTake: Object.freeze({ revision: nonnegativeInteger(revision), itemId: itemId === null ? null : readItemId(itemId) }),
	});
}

function readTracktionProjectPage(value: unknown, offset: number): TracktionProjectPage {
	const page = readClosedDomainRecord(
		value, 'Tracktion project page', ['revision', 'sampleRate', 'canUndo', 'canRedo', 'tracks', 'nextOffset'],
	);
	const sampleRate = nonnegativeInteger(page.sampleRate);
	if (!isAudioEditorProjectSampleRate(sampleRate) || typeof page.canUndo !== 'boolean' || typeof page.canRedo !== 'boolean') {
		throw new TypeError('Invalid Tracktion project page.');
	}
	const tracks = readClosedDomainArray(page.tracks, 'Tracktion tracks', 0, TRACKTION_TRACK_PAGE_SIZE).map(readTrack);
	return Object.freeze({
		revision: nonnegativeInteger(page.revision), sampleRate, canUndo: page.canUndo, canRedo: page.canRedo,
		nextOffset: readNextOffset(page.nextOffset, offset, tracks.length, TRACKTION_TRACK_PAGE_SIZE), tracks: Object.freeze(tracks),
	});
}

function readTrack(value: unknown) {
	const { id, name, clipCount } = readClosedDomainRecord(value, 'Tracktion track', ['id', 'name', 'clipCount']);
	return Object.freeze({ id: readItemId(id), name: boundedText(name), clipCount: nonnegativeInteger(clipCount) });
}

function readClip(value: unknown) {
	const { id, name, start: first, end: last, sourceOffset } = readClosedDomainRecord(
		value, 'Tracktion clip', ['id', 'name', 'start', 'end', 'sourceOffset'],
	);
	const start = nonnegativeInteger(first);
	const end = nonnegativeInteger(last);
	if (end <= start) throw new TypeError('A Tracktion clip has an invalid range.');
	return Object.freeze({ id: readItemId(id), name: boundedText(name), start, end, sourceOffset: nonnegativeInteger(sourceOffset) });
}

function readTracktionClipPage(value: unknown, command: Extract<TracktionCommand, { kind: 'clips' }>): TracktionClipPage {
	const page = readClosedDomainRecord(value, 'Tracktion clip page', ['revision', 'clips', 'nextOffset']);
	if (page.revision !== command.revision) throw new TypeError('A Tracktion clip page has changed revision.');
	const clips = readClosedDomainArray(page.clips, 'Tracktion clips', 0, TRACKTION_CLIP_PAGE_LIMIT).map(readClip);
	// A clip page can reach the byte limit before it reaches the row limit.
	return Object.freeze({
		revision: command.revision, nextOffset: readNextOffset(page.nextOffset, command.offset, clips.length, clips.length),
		clips: Object.freeze(clips),
	});
}

function readNextOffset(value: unknown, offset: number, length: number, pageSize = PAGE_SIZE): number | null {
	if (value === null) return null;
	if (length === 0 || length !== pageSize || value !== offset + length || !Number.isSafeInteger(value)) {
		throw new TypeError('Invalid Tracktion page cursor.');
	}
	return value as number;
}

function readTracktionAutomation(value: unknown, command: Extract<TracktionAutomationCommand, { kind: 'trackAutomation' }>): TracktionAutomationPage {
	const page = readClosedDomainRecord(value, 'Tracktion automation page', ['revision', 'points', 'nextOffset']);
	if (page.revision !== command.revision) throw new TypeError('A Tracktion automation page has changed revision.');
	let previousFrame = -1;
	const points = readClosedDomainArray(page.points, 'Tracktion automation points', 0, PAGE_SIZE).map((entry) => {
		const point = readClosedDomainRecord(entry, 'Tracktion automation point', ['frame', 'value', 'curve']);
		const frame = nonnegativeInteger(point.frame);
		if (frame < previousFrame || !isTracktionAutomationValue(point.value, TRACKTION_AUTOMATION_RANGES[command.parameter])
			|| !isTracktionAutomationValue(point.curve, [-1, 1])) throw new TypeError('Invalid Tracktion automation point.');
		previousFrame = frame;
		return Object.freeze({ frame, value: point.value, curve: point.curve });
	});
	return Object.freeze({ revision: command.revision, points: Object.freeze(points),
		nextOffset: readNextOffset(page.nextOffset, command.offset, points.length) });
}

function readTracktionEffects(value: unknown, command: Extract<TracktionEffectEdit, { kind: 'offlineEffects' }>): TracktionEffectPage {
	const page = readClosedDomainRecord(value, 'Tracktion effects page', ['revision', 'slots', 'nextOffset']);
	if (page.revision !== command.revision) throw new TypeError('A Tracktion effect page has changed revision.');
	const slots = readClosedDomainArray(page.slots, 'Tracktion effects', 0, PAGE_SIZE).map((entry) => {
		const { id, name, format } = readClosedDomainRecord(entry, 'Tracktion effect', ['id', 'name', 'format']);
		return Object.freeze({ id: readItemId(id), name: boundedText(name), format: boundedText(format) });
	});
	return Object.freeze({ revision: command.revision, slots: Object.freeze(slots),
		nextOffset: readNextOffset(page.nextOffset, command.offset, slots.length) });
}

function boundedText(value: unknown): string {
	if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 512) {
		throw new TypeError('Invalid Tracktion text.');
	}
	return value;
}

function nonnegativeInteger(value: unknown): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
		throw new TypeError('Invalid Tracktion integer.');
	}
	return value;
}

function readItemId(value: unknown): string {
	if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/u.test(value) || BigInt(value) > 18_446_744_073_709_551_615n) {
		throw new TypeError('Invalid Tracktion item ID.');
	}
	return value;
}

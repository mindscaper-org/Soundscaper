/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClosedDomainField, readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { isTracktionAutomationParameter, isTracktionAutomationValue, TRACKTION_AUTOMATION_RANGES } from '../src/soundscaper/tracktion-automation-contract.ts';
import { isTracktionPlaybackRate } from '../src/soundscaper/tracktion-edit-projection.ts';
import { isTracktionFilterControl } from '../src/soundscaper/tracktion-filter-contract.ts';
import { isTracktionHostedOutputRate, TRACKTION_HOSTED_OUTPUT_MAX_BLOCKS } from '../src/soundscaper/tracktion-hosted-output-contract.ts';
import type { TracktionProjectCommand } from '../src/soundscaper/tracktion-project-contract.ts';
import { isTracktionRackControl, isTracktionRackControlValue } from '../src/soundscaper/tracktion-rack-control.ts';
import { isTracktionCompressorControl, tracktionCompressorControlRange,
	validateTracktionRackId, validateTracktionRackSettingsRequest } from '../src/soundscaper/tracktion-rack-settings-contract.ts';
import { validateTracktionEqRequest } from '../src/soundscaper/tracktion-parametric-eq-contract.ts';
import { readTracktionCompressor, readTracktionTrackOutput } from '../src/soundscaper/tracktion-routing-contract.ts';

import { readTracktionAudioDeviceId, readTracktionAudioSetup, tracktionAudioSetupFields } from './tracktion-audio-device-wire.ts';

const SESSION_ID = /^[a-f0-9]{32}$/u;
const ITEM_ID = /^[1-9][0-9]{0,19}$/u;
const rangeFields = ['kind', 'sessionId', 'revision', 'mode', 'trackId', 'start', 'end'] as const;
const renderRangeFields = ['kind', 'sessionId', 'revision', 'start', 'end'] as const;
const automationFields = ['kind', 'sessionId', 'revision', 'trackId', 'parameter'] as const;
const fields = {
	create: ['kind', 'sampleRate'],
	open: ['kind'],
	project: ['kind', 'sessionId', 'offset'],
	clips: ['kind', 'sessionId', 'revision', 'trackId', 'offset'],
	addTrack: ['kind', 'sessionId', 'revision', 'name'],
	duplicateTrack: ['kind', 'sessionId', 'revision', 'trackId'],
	trackMix: ['kind', 'sessionId', 'revision', 'trackId'],
	trackRouting: ['kind', 'sessionId', 'revision', 'trackId'],
	setTrackOutput: ['kind', 'sessionId', 'revision', 'trackId', 'output'],
	setTrackCompressor: ['kind', 'sessionId', 'revision', 'trackId', 'compressor'],
	trackAutomation: [...automationFields, 'offset'],
	setAutomationPoint: [...automationFields, 'index', 'frame', 'value', 'curve'],
	removeAutomationPoint: [...automationFields, 'index'],
	clearAutomation: automationFields,
	offlineEffects: ['kind', 'sessionId', 'revision', 'trackId', 'offset'],
	offlineEffectCatalog: ['kind', 'sessionId'],
	scanOfflineEffects: ['kind', 'sessionId'],
	addOfflineEffect: ['kind', 'sessionId', 'revision', 'trackId', 'installationId'],
	removeOfflineEffect: ['kind', 'sessionId', 'revision', 'trackId', 'slotId'],
	setTrackMix: ['kind', 'sessionId', 'revision', 'trackId', 'gainDb', 'pan', 'muted', 'solo'],
	import: ['kind', 'sessionId', 'revision', 'trackId', 'start'],
	trim: ['kind', 'sessionId', 'revision', 'clipId', 'start', 'end'],
	split: ['kind', 'sessionId', 'revision', 'clipId', 'frame'],
	moveClip: ['kind', 'sessionId', 'revision', 'clipId', 'trackId', 'start'],
	duplicateClip: ['kind', 'sessionId', 'revision', 'clipId', 'trackId', 'start'],
	deleteClip: ['kind', 'sessionId', 'revision', 'clipId'],
	deleteRange: rangeFields,
	copyRange: rangeFields,
	cutRange: rangeFields,
	pasteRange: ['kind', 'sessionId', 'revision', 'mode', 'trackId', 'start'],
	undo: ['kind', 'sessionId', 'revision'],
	redo: ['kind', 'sessionId', 'revision'],
	save: ['kind', 'sessionId', 'revision'],
	render: ['kind', 'sessionId', 'revision'],
	archive: ['kind', 'sessionId', 'revision'],
	audioHosts: ['kind', 'sessionId'],
	audioDevices: ['kind', 'sessionId', 'hostId'],
	setAudioSetup: ['kind', 'sessionId', ...tracktionAudioSetupFields],
	transportStatus: ['kind', 'sessionId'],
	transportObservation: ['kind', 'sessionId'],
	prepareOutput: ['kind', 'sessionId'],
	setPlaybackWorkers: ['kind', 'sessionId', 'workers'],
	prepareHostedOutput: ['kind', 'sessionId', 'sampleRate'],
	readHostedOutput: ['kind', 'sessionId', 'blocks'],
	completeHostedPlayback: ['kind', 'sessionId'],
	play: ['kind', 'sessionId', 'frame'],
	playSelection: ['kind', 'sessionId', 'start', 'end'],
	stop: ['kind', 'sessionId'],
	seek: ['kind', 'sessionId', 'frame'],
	setLoop: ['kind', 'sessionId', 'enabled', 'start', 'end'],
	setPlaybackMonitoring: ['kind', 'sessionId', 'enabled', 'gain', 'rate'],
	setAutomationPreview: ['kind', 'sessionId', 'stripId', 'stripKind', 'parameter', 'value'],
	setRoutingPreview: ['kind', 'sessionId', 'edgeId', 'value'],
	setFilterPreview: ['kind', 'sessionId', 'filterId', 'control', 'value'],
	setCompressorPreview: ['kind', 'sessionId', 'rackId', 'control', 'value'],
	setRackControl: ['kind', 'sessionId', 'pluginId', 'control', 'value'],
	setRackEffectSettings: ['kind', 'sessionId', 'rackId', 'effectType', 'settings'],
	setParametricEq: ['kind', 'sessionId', 'eqId', 'settings', 'immediate'],
	auditionParametricEqBand: ['kind', 'sessionId', 'eqId', 'bandId'],
	readParametricEqSpectrum: ['kind', 'sessionId', 'eqId'],
	readDynamicsAnalysis: ['kind', 'sessionId', 'rackId'],
	startRecording: ['kind', 'sessionId', 'revision', 'trackId', 'frame'],
	finishRecording: ['kind', 'sessionId', 'revision', 'discard'],
	close: ['kind', 'sessionId'],
} as const satisfies Record<TracktionProjectCommand['kind'], readonly string[]>;

export function readTracktionProjectRequest(value: unknown): TracktionProjectCommand {
	if (!value || typeof value !== 'object') throw new TypeError('Tracktion requires one project command.');
	const kind = readClosedDomainField(value as Readonly<Record<string, unknown>>, 'kind', 'Tracktion request');
	if (typeof kind !== 'string' || !Object.hasOwn(fields, kind)) {
		throw new TypeError('The Tracktion project command is unsupported.');
	}
	const rangedRender = kind === 'render' && (Object.hasOwn(value, 'start') || Object.hasOwn(value, 'end'));
	const required = rangedRender ? renderRangeFields : fields[kind as keyof typeof fields];
	const optional = kind === 'startRecording' ? 'withoutLoopOrPunch' : kind === 'play' ? 'withoutLoop'
		: kind === 'playSelection' ? 'frequency' : null;
	const request = readClosedDomainRecord(value, 'Tracktion request', optional ? [...required, optional] : required, required);

	if ('sessionId' in request && (typeof request.sessionId !== 'string' || !SESSION_ID.test(request.sessionId))) {
		throw new TypeError('Invalid Tracktion session handle.');
	}
	if (kind === 'setAudioSetup') {
		readTracktionAudioSetup(request);
		return request as TracktionProjectCommand;
	}
	if (kind === 'audioDevices') {
		readTracktionAudioDeviceId(request.hostId, false);
		return request as TracktionProjectCommand;
	}
	const range = kind === 'deleteRange' || kind === 'copyRange' || kind === 'cutRange';
	if (range) {
		const mode = request.mode;
		if ((mode !== 'leaveGap' && mode !== 'perClip' && mode !== 'track' && mode !== 'allTracks')
			|| (mode === 'allTracks') !== (request.trackId === null)) {
			throw new TypeError('Invalid Tracktion range delete mode or track scope.');
		}
	}
	if (kind === 'pasteRange' && !['overlap', 'insertTracks', 'insertAll'].some((mode) => mode === request.mode)) {
		throw new TypeError('Invalid Tracktion paste mode.');
	}
	if ('parameter' in request && !isTracktionAutomationParameter(request.parameter)) {
		throw new TypeError('Invalid Tracktion automation parameter.');
	}
	if (kind === 'setAutomationPreview') {
		const validStrip = request.stripKind === 'master' ? request.stripId === null
			: (request.stripKind === 'track' || request.stripKind === 'mixer-node')
				&& typeof request.stripId === 'string' && /^[a-f0-9]{64}$/u.test(request.stripId);
		if (!validStrip || (request.value !== null && !isTracktionAutomationValue(request.value, request.parameter === 'gainDb' ? [0, 4] : [-1, 1]))) {
			throw new TypeError('Invalid Tracktion automation preview.');
		}
		return request as TracktionProjectCommand;
	}
	if (kind === 'setRoutingPreview') {
		if (typeof request.edgeId !== 'string' || !/^[a-f0-9]{64}$/u.test(request.edgeId)
			|| (request.value !== null && !isTracktionAutomationValue(request.value, [0, 4]))) {
			throw new TypeError('Invalid Tracktion routing preview.');
		}
		return request as TracktionProjectCommand;
	}
	if (kind === 'setFilterPreview') {
		if (typeof request.filterId !== 'string' || !/^[a-f0-9]{64}$/u.test(request.filterId) || !isTracktionFilterControl(request.control)
			|| (request.value !== null && !isTracktionAutomationValue(request.value, request.control === 'q' ? [.1, 30] : [10, 24_000]))) {
			throw new TypeError('Invalid Tracktion filter preview.');
		}
		return request as TracktionProjectCommand;
	}
	if (kind === 'setCompressorPreview') {
		validateTracktionRackId(request.rackId);
		if (!isTracktionCompressorControl(request.control)
			|| (request.value !== null && !isTracktionAutomationValue(request.value, tracktionCompressorControlRange(request.control)))) {
			throw new TypeError('Invalid Tracktion Compressor preview.');
		}
		return request as TracktionProjectCommand;
	}
	if (kind === 'setRackControl') {
		if (typeof request.pluginId !== 'string' || !ITEM_ID.test(request.pluginId)
			|| !isTracktionRackControl(request.control) || !isTracktionRackControlValue(request.control, request.value)) {
			throw new TypeError('Invalid Tracktion rack control.');
		}
		return request as TracktionProjectCommand;
	}
	if (kind === 'setRackEffectSettings') {
		validateTracktionRackSettingsRequest(request);
		return request as TracktionProjectCommand;
	}
	if (kind === 'readDynamicsAnalysis') {
		validateTracktionRackId(request.rackId);
		return request as TracktionProjectCommand;
	}
	if (kind === 'setParametricEq' || kind === 'auditionParametricEqBand' || kind === 'readParametricEqSpectrum') {
		validateTracktionEqRequest(request);
		return request as TracktionProjectCommand;
	}
	if (kind === 'setAutomationPoint' && (!isTracktionAutomationParameter(request.parameter)
		|| !isTracktionAutomationValue(request.value, TRACKTION_AUTOMATION_RANGES[request.parameter])
		|| !isTracktionAutomationValue(request.curve, [-1, 1]))) {
		throw new RangeError('The Tracktion automation value is out of range.');
	}

	for (const [key, field] of Object.entries(request)) {
		if (key === 'kind' || key === 'sessionId' || key === 'parameter') continue;
		if (kind === 'setAutomationPoint' && (key === 'value' || key === 'curve' || (key === 'index' && field === null))) continue;
		if (((range || kind === 'pasteRange') && key === 'mode') || (range && key === 'trackId' && field === null)) continue;
		if (kind === 'setTrackOutput' && key === 'output') readTracktionTrackOutput(field);
		else if (kind === 'setTrackCompressor' && key === 'compressor') readTracktionCompressor(field);
		else if (key === 'clipId' || key === 'trackId' || key === 'slotId') {
			if (typeof field !== 'string' || !ITEM_ID.test(field) || BigInt(field) > 18_446_744_073_709_551_615n) {
				throw new TypeError('Invalid Tracktion item ID.');
			}
		} else if (key === 'installationId') {
			if (typeof field !== 'string' || !/^i[a-f0-9]{15}$/u.test(field)) throw new TypeError('Invalid Tracktion installation ID.');
		} else if (key === 'name') {
			if (typeof field !== 'string' || !field.trim() || Buffer.byteLength(field) > 128 || field.includes('\0')) {
				throw new TypeError('Invalid Tracktion track name.');
			}
		} else if (key === 'frequency') {
			const { minimumFrequency, maximumFrequency } = readClosedDomainRecord(field, 'Tracktion playback frequency range',
				['minimumFrequency', 'maximumFrequency']);
			if (typeof minimumFrequency !== 'number' || typeof maximumFrequency !== 'number'
				|| !Number.isFinite(minimumFrequency) || !Number.isFinite(maximumFrequency)
				|| minimumFrequency < 0 || maximumFrequency <= minimumFrequency || maximumFrequency > 96_000) {
				throw new RangeError('The Tracktion playback frequency range is invalid.');
			}
		} else if (key === 'withoutLoop') {
			if (field !== true) throw new TypeError('Playing without the short loop requires explicit opt-in.');
		} else if (key === 'withoutLoopOrPunch') {
			if (field !== true) throw new TypeError('Recording without loop or punch requires explicit opt-in.');
		} else if (key === 'enabled' || key === 'discard' || key === 'muted' || key === 'solo') {
			if (typeof field !== 'boolean') throw new TypeError('The Tracktion toggle must be a boolean.');
		} else if (key === 'rate') {
			if (!isTracktionPlaybackRate(field)) throw new RangeError('The Tracktion playback rate is out of range.');
		} else if (key === 'gain') {
			if (typeof field !== 'number' || !Number.isFinite(field) || field < 0 || field > 1) {
				throw new RangeError('The Tracktion listening gain is out of range.');
			}
		} else if (key === 'gainDb' || key === 'pan') {
			const low = key === 'gainDb' ? -100 : -1;
			const high = key === 'gainDb' ? 6 : 1;
			if (typeof field !== 'number' || !Number.isFinite(field) || field < low || field > high) {
				throw new RangeError('The Tracktion mixer value is out of range.');
			}
		} else if (typeof field !== 'number' || !Number.isSafeInteger(field) || field < 0) {
			throw new TypeError('Tracktion requires a nonnegative safe integer.');
		}
	}
	if ((kind === 'create' || kind === 'prepareHostedOutput') && !isTracktionHostedOutputRate(request.sampleRate)) {
		throw new TypeError('Invalid Tracktion sample rate.');
	}
	if (kind === 'setPlaybackWorkers' && Number(request.workers) > 8) {
		throw new RangeError('The Tracktion worker count is out of range.');
	}
	if (kind === 'readHostedOutput' && (Number(request.blocks) < 1 || Number(request.blocks) > TRACKTION_HOSTED_OUTPUT_MAX_BLOCKS)) {
		throw new RangeError('The Tracktion hosted output read is out of range.');
	}
	if ((range || rangedRender || kind === 'trim' || kind === 'setLoop' || kind === 'playSelection') && Number(request.start) >= Number(request.end)) {
		throw new RangeError('The Tracktion range is empty.');
	}
	return request as TracktionProjectCommand;
}

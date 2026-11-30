/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	nativeBoundedText,
	nativeDeepFreeze,
	nativeProjectIdentity,
	nativeRecord,
	opaqueId,
	safeInteger,
} from './preload-wire-validations.mjs';
const SHA256 = /^[a-f0-9]{64}$/u;
import { assistanceModelId } from './assistance-preload-model-validation.mjs';

const ASSISTANCE_OPERATIONS = Object.freeze([
	'voice-activity-detection',
	'speech-recognition',
	'word-alignment',
	'speaker-diarization',
	'speech-enhancement',
	'dereverberation',
	'source-separation',
	'audio-tagging',
	'beat-tracking',
	'music-transcription',
	'text-embedding',
	'image-text-embedding',
	'optical-character-recognition',
	'shot-detection',
	'subject-detection',
	'saliency-detection',
	'editorial-generation',
	'text-to-speech',
	'video-keying',
]);

const ASSISTANCE_MODEL_TASKS = Object.freeze([
	...ASSISTANCE_OPERATIONS,
	'speaker-segmentation',
	'speaker-embedding',
	'face-detection',
	'object-detection',
]);

export const ASSISTANCE_INPUT_ROLES = Object.freeze([
	'audio',
	'voice-activity',
	'video',
	'frame-pack',
	'transcript',
	'text',
	'editorial-context',
	'highlight-video-signals',
	'highlight-audio-signals',
	'highlight-transcript-signals',
]);

const ASSISTANCE_OUTPUT_ROLES = Object.freeze([
	'voice-activity',
	'transcript',
	'word-alignment',
	'speaker-turns',
	'enhanced-audio',
	'separated-audio',
	'audio-tags',
	'beat-grid',
	'midi-notes',
	'embeddings',
	'recognized-text',
	'shot-boundaries',
	'subject-tracks',
	'saliency-map',
	'editorial-proposal',
	'synthesized-audio',
	'keyed-frames',
	'keyed-video',
]);

export const ASSISTANCE_WORKFLOW_CUSTODY_ROLES = Object.freeze([
	...ASSISTANCE_INPUT_ROLES,
	...ASSISTANCE_OUTPUT_ROLES,
	'video-authority',
	'reaction-ranges',
	'captions',
	'cleanup-proposals',
	'attributed-transcript',
	'text-chunks',
	'transcript-index',
	'beat-labels',
	'tempo-map-diff',
	'cut-proposals',
	'video-index',
	'tracked-subjects',
	'reframe-path',
	'highlight-signals',
	'highlight-candidates',
	'highlight-proposals',
]);

export const ASSISTANCE_PROGRESS_PHASES = Object.freeze([
	'queued',
	'staging-input',
	'loading-model',
	'running',
	'staging-output',
	'finalizing',
]);

export function assistanceOperationId(value) {
	return opaqueId(value, 40);
}

export function assistanceOperationName(value) {
	if (!ASSISTANCE_OPERATIONS.includes(value)) throw new TypeError('Unsupported assistance operation');
	return value;
}

function assistanceModelTask(value) {
	if (!ASSISTANCE_MODEL_TASKS.includes(value)) throw new TypeError('Unsupported assistance model task');
	return value;
}

export function assistanceDigest(value) {
	if (typeof value !== 'string' || !SHA256.test(value)) throw new TypeError('Invalid assistance SHA-256 digest');
	return value;
}

export function assistancePositiveBytes(value) {
	const bytes = safeInteger(value);
	if (bytes < 1 || bytes > 16 * 1024 ** 4) throw new RangeError('Invalid assistance byte length');
	return bytes;
}

export function assistanceOperationModels(value) {
	if (!Array.isArray(value) || value.length > 256) throw new TypeError('Malformed authenticated assistance models');
	return Object.freeze(
		value.map((model) => {
			if (
				!Array.isArray(model?.artifactSha256s) ||
				model.artifactSha256s.length < 1 ||
				model.artifactSha256s.length > 64
			)
				throw new TypeError('Malformed assistance model binding');
			const digests = Object.freeze(model.artifactSha256s.map(assistanceDigest));
			if (digests.some((digest, index) => index > 0 && digest <= digests[index - 1]))
				throw new TypeError('Assistance artifact digests must be sorted and unique');
			return Object.freeze({
				modelId: assistanceModelId(model.modelId),
				version: nativeBoundedText(model.version, 64, 'assistance model version'),
				task: assistanceModelTask(model.task),
				artifactSha256s: digests,
			});
		}),
	);
}

export function assistanceOperationJob(value) {
	if (value?.contractVersion !== 1) throw new TypeError('Malformed assistance operation job');
	return Object.freeze({ contractVersion: 1, jobId: assistanceOperationId(value.jobId) });
}

export function assistanceOperationCancellation(value) {
	if (value?.contractVersion !== 1 || !['cancelled', 'not-active'].includes(value.outcome))
		throw new TypeError('Malformed assistance operation cancellation');
	return Object.freeze({ contractVersion: 1, jobId: assistanceOperationId(value.jobId), outcome: value.outcome });
}

export function assistanceInputClaim(value) {
	nativeRecord(
		value,
		['claimVersion', 'claimId', 'jobId', 'role', 'mediaType', 'byteLength', 'sha256'],
		'assistance input claim',
	);
	if (value.claimVersion !== 1 || !ASSISTANCE_INPUT_ROLES.includes(value.role))
		throw new TypeError('Malformed assistance input claim');
	return Object.freeze({
		claimVersion: 1,
		claimId: assistanceOperationId(value.claimId),
		jobId: assistanceOperationId(value.jobId),
		role: value.role,
		mediaType: assistanceMediaType(value.mediaType),
		byteLength: assistancePositiveBytes(value.byteLength),
		sha256: assistanceDigest(value.sha256),
	});
}

export function assistanceOutputReservation(value) {
	nativeRecord(
		value,
		['claimVersion', 'claimId', 'jobId', 'role', 'mediaType', 'maximumByteLength'],
		'assistance output reservation',
	);
	if (value.claimVersion !== 1 || !ASSISTANCE_OUTPUT_ROLES.includes(value.role))
		throw new TypeError('Malformed assistance output reservation');
	return Object.freeze({
		claimVersion: 1,
		claimId: assistanceOperationId(value.claimId),
		jobId: assistanceOperationId(value.jobId),
		role: value.role,
		mediaType: assistanceMediaType(value.mediaType),
		maximumByteLength: assistancePositiveBytes(value.maximumByteLength),
	});
}

export function assistanceOutputClaim(value) {
	nativeRecord(
		value,
		['claimVersion', 'claimId', 'jobId', 'role', 'mediaType', 'byteLength', 'sha256'],
		'assistance output claim',
	);
	if (value.claimVersion !== 1 || !ASSISTANCE_OUTPUT_ROLES.includes(value.role))
		throw new TypeError('Malformed assistance output claim');
	return Object.freeze({
		claimVersion: 1,
		claimId: assistanceOperationId(value.claimId),
		jobId: assistanceOperationId(value.jobId),
		role: value.role,
		mediaType: assistanceMediaType(value.mediaType),
		byteLength: assistancePositiveBytes(value.byteLength),
		sha256: assistanceDigest(value.sha256),
	});
}

export function assistanceMediaType(value) {
	if (
		typeof value !== 'string' ||
		value.length > 255 ||
		!/^[a-z\d][a-z\d!#$&^_.+-]*\/[a-z\d][a-z\d!#$&^_.+-]*$/u.test(value)
	)
		throw new TypeError('Malformed assistance media type');
	return value;
}

export function assistanceOutputReservationRequest(value) {
	nativeRecord(value, ['jobId', 'role', 'mediaType', 'maximumByteLength'], 'assistance output reservation request');
	if (!ASSISTANCE_OUTPUT_ROLES.includes(value.role)) throw new TypeError('Unsupported assistance output role');
	return Object.freeze({
		jobId: assistanceOperationId(value.jobId),
		role: value.role,
		mediaType: assistanceMediaType(value.mediaType),
		maximumByteLength: assistancePositiveBytes(value.maximumByteLength),
	});
}

function assistanceSelectionFence(value) {
	const fields = [
		'projectId',
		'schemaFamily',
		'schemaVersion',
		'revision',
		'sequenceId',
		'occurrenceIds',
		'sourceId',
		'sourceSha256',
		'sourceStartFrame',
		'sourceEndFrame',
		'linkMembershipSha256',
		'timingAuthoritySha256',
	];
	const identity = nativeProjectIdentity(value, 'assistance selection');
	nativeRecord(value, fields, 'assistance selection fence');
	if (
		identity.schemaVersion !== 1 ||
		!Array.isArray(value.occurrenceIds) ||
		value.occurrenceIds.length < 1 ||
		value.occurrenceIds.length > 256 ||
		value.sourceEndFrame <= value.sourceStartFrame
	)
		throw new TypeError('Malformed assistance selection fence');
	return nativeDeepFreeze({
		projectId: nativeBoundedText(value.projectId, 256, 'assistance project id'),
		...identity,
		revision: safeInteger(value.revision),
		sequenceId: nativeBoundedText(value.sequenceId, 256, 'assistance sequence id'),
		occurrenceIds: value.occurrenceIds.map((id) => nativeBoundedText(id, 256, 'assistance occurrence id')),
		sourceId: nativeBoundedText(value.sourceId, 256, 'assistance source id'),
		sourceSha256: assistanceDigest(value.sourceSha256),
		sourceStartFrame: safeInteger(value.sourceStartFrame),
		sourceEndFrame: safeInteger(value.sourceEndFrame),
		linkMembershipSha256: assistanceDigest(value.linkMembershipSha256),
		timingAuthoritySha256: assistanceDigest(value.timingAuthoritySha256),
	});
}

function assistanceModelBinding(value) {
	nativeRecord(value, ['modelId', 'version', 'artifactSha256s'], 'assistance model binding');
	const models = assistanceOperationModels([{ ...value, task: 'speech-recognition' }]);
	return Object.freeze({
		modelId: models[0].modelId,
		version: models[0].version,
		artifactSha256s: models[0].artifactSha256s,
	});
}

export function assistanceOperationRequest(value) {
	const speech = value?.operation === 'text-to-speech',
		keying = value?.operation === 'video-keying' && Object.hasOwn(value, 'settings');
	nativeRecord(
		value,
		speech || keying
			? ['contractVersion', 'jobId', 'operation', 'selectionFence', 'models', 'inputs', 'outputs', 'settings']
			: ['contractVersion', 'jobId', 'operation', 'selectionFence', 'models', 'inputs', 'outputs'],
		'assistance operation request',
	);
	if (
		value.contractVersion !== 1 ||
		!Array.isArray(value.models) ||
		!Array.isArray(value.inputs) ||
		!Array.isArray(value.outputs) ||
		value.models.length > 8 ||
		value.inputs.length < 1 ||
		value.inputs.length > 64 ||
		value.outputs.length < 1 ||
		value.outputs.length > 64
	)
		throw new TypeError('Malformed assistance operation request');
	const jobId = assistanceOperationId(value.jobId),
		operation = assistanceOperationName(value.operation),
		inputs = Object.freeze(value.inputs.map(assistanceInputClaim)),
		outputs = Object.freeze(value.outputs.map(assistanceOutputReservation));
	if ([...inputs, ...outputs].some((claim) => claim.jobId !== jobId))
		throw new TypeError('Assistance claims must correlate with their job');
	let settings;
	if (speech) {
		nativeRecord(value.settings, ['settingsVersion', 'language', 'voice', 'speed'], 'text-to-speech settings');
		if (
			value.selectionFence !== null ||
			value.settings.settingsVersion !== 1 ||
			typeof value.settings.language !== 'string' ||
			!'abefhijpz'.includes(value.settings.language) ||
			value.settings.language.length !== 1 ||
			typeof value.settings.voice !== 'string' ||
			!/^[abefhijpz][fm]_[a-z\d_]{1,40}$/u.test(value.settings.voice) ||
			value.settings.voice[0] !== value.settings.language ||
			typeof value.settings.speed !== 'number' ||
			!Number.isFinite(value.settings.speed) ||
			value.settings.speed < 0.5 ||
			value.settings.speed > 2
		)
			throw new TypeError('Malformed text-to-speech settings or source-free fence');
		settings = Object.freeze({
			settingsVersion: 1,
			language: value.settings.language,
			voice: value.settings.voice,
			speed: value.settings.speed,
		});
	}
	if (keying) {
		const hint = value.settings;
		nativeRecord(
			hint,
			hint?.hintMode === 'none'
				? ['settingsVersion', 'hintMode']
				: ['settingsVersion', 'hintMode', 'keyColor', 'similarity', 'softness', 'hintQuality'],
			'CorridorKey hint settings',
		);
		if (hint.settingsVersion !== 1 || !['none', 'chroma-key'].includes(hint.hintMode))
			throw new TypeError('Invalid CorridorKey hint settings');
		if (hint.hintMode === 'chroma-key') {
			if (
				!Number.isSafeInteger(hint.keyColor) ||
				hint.keyColor < 0 ||
				hint.keyColor > 0xffffff ||
				['similarity', 'softness', 'hintQuality'].some(
					(field) =>
						typeof hint[field] !== 'number' ||
						!Number.isFinite(hint[field]) ||
						hint[field] < (field === 'similarity' ? 0.01 : 0) ||
						hint[field] > 1,
				)
			)
				throw new TypeError('Invalid CorridorKey Chroma Key hint settings');
			settings = Object.freeze({
				settingsVersion: 1,
				hintMode: 'chroma-key',
				keyColor: hint.keyColor,
				similarity: hint.similarity,
				softness: hint.softness,
				hintQuality: hint.hintQuality,
			});
		} else settings = Object.freeze({ settingsVersion: 1, hintMode: 'none' });
	}
	return Object.freeze({
		contractVersion: 1,
		jobId,
		operation,
		selectionFence: speech ? null : assistanceSelectionFence(value.selectionFence),
		...(settings ? { settings } : {}),
		models: Object.freeze(value.models.map(assistanceModelBinding)),
		inputs,
		outputs,
	});
}

function assistanceOperationResult(value, request) {
	if (
		value?.contractVersion !== 1 ||
		value?.jobId !== request.jobId ||
		value?.operation !== request.operation ||
		!Array.isArray(value.outputs) ||
		value.outputs.length !== request.outputs.length
	)
		throw new TypeError('Malformed assistance operation result');
	const outputs = Object.freeze(value.outputs.map(assistanceOutputClaim));
	for (const output of outputs) {
		const reservation = request.outputs.find(({ claimId }) => claimId === output.claimId);
		if (
			!reservation ||
			output.jobId !== request.jobId ||
			output.role !== reservation.role ||
			output.mediaType !== reservation.mediaType ||
			output.byteLength > reservation.maximumByteLength
		)
			throw new TypeError('Assistance result disagrees with its reservation');
	}
	return Object.freeze({ contractVersion: 1, jobId: request.jobId, operation: request.operation, outputs });
}

export function assistanceOperationOutcome(value, request) {
	if (value?.contractVersion !== 1 || value?.jobId !== request.jobId || value?.operation !== request.operation)
		throw new TypeError('Malformed assistance operation outcome');
	if (value.outcome === 'completed')
		return Object.freeze({
			contractVersion: 1,
			jobId: request.jobId,
			operation: request.operation,
			outcome: 'completed',
			result: assistanceOperationResult(value.result, request),
		});
	if (value.outcome === 'consent-declined' && Object.keys(value).length === 4)
		return Object.freeze({
			contractVersion: 1,
			jobId: request.jobId,
			operation: request.operation,
			outcome: 'consent-declined',
		});
	if (
		value.outcome !== 'unavailable' ||
		!['adapter-unavailable', 'runtime-unavailable', 'model-unavailable'].includes(value.reason)
	)
		throw new TypeError('Malformed unavailable assistance operation');
	return Object.freeze({
		contractVersion: 1,
		jobId: request.jobId,
		operation: request.operation,
		outcome: 'unavailable',
		reason: value.reason,
	});
}

export function assistanceOperationProgress(value) {
	if (
		value?.contractVersion !== 1 ||
		!ASSISTANCE_PROGRESS_PHASES.includes(value.phase) ||
		!Number.isSafeInteger(value.sequence) ||
		value.sequence < 0 ||
		!(
			(value.completed === null && value.total === null) ||
			(Number.isSafeInteger(value.completed) &&
				Number.isSafeInteger(value.total) &&
				value.completed >= 0 &&
				value.total > 0 &&
				value.completed <= value.total)
		)
	)
		throw new TypeError('Malformed assistance operation progress');
	return Object.freeze({
		contractVersion: 1,
		jobId: assistanceOperationId(value.jobId),
		operation: assistanceOperationName(value.operation),
		sequence: value.sequence,
		phase: value.phase,
		completed: value.completed,
		total: value.total,
	});
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { assistanceWorkflowSlot, assistanceWorkflowSpec } from './assistance-preload-workflow-validation.mjs';
import {
	ASSISTANCE_INPUT_ROLES,
	ASSISTANCE_WORKFLOW_CUSTODY_ROLES,
	assistanceDigest,
	assistanceMediaType,
	assistanceOperationId,
	assistanceOutputClaim,
	assistancePositiveBytes,
} from './assistance-preload-operation-validation.mjs';
import { nativeRecord } from './preload-wire-validations.mjs';

function assistanceWorkflowSlotBinding(workflowIdValue, stageIdValue, direction, slotIdValue) {
	if (typeof workflowIdValue !== 'string') throw new TypeError('Malformed assistance workflow custody recipe');
	const graph = assistanceWorkflowSpec(workflowIdValue),
		stageId = assistanceWorkflowSlot(stageIdValue),
		slotId = assistanceWorkflowSlot(slotIdValue),
		stageIndex = graph.findIndex(([id]) => id === stageId),
		slots = stageIndex < 0 ? [] : graph[stageIndex][direction === 'input' ? 2 : 3];
	if (!['input', 'output'].includes(direction) || !slots.some((slot) => slot.replace(/^\?/u, '') === slotId))
		throw new TypeError(`Malformed assistance workflow custody ${direction} slot`);
	return Object.freeze({ workflowId: workflowIdValue, stageId, slotId, stageIndex, graph });
}

function assistanceWorkflowExternalCustodySpec(workflowId, stageId, slotId) {
	const highlightRole =
		workflowId === 'make-highlights' &&
		stageId === 'gather-signals' &&
		['video', 'audio', 'transcript'].includes(slotId)
			? `highlight-${slotId}-signals`
			: null;
	if (highlightRole !== null)
		return Object.freeze({
			role: highlightRole,
			mediaTypes: Object.freeze([`application/vnd.soundscaper.${highlightRole}+json`]),
		});
	const admitted = [
		'audio',
		'voice-activity',
		'video',
		'video-authority',
		'frame-pack',
		'transcript',
		'text',
		'editorial-context',
		'shot-boundaries',
		'reaction-ranges',
		'embeddings',
	];
	if (!admitted.includes(slotId)) throw new TypeError('The workflow slot has no direct external custody format');
	const mediaTypes =
		slotId === 'audio'
			? ['audio/wav', 'audio/x-wav', 'audio/flac']
			: slotId === 'video'
				? ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska']
				: slotId === 'frame-pack'
					? ['application/vnd.soundscaper.frame-pack']
					: slotId === 'text'
						? ['text/plain']
						: slotId === 'embeddings'
							? ['application/vnd.soundscaper.embedding-matrix-v1']
							: ['application/json', `application/vnd.soundscaper.${slotId}+json`];
	return Object.freeze({ role: slotId, mediaTypes: Object.freeze(mediaTypes) });
}

function assistanceWorkflowOutputCustodySpec(slotId) {
	const role = ['dialogue', 'music', 'effects'].includes(slotId)
		? 'separated-audio'
		: slotId === 'dereverberated-audio'
			? 'enhanced-audio'
			: slotId === 'visual-embeddings'
				? 'embeddings'
				: slotId;
	if (!ASSISTANCE_WORKFLOW_CUSTODY_ROLES.includes(role))
		throw new TypeError('The workflow output slot has no custody format');
	const mediaTypes = ['enhanced-audio', 'dereverberated-audio', 'dialogue', 'music', 'effects'].includes(slotId)
		? ['audio/wav', 'audio/flac']
		: ['embeddings', 'visual-embeddings'].includes(slotId)
			? ['application/vnd.soundscaper.embedding-matrix-v1']
			: slotId === 'frame-pack'
				? ['application/vnd.soundscaper.frame-pack']
				: ['application/json', `application/vnd.soundscaper.${slotId}+json`];
	return Object.freeze({ role, mediaTypes: Object.freeze(mediaTypes) });
}

function assistanceWorkflowCustodyProducer(value) {
	nativeRecord(value, ['stageId', 'slotId', 'claimId'], 'assistance workflow custody producer');
	return Object.freeze({
		stageId: assistanceWorkflowSlot(value.stageId),
		slotId: assistanceWorkflowSlot(value.slotId),
		claimId: assistanceOperationId(value.claimId),
	});
}

function assistanceWorkflowCustody(value) {
	nativeRecord(
		value,
		[
			'custodyVersion',
			'workflowId',
			'direction',
			'jobId',
			'stageId',
			'slotId',
			'claimId',
			'role',
			'mediaType',
			'byteLength',
			'sha256',
			'maximumByteLength',
			'producer',
		],
		'assistance workflow custody claim',
	);
	if (value.custodyVersion !== 1 || !['input', 'output'].includes(value.direction))
		throw new TypeError('Malformed assistance workflow custody claim');
	const jobId = assistanceOperationId(value.jobId),
		claimId = assistanceOperationId(value.claimId),
		producer = value.producer === null ? null : assistanceWorkflowCustodyProducer(value.producer);
	let binding, expected;
	if (value.direction === 'output') {
		binding = assistanceWorkflowSlotBinding(value.workflowId, value.stageId, 'output', value.slotId);
		expected = assistanceWorkflowOutputCustodySpec(binding.slotId);
		if (producer !== null || value.byteLength !== null || value.sha256 !== null || value.maximumByteLength === null)
			throw new TypeError('Malformed workflow output custody reservation');
	} else if (producer === null) {
		binding = assistanceWorkflowSlotBinding(value.workflowId, value.stageId, 'input', value.slotId);
		expected = assistanceWorkflowExternalCustodySpec(binding.workflowId, binding.stageId, binding.slotId);
		if (value.byteLength === null || value.sha256 === null || value.maximumByteLength !== null)
			throw new TypeError('Malformed external workflow input custody');
	} else {
		binding = assistanceWorkflowSlotBinding(value.workflowId, value.stageId, 'input', value.slotId);
		const produced = assistanceWorkflowSlotBinding(value.workflowId, producer.stageId, 'output', producer.slotId);
		expected = assistanceWorkflowOutputCustodySpec(produced.slotId);
		if (
			produced.stageIndex >= binding.stageIndex ||
			producer.slotId !== binding.slotId ||
			producer.claimId !== claimId ||
			value.byteLength !== null ||
			value.sha256 !== null ||
			value.maximumByteLength === null
		)
			throw new TypeError('Malformed intermediate workflow custody');
	}
	const mediaType = assistanceMediaType(value.mediaType);
	if (value.role !== expected.role || !expected.mediaTypes.includes(mediaType))
		throw new TypeError('Workflow custody format disagrees with its slot');
	const byteLength = value.byteLength === null ? null : assistancePositiveBytes(value.byteLength),
		sha256 = value.sha256 === null ? null : assistanceDigest(value.sha256),
		maximumByteLength = value.maximumByteLength === null ? null : assistancePositiveBytes(value.maximumByteLength);
	return Object.freeze({
		custodyVersion: 1,
		workflowId: binding.workflowId,
		direction: value.direction,
		jobId,
		stageId: binding.stageId,
		slotId: binding.slotId,
		claimId,
		role: expected.role,
		mediaType,
		byteLength,
		sha256,
		maximumByteLength,
		producer,
	});
}

export function assistanceWorkflowCustodyHandle(value, expected, direction) {
	nativeRecord(value, ['custody', 'workflowClaim'], 'assistance workflow custody handle');
	const custody = assistanceWorkflowCustody(value.custody),
		workflowClaim = value.workflowClaim;
	nativeRecord(
		workflowClaim,
		['claimVersion', 'direction', 'claimId', 'jobId', 'stageId', 'slotId'],
		'assistance workflow custody claim identity',
	);
	if (
		custody.direction !== direction ||
		custody.jobId !== expected.jobId ||
		custody.workflowId !== expected.workflowId ||
		custody.stageId !== expected.stageId ||
		custody.slotId !== expected.slotId ||
		workflowClaim.claimVersion !== 1 ||
		workflowClaim.direction !== custody.direction ||
		workflowClaim.claimId !== custody.claimId ||
		workflowClaim.jobId !== custody.jobId ||
		workflowClaim.stageId !== custody.stageId ||
		workflowClaim.slotId !== custody.slotId
	)
		throw new TypeError('Assistance workflow custody handle is not correlated');
	if (
		Object.hasOwn(expected, 'mediaType') &&
		(custody.mediaType !== expected.mediaType ||
			custody.byteLength !== expected.byteLength ||
			custody.sha256 !== expected.sha256)
	)
		throw new TypeError('Staged workflow custody disagrees with its Blob');
	if (Object.hasOwn(expected, 'maximumByteLength') && custody.maximumByteLength !== expected.maximumByteLength)
		throw new TypeError('Workflow custody reservation size disagrees');
	if (
		Object.hasOwn(expected, 'producer') &&
		(!custody.producer ||
			custody.producer.stageId !== expected.producer.stageId ||
			custody.producer.slotId !== expected.producer.slotId ||
			custody.producer.claimId !== expected.producer.claimId ||
			custody.claimId !== expected.producer.claimId ||
			custody.maximumByteLength !== expected.producer.maximumByteLength)
	)
		throw new TypeError('Workflow custody producer is not correlated');
	return Object.freeze({
		custody,
		workflowClaim: Object.freeze({
			claimVersion: 1,
			direction: custody.direction,
			claimId: custody.claimId,
			jobId: custody.jobId,
			stageId: custody.stageId,
			slotId: custody.slotId,
		}),
	});
}

export function assistanceWorkflowStageInputRequest(value) {
	nativeRecord(
		value,
		['jobId', 'workflowId', 'stageId', 'slotId', 'mediaType', 'byteLength', 'sha256', 'bytes'],
		'assistance workflow staged input',
	);
	const binding = assistanceWorkflowSlotBinding(value.workflowId, value.stageId, 'input', value.slotId),
		expected = assistanceWorkflowExternalCustodySpec(binding.workflowId, binding.stageId, binding.slotId);
	if (typeof Blob !== 'function' || !(value.bytes instanceof Blob))
		throw new TypeError('Malformed assistance workflow staged Blob');
	const actualBytes = Reflect.apply(Object.getOwnPropertyDescriptor(Blob.prototype, 'size').get, value.bytes, []),
		byteLength = assistancePositiveBytes(value.byteLength),
		mediaType = assistanceMediaType(value.mediaType);
	if (actualBytes !== byteLength || !expected.mediaTypes.includes(mediaType))
		throw new TypeError('Assistance workflow staged Blob disagrees with its slot');
	return Object.freeze({
		jobId: assistanceOperationId(value.jobId),
		workflowId: binding.workflowId,
		stageId: binding.stageId,
		slotId: binding.slotId,
		mediaType,
		byteLength,
		sha256: assistanceDigest(value.sha256),
		bytes: Blob.prototype.slice.call(value.bytes, 0, byteLength, mediaType),
	});
}

export function assistanceWorkflowReservationRequest(value) {
	nativeRecord(
		value,
		['jobId', 'workflowId', 'stageId', 'slotId', 'maximumByteLength'],
		'assistance workflow output reservation',
	);
	const binding = assistanceWorkflowSlotBinding(value.workflowId, value.stageId, 'output', value.slotId);
	assistanceWorkflowOutputCustodySpec(binding.slotId);
	return Object.freeze({
		jobId: assistanceOperationId(value.jobId),
		workflowId: binding.workflowId,
		stageId: binding.stageId,
		slotId: binding.slotId,
		maximumByteLength: assistancePositiveBytes(value.maximumByteLength),
	});
}

export function assistanceWorkflowProducerRequest(value) {
	nativeRecord(
		value,
		['jobId', 'workflowId', 'stageId', 'slotId', 'producer'],
		'assistance workflow producer binding',
	);
	const binding = assistanceWorkflowSlotBinding(value.workflowId, value.stageId, 'input', value.slotId),
		jobId = assistanceOperationId(value.jobId),
		producer = assistanceWorkflowCustody(value.producer),
		produced = assistanceWorkflowSlotBinding(binding.workflowId, producer.stageId, 'output', producer.slotId);
	if (
		producer.direction !== 'output' ||
		producer.jobId !== jobId ||
		producer.workflowId !== binding.workflowId ||
		produced.stageIndex >= binding.stageIndex ||
		producer.slotId !== binding.slotId
	)
		throw new TypeError('Assistance workflow producer is not one exact earlier output');
	return Object.freeze({
		jobId,
		workflowId: binding.workflowId,
		stageId: binding.stageId,
		slotId: binding.slotId,
		producer,
	});
}

export function assistanceWorkflowProducerIpcRequest(value) {
	return Object.freeze({
		jobId: value.jobId,
		workflowId: value.workflowId,
		stageId: value.stageId,
		slotId: value.slotId,
		producerStageId: value.producer.stageId,
		producerSlotId: value.producer.slotId,
		producerClaimId: value.producer.claimId,
	});
}

export function assistanceWorkflowOutputReadRequest(value) {
	nativeRecord(value, ['jobId', 'workflowId', 'claim'], 'assistance workflow output read request');
	const jobId = assistanceOperationId(value.jobId),
		binding = assistanceWorkflowSlotBinding(value.workflowId, value.claim?.stageId, 'output', value.claim?.slotId),
		claim = value.claim;
	nativeRecord(
		claim,
		['claimVersion', 'direction', 'claimId', 'jobId', 'stageId', 'slotId'],
		'assistance workflow output claim',
	);
	if (
		claim.claimVersion !== 1 ||
		claim.direction !== 'output' ||
		assistanceOperationId(claim.jobId) !== jobId ||
		claim.stageId !== binding.stageId ||
		claim.slotId !== binding.slotId
	)
		throw new TypeError('Malformed assistance workflow output claim');
	return Object.freeze({
		jobId,
		workflowId: binding.workflowId,
		claim: Object.freeze({
			claimVersion: 1,
			direction: 'output',
			claimId: assistanceOperationId(claim.claimId),
			jobId,
			stageId: binding.stageId,
			slotId: binding.slotId,
		}),
	});
}

export function assistanceWorkflowOutputOffer(value, request) {
	nativeRecord(
		value,
		['contractVersion', 'jobId', 'workflowId', 'workflowClaim', 'mediaType', 'binding'],
		'assistance workflow output offer',
	);
	if (
		value.contractVersion !== 1 ||
		value.jobId !== request.jobId ||
		value.workflowId !== request.workflowId ||
		JSON.stringify(value.workflowClaim) !== JSON.stringify(request.claim)
	)
		throw new TypeError('Malformed assistance workflow output offer');
	const expected = assistanceWorkflowOutputCustodySpec(request.claim.slotId),
		mediaType = assistanceMediaType(value.mediaType),
		binding = assistanceOutputBinding(value.binding, value.binding);
	assistancePositiveBytes(binding.byteLength);
	if (!expected.mediaTypes.includes(mediaType))
		throw new TypeError('Assistance workflow output media type disagrees with its slot');
	return Object.freeze({
		contractVersion: 1,
		jobId: request.jobId,
		workflowId: request.workflowId,
		workflowClaim: request.claim,
		mediaType,
		binding,
	});
}

function assistanceInputReservation(value, request) {
	nativeRecord(
		value,
		[
			'dataPlaneVersion',
			'transport',
			'streamId',
			'direction',
			'authentication',
			'byteLength',
			'maximumChunkBytes',
			'maximumInFlightChunks',
		],
		'assistance input reservation',
	);
	if (
		value.dataPlaneVersion !== 1 ||
		value.transport !== 'message-port' ||
		value.direction !== 'host-to-helper' ||
		value.authentication !== 'trailer-sha256-v1' ||
		value.byteLength !== request.byteLength ||
		!Number.isSafeInteger(value.maximumChunkBytes) ||
		value.maximumChunkBytes < 1 ||
		value.maximumChunkBytes > 16 * 1024 * 1024 ||
		value.maximumInFlightChunks !== 1
	)
		throw new TypeError('Malformed assistance input reservation');
	return Object.freeze({ ...value, streamId: assistanceOperationId(value.streamId) });
}

export function assistanceInputOffer(value, request) {
	if (value?.contractVersion !== 1 || value?.jobId !== request.jobId)
		throw new TypeError('Malformed assistance input offer');
	const reservation = assistanceInputReservation(value.reservation, request);
	if (value.streamId !== reservation.streamId) throw new TypeError('Assistance input offer stream mismatch');
	return Object.freeze({ contractVersion: 1, jobId: request.jobId, streamId: reservation.streamId, reservation });
}

function assistanceOutputBinding(value, claim) {
	nativeRecord(
		value,
		[
			'dataPlaneVersion',
			'transport',
			'streamId',
			'direction',
			'byteLength',
			'sha256',
			'maximumChunkBytes',
			'maximumInFlightChunks',
		],
		'assistance output binding',
	);
	if (
		value.dataPlaneVersion !== 1 ||
		value.transport !== 'message-port' ||
		value.direction !== 'helper-to-host' ||
		value.byteLength !== claim.byteLength ||
		value.sha256 !== claim.sha256 ||
		!Number.isSafeInteger(value.maximumChunkBytes) ||
		value.maximumChunkBytes < 1 ||
		value.maximumChunkBytes > 16 * 1024 * 1024 ||
		value.maximumInFlightChunks !== 1
	)
		throw new TypeError('Malformed assistance output binding');
	return Object.freeze({
		...value,
		streamId: assistanceOperationId(value.streamId),
		sha256: assistanceDigest(value.sha256),
	});
}

export function assistanceStageInputRequest(value) {
	nativeRecord(value, ['jobId', 'role', 'mediaType', 'sha256', 'bytes'], 'assistance staged input');
	if (!ASSISTANCE_INPUT_ROLES.includes(value.role) || typeof Blob !== 'function' || !(value.bytes instanceof Blob))
		throw new TypeError('Malformed assistance staged input');
	const byteLength = Reflect.apply(Object.getOwnPropertyDescriptor(Blob.prototype, 'size').get, value.bytes, []);
	return Object.freeze({
		jobId: assistanceOperationId(value.jobId),
		role: value.role,
		mediaType: assistanceMediaType(value.mediaType),
		byteLength: assistancePositiveBytes(byteLength),
		sha256: assistanceDigest(value.sha256),
		bytes: Blob.prototype.slice.call(value.bytes, 0, byteLength),
	});
}

export function assistanceOutputReadRequest(value) {
	nativeRecord(value, ['jobId', 'claim'], 'assistance output read request');
	const jobId = assistanceOperationId(value.jobId),
		claim = assistanceOutputClaim(value.claim);
	if (claim.jobId !== jobId) throw new TypeError('Assistance output read job mismatch');
	return Object.freeze({ jobId, claim });
}

export function assistanceOutputOffer(value, request) {
	if (value?.contractVersion !== 1 || value?.jobId !== request.jobId)
		throw new TypeError('Malformed assistance output offer');
	return Object.freeze({
		contractVersion: 1,
		jobId: request.jobId,
		binding: assistanceOutputBinding(value.binding, request.claim),
	});
}

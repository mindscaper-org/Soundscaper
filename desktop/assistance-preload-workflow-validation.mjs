/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	ASSISTANCE_ADVANCED_WORKFLOW_SPECS,
	ASSISTANCE_WORKFLOW_SPECS,
} from './assistance-preload-workflow-specs.mjs';
import {
	ASSISTANCE_PROGRESS_PHASES,
	assistanceDigest,
	assistanceOperationId,
	assistanceOperationName,
} from './assistance-preload-operation-validation.mjs';
import { nativeBoundedText, nativeProjectIdentity, nativeRecord, safeInteger } from './preload-wire-validations.mjs';
import { assistanceModelId } from './assistance-preload-model-validation.mjs';

export function assistanceWorkflowSpec(value) {
	if (typeof value !== 'string') throw new TypeError('Unsupported assistance workflow');
	if (Object.hasOwn(ASSISTANCE_WORKFLOW_SPECS, value)) {
		const spec = ASSISTANCE_WORKFLOW_SPECS[value];
		return ['mark-cuts', 'index-video'].includes(value)
			? [[spec[0][0], spec[0][1], ['?video', '?frame-pack'], spec[0][3], spec[0][4]], ...spec.slice(1)]
			: spec;
	}
	if (!value.startsWith('advanced:')) throw new TypeError('Unsupported assistance workflow');
	const operation = assistanceOperationName(value.slice(9)),
		[inputs, outputs, models] = ASSISTANCE_ADVANCED_WORKFLOW_SPECS[operation];
	return [[`run-${operation}`, true, inputs, outputs, models]];
}

function assistanceWorkflowArray(value, minimum, maximum, label) {
	if (
		!Array.isArray(value) ||
		value.length < minimum ||
		value.length > maximum ||
		Reflect.ownKeys(value).length !== value.length + 1
	)
		throw new TypeError(`Malformed assistance workflow ${label}`);
	return value;
}

export function assistanceWorkflowSlot(value) {
	if (typeof value !== 'string' || !/^[a-z\d](?:[a-z\d.-]{0,62}[a-z\d])?$/u.test(value))
		throw new TypeError('Malformed assistance workflow slot');
	return value;
}

function assistanceWorkflowDomainId(value) {
	if (typeof value !== 'string' || !/^[A-Za-z\d][A-Za-z\d._:-]{0,255}$/u.test(value))
		throw new TypeError('Malformed assistance workflow identity');
	return value;
}

function assistanceWorkflowStages(value, spec) {
	const stages = assistanceWorkflowArray(value, 1, spec.length, 'stages').map(assistanceWorkflowSlot);
	if (new Set(stages).size !== stages.length || stages.some((stage) => !spec.some(([id]) => id === stage)))
		throw new TypeError('Malformed assistance workflow stages');
	const selected = new Set(stages),
		canonical = spec.filter(([id, required]) => required || selected.has(id)).map(([id]) => id);
	if (canonical.length !== stages.length || canonical.some((id, index) => id !== stages[index]))
		throw new TypeError('Malformed assistance workflow required stages');
	return Object.freeze(stages);
}

function assistanceWorkflowSourceRange(value, occurrences) {
	nativeRecord(
		value,
		[
			'slotId',
			'mediaKind',
			'sourceId',
			'sourceSha256',
			'sourceSampleRate',
			'occurrenceIds',
			'sourceStartFrame',
			'sourceEndFrame',
			'linkMembershipSha256',
			'timingAuthoritySha256',
			'retimeKind',
			...(Object.hasOwn(value ?? {}, 'timelinePlacementOffsetFrames') ? ['timelinePlacementOffsetFrames'] : []),
		],
		'assistance workflow source range',
	);
	if (
		Object.hasOwn(value, 'timelinePlacementOffsetFrames') &&
		!Number.isSafeInteger(value.timelinePlacementOffsetFrames)
	)
		throw new TypeError('Invalid assistance workflow timeline placement');
	const start = safeInteger(value.sourceStartFrame),
		end = safeInteger(value.sourceEndFrame),
		sourceSampleRate = value.sourceSampleRate === null ? null : safeInteger(value.sourceSampleRate);
	if (
		start < 0 ||
		end <= start ||
		!['audio', 'video'].includes(value.mediaKind) ||
		!['identity', 'monotonic-forward'].includes(value.retimeKind) ||
		(value.mediaKind === 'audio' &&
			(sourceSampleRate === null || sourceSampleRate < 8000 || sourceSampleRate > 768000)) ||
		(value.mediaKind === 'video' && sourceSampleRate !== null)
	)
		throw new TypeError('Malformed assistance workflow source range');
	const occurrenceIds = assistanceWorkflowArray(value.occurrenceIds, 1, 256, 'occurrences').map(
		assistanceWorkflowDomainId,
	);
	for (const id of occurrenceIds) {
		if (occurrences.has(id)) throw new TypeError('Repeated assistance workflow occurrence');
		occurrences.add(id);
	}
	return Object.freeze({
		slotId: assistanceWorkflowSlot(value.slotId),
		mediaKind: value.mediaKind,
		sourceId: assistanceWorkflowDomainId(value.sourceId),
		sourceSha256: assistanceDigest(value.sourceSha256),
		sourceSampleRate,
		occurrenceIds: Object.freeze(occurrenceIds),
		sourceStartFrame: start,
		sourceEndFrame: end,
		...(Object.hasOwn(value, 'timelinePlacementOffsetFrames')
			? { timelinePlacementOffsetFrames: value.timelinePlacementOffsetFrames }
			: {}),
		linkMembershipSha256: assistanceDigest(value.linkMembershipSha256),
		timingAuthoritySha256: assistanceDigest(value.timingAuthoritySha256),
		retimeKind: value.retimeKind,
	});
}

function assistanceWorkflowFence(value) {
	const identity = nativeProjectIdentity(value, 'assistance workflow');
	nativeRecord(
		value,
		[
			'fenceVersion',
			'projectId',
			'schemaFamily',
			'schemaVersion',
			'revision',
			'sequenceId',
			'sourceRanges',
			'transcriptBodySha256',
			'recipeSha256',
			'settingsSha256',
			'modelBindingsSha256',
		],
		'assistance workflow fence',
	);
	if (value.fenceVersion !== 1 || identity.schemaVersion !== 1)
		throw new TypeError('Malformed assistance workflow fence');
	const occurrences = new Set(),
		ranges = assistanceWorkflowArray(value.sourceRanges, 1, 64, 'source ranges').map((range) =>
			assistanceWorkflowSourceRange(range, occurrences),
		);
	if (occurrences.size > 1024) throw new TypeError('Malformed assistance workflow occurrence bound');
	const keys = ranges.map(
		(range) =>
			`${range.slotId}\0${range.sourceId}\0${String(range.sourceStartFrame).padStart(16, '0')}\0${String(range.sourceEndFrame).padStart(16, '0')}`,
	);
	if (keys.some((key, index) => index > 0 && key <= keys[index - 1]))
		throw new TypeError('Malformed assistance workflow source order');
	const revision = safeInteger(value.revision);
	if (revision < 0) throw new TypeError('Malformed assistance workflow project authority');
	return Object.freeze({
		fenceVersion: 1,
		projectId: assistanceWorkflowDomainId(value.projectId),
		...identity,
		revision,
		sequenceId: assistanceWorkflowDomainId(value.sequenceId),
		sourceRanges: Object.freeze(ranges),
		transcriptBodySha256: value.transcriptBodySha256 === null ? null : assistanceDigest(value.transcriptBodySha256),
		recipeSha256: assistanceDigest(value.recipeSha256),
		settingsSha256: assistanceDigest(value.settingsSha256),
		modelBindingsSha256: assistanceDigest(value.modelBindingsSha256),
	});
}

function assistanceWorkflowClaim(value, direction, jobId, stages, spec) {
	nativeRecord(
		value,
		['claimVersion', 'direction', 'claimId', 'jobId', 'stageId', 'slotId'],
		'assistance workflow claim',
	);
	if (value.claimVersion !== 1 || value.direction !== direction || assistanceOperationId(value.jobId) !== jobId)
		throw new TypeError('Malformed assistance workflow claim');
	const stageId = assistanceWorkflowSlot(value.stageId),
		slotId = assistanceWorkflowSlot(value.slotId),
		stage = spec.find(([id]) => id === stageId);
	if (
		!stages.includes(stageId) ||
		!stage ||
		!stage[direction === 'input' ? 2 : 3].some((slot) => slot.replace(/^\?/u, '') === slotId)
	)
		throw new TypeError(`Malformed assistance workflow ${direction} slot`);
	return Object.freeze({
		claimVersion: 1,
		direction,
		claimId: assistanceOperationId(value.claimId),
		jobId,
		stageId,
		slotId,
	});
}

function assistanceWorkflowModel(value, stages, spec) {
	nativeRecord(
		value,
		['bindingVersion', 'stageId', 'slotId', 'modelId', 'version', 'artifactSha256s'],
		'assistance workflow model',
	);
	if (value.bindingVersion !== 1) throw new TypeError('Malformed assistance workflow model binding');
	const stageId = assistanceWorkflowSlot(value.stageId),
		slotId = assistanceWorkflowSlot(value.slotId),
		stage = spec.find(([id]) => id === stageId);
	if (!stages.includes(stageId) || !stage || !stage[4].some((slot) => slot.replace(/^\?/u, '') === slotId))
		throw new TypeError('Malformed assistance workflow model slot');
	const artifacts = assistanceWorkflowArray(value.artifactSha256s, 1, 64, 'model artifacts').map(assistanceDigest);
	if (artifacts.some((digest, index) => index > 0 && digest <= artifacts[index - 1]))
		throw new TypeError('Malformed assistance workflow model artifacts');
	return Object.freeze({
		bindingVersion: 1,
		stageId,
		slotId,
		modelId: assistanceModelId(value.modelId),
		version: nativeBoundedText(value.version, 128, 'assistance workflow model version'),
		artifactSha256s: Object.freeze(artifacts),
	});
}

function assistanceWorkflowRequired(stages, spec, inputs, outputs, models) {
	for (const stageId of stages) {
		const stage = spec.find(([id]) => id === stageId);
		for (const [bindings, slots, label] of [
			[inputs, stage[2], 'input'],
			[outputs, stage[3], 'output'],
			[models, stage[4], 'model'],
		])
			for (const slot of slots)
				if (
					!slot.startsWith('?') &&
					!bindings.some((binding) => binding.stageId === stageId && binding.slotId === slot)
				)
					throw new TypeError(`Missing assistance workflow ${label} slot`);
	}
}

function assistanceWorkflowJsonClone(value, depth, state) {
	state.nodes += 1;
	if (state.nodes > 4096 || depth > 16) throw new TypeError('Malformed assistance workflow settings bound');
	if (value === null || typeof value === 'boolean') return value;
	if (typeof value === 'string') return nativeBoundedText(value, 65536, 'assistance workflow setting');
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) throw new TypeError('Malformed assistance workflow setting number');
		return value;
	}
	if (Array.isArray(value)) {
		if (value.length > 256 || Reflect.ownKeys(value).length !== value.length + 1)
			throw new TypeError('Malformed assistance workflow setting array');
		return Object.freeze(value.map((item) => assistanceWorkflowJsonClone(item, depth + 1, state)));
	}
	if (!value || typeof value !== 'object' || ArrayBuffer.isView(value))
		throw new TypeError('Malformed assistance workflow setting');
	const keys = Reflect.ownKeys(value);
	if (keys.length > 128 || keys.some((key) => typeof key !== 'string' || key.length < 1 || key.length > 128))
		throw new TypeError('Malformed assistance workflow setting fields');
	const clone = {};
	for (const key of keys) clone[key] = assistanceWorkflowJsonClone(value[key], depth + 1, state);
	return Object.freeze(clone);
}

function assistanceWorkflowSettings(value, workflowId, settingsVersion) {
	const settings = assistanceWorkflowJsonClone(value, 0, { nodes: 0 });
	if (
		!settings ||
		typeof settings !== 'object' ||
		Array.isArray(settings) ||
		settings.workflowId !== workflowId ||
		settings.settingsVersion !== settingsVersion ||
		JSON.stringify(settings).length > 65536
	)
		throw new TypeError('Malformed assistance workflow settings');
	return settings;
}

function assistanceWorkflowUniqueInputs(inputs) {
	const seen = new Map();
	for (const binding of inputs) {
		const key = `${binding.stageId}\0${binding.slotId}`,
			claimIds = seen.get(key) ?? new Set();
		if (
			(claimIds.size > 0 && binding.slotId !== 'frame-pack') ||
			claimIds.has(binding.claimId) ||
			claimIds.size >= 64
		)
			throw new TypeError('Repeated assistance workflow input slot');
		claimIds.add(binding.claimId);
		seen.set(key, claimIds);
	}
}

function assistanceWorkflowUniqueBindings(bindings) {
	if (new Set(bindings.map(({ stageId, slotId }) => `${stageId}\0${slotId}`)).size !== bindings.length)
		throw new TypeError('Repeated assistance workflow slot');
}

export function assistanceWorkflowRequest(value) {
	nativeRecord(
		value,
		[
			'contractVersion',
			'jobId',
			'workflowId',
			'recipeVersion',
			'settingsVersion',
			'settings',
			'fence',
			'stageIds',
			'models',
			'inputs',
			'outputs',
		],
		'assistance workflow request',
	);
	const recipeVersion = safeInteger(value.recipeVersion),
		settingsVersion = safeInteger(value.settingsVersion);
	if (value.contractVersion !== 1 || recipeVersion < 1 || settingsVersion < 1)
		throw new TypeError('Malformed assistance workflow request');
	const jobId = assistanceOperationId(value.jobId),
		spec = assistanceWorkflowSpec(value.workflowId),
		settings = assistanceWorkflowSettings(value.settings, value.workflowId, settingsVersion),
		stageIds = assistanceWorkflowStages(value.stageIds, spec),
		inputs = assistanceWorkflowArray(value.inputs, 1, 256, 'input claims').map((claim) =>
			assistanceWorkflowClaim(claim, 'input', jobId, stageIds, spec),
		),
		outputs = assistanceWorkflowArray(value.outputs, 1, 256, 'output claims').map((claim) =>
			assistanceWorkflowClaim(claim, 'output', jobId, stageIds, spec),
		),
		models = assistanceWorkflowArray(value.models, 0, 64, 'model bindings').map((model) =>
			assistanceWorkflowModel(model, stageIds, spec),
		);
	assistanceWorkflowUniqueInputs(inputs);
	assistanceWorkflowUniqueBindings(outputs);
	assistanceWorkflowUniqueBindings(models);
	assistanceWorkflowRequired(stageIds, spec, inputs, outputs, models);
	return Object.freeze({
		contractVersion: 1,
		jobId,
		workflowId: value.workflowId,
		recipeVersion,
		settingsVersion,
		settings,
		fence: assistanceWorkflowFence(value.fence),
		stageIds,
		models: Object.freeze(models),
		inputs: Object.freeze(inputs),
		outputs: Object.freeze(outputs),
	});
}

export function assistanceWorkflowJob(value) {
	nativeRecord(value, ['contractVersion', 'jobId'], 'assistance workflow job');
	if (value.contractVersion !== 1) throw new TypeError('Malformed assistance workflow job');
	return Object.freeze({ contractVersion: 1, jobId: assistanceOperationId(value.jobId) });
}

export function assistanceWorkflowCancellation(value) {
	nativeRecord(value, ['contractVersion', 'jobId', 'outcome'], 'assistance workflow cancellation');
	if (value.contractVersion !== 1 || !['cancelled', 'not-active'].includes(value.outcome))
		throw new TypeError('Malformed assistance workflow cancellation');
	return Object.freeze({ contractVersion: 1, jobId: assistanceOperationId(value.jobId), outcome: value.outcome });
}

export function assistanceWorkflowOutcome(value, request) {
	if (value?.contractVersion !== 1 || value?.jobId !== request.jobId || value?.workflowId !== request.workflowId)
		throw new TypeError('Malformed assistance workflow outcome');
	if (value.outcome === 'consent-declined') {
		nativeRecord(value, ['contractVersion', 'jobId', 'workflowId', 'outcome'], 'assistance workflow outcome');
		return Object.freeze({
			contractVersion: 1,
			jobId: request.jobId,
			workflowId: request.workflowId,
			outcome: 'consent-declined',
		});
	}
	if (value.outcome === 'unavailable') {
		nativeRecord(
			value,
			['contractVersion', 'jobId', 'workflowId', 'outcome', 'reason'],
			'assistance workflow outcome',
		);
		if (!['workflow-runner-unavailable', 'stage-unavailable', 'model-unavailable'].includes(value.reason))
			throw new TypeError('Malformed assistance workflow unavailable reason');
		return Object.freeze({
			contractVersion: 1,
			jobId: request.jobId,
			workflowId: request.workflowId,
			outcome: 'unavailable',
			reason: value.reason,
		});
	}
	nativeRecord(value, ['contractVersion', 'jobId', 'workflowId', 'outcome', 'result'], 'assistance workflow outcome');
	if (value.outcome !== 'completed') throw new TypeError('Malformed assistance workflow outcome');
	const result = value.result;
	nativeRecord(
		result,
		['contractVersion', 'jobId', 'workflowId', 'stageIds', 'outputs'],
		'assistance workflow result',
	);
	if (
		result.contractVersion !== 1 ||
		result.jobId !== request.jobId ||
		result.workflowId !== request.workflowId ||
		JSON.stringify(result.stageIds) !== JSON.stringify(request.stageIds) ||
		JSON.stringify(result.outputs) !== JSON.stringify(request.outputs)
	)
		throw new TypeError('Malformed assistance workflow result');
	return Object.freeze({
		contractVersion: 1,
		jobId: request.jobId,
		workflowId: request.workflowId,
		outcome: 'completed',
		result: Object.freeze({
			contractVersion: 1,
			jobId: request.jobId,
			workflowId: request.workflowId,
			stageIds: request.stageIds,
			outputs: request.outputs,
		}),
	});
}

export function assistanceWorkflowProgress(value) {
	nativeRecord(
		value,
		[
			'contractVersion',
			'jobId',
			'workflowId',
			'sequence',
			'stageId',
			'stageIndex',
			'stageCount',
			'phase',
			'completed',
			'total',
		],
		'assistance workflow progress',
	);
	const spec = assistanceWorkflowSpec(value.workflowId),
		sequence = safeInteger(value.sequence),
		stageIndex = safeInteger(value.stageIndex),
		stageCount = safeInteger(value.stageCount),
		units =
			(value.completed === null && value.total === null) ||
			(Number.isFinite(value.completed) &&
				Number.isFinite(value.total) &&
				value.completed >= 0 &&
				value.total > 0 &&
				value.completed <= value.total);
	if (
		value.contractVersion !== 1 ||
		sequence < 0 ||
		stageIndex < 0 ||
		stageCount < 1 ||
		stageCount > spec.length ||
		stageIndex >= stageCount ||
		!spec.some(([id]) => id === value.stageId) ||
		!ASSISTANCE_PROGRESS_PHASES.includes(value.phase) ||
		!units
	)
		throw new TypeError('Malformed assistance workflow progress');
	return Object.freeze({
		contractVersion: 1,
		jobId: assistanceOperationId(value.jobId),
		workflowId: value.workflowId,
		sequence,
		stageId: value.stageId,
		stageIndex,
		stageCount,
		phase: value.phase,
		completed: value.completed,
		total: value.total,
	});
}

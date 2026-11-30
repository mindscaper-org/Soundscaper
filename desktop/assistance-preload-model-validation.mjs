/* SPDX-License-Identifier: AGPL-3.0-only */

import { nativeProjectIdentity, nativeRecord, opaqueId, safeInteger, text } from './preload-wire-validations.mjs';

const ASSISTANCE_AVAILABILITY = ['installed', 'installable', 'unsupported-platform', 'insufficient-memory'];

export function assistanceModelId(value) {
	const modelId = text(value, 64);
	if (!/^[a-z\d][a-z\d.-]*[a-z\d]$/u.test(modelId)) throw new TypeError('Unsupported assistance model id');
	return modelId;
}

function optionalBytes(value) {
	return value === null || value === undefined ? null : safeInteger(value);
}

export function assistanceModel(value) {
	const availability = String(value?.availability || '');
	if (!ASSISTANCE_AVAILABILITY.includes(availability)) throw new TypeError('Unsupported assistance availability');
	return Object.freeze({
		modelId: assistanceModelId(value?.modelId),
		version: text(value?.version, 64),
		task: text(value?.task, 64),
		availability,
		downloadBytes: optionalBytes(value?.downloadBytes),
		runtimeDownloadBytes: optionalBytes(value?.runtimeDownloadBytes),
		installedBytes: optionalBytes(value?.installedBytes),
		attributionRequired: value?.attributionRequired === true,
	});
}

export function assistanceStatus(value) {
	if (!value || !Array.isArray(value.models)) throw new TypeError('Malformed assistance status');
	return Object.freeze({
		runtimeAvailable: value.runtimeAvailable === true,
		runtimeReason: value.runtimeReason === null ? null : text(value.runtimeReason, 512),
		models: Object.freeze(value.models.map(assistanceModel)),
	});
}

export function assistanceProgress(value) {
	return Object.freeze({
		modelId: assistanceModelId(value?.modelId),
		fileName: text(value?.fileName, 160),
		completedBytes: safeInteger(value?.completedBytes),
		totalBytes: safeInteger(value?.totalBytes),
	});
}

export function assistanceCancellation(value) {
	if (value?.contractVersion !== 1 || !['cancelled', 'not-active'].includes(value?.outcome))
		throw new TypeError('Malformed assistance cancellation');
	return Object.freeze({ contractVersion: 1, modelId: assistanceModelId(value.modelId), outcome: value.outcome });
}

function assistanceModelIds(value, label) {
	if (!Array.isArray(value) || value.length > 256) throw new TypeError(`Malformed assistance ${label}`);
	return Object.freeze(value.map(assistanceModelId));
}

export function assistanceReconciliation(value) {
	if (!value || !Array.isArray(value.rejected) || value.rejected.length > 256)
		throw new TypeError('Malformed assistance reconciliation');
	return Object.freeze({
		installedModelIds: assistanceModelIds(value.installedModelIds, 'installed ids'),
		incompleteModelIds: assistanceModelIds(value.incompleteModelIds, 'incomplete ids'),
		rejected: Object.freeze(
			value.rejected.map((entry) =>
				Object.freeze({ modelId: assistanceModelId(entry?.modelId), reason: text(entry?.reason, 512) }),
			),
		),
	});
}

export function assistanceGarbageCollection(value) {
	return Object.freeze({
		reclaimedBlobBytes: safeInteger(value?.reclaimedBlobBytes),
		discardedManifestCount: safeInteger(value?.discardedManifestCount),
		discardedPartialCount: safeInteger(value?.discardedPartialCount),
		discardedPartialBytes: safeInteger(value?.discardedPartialBytes),
		reclaimedBytes: safeInteger(value?.reclaimedBytes),
	});
}

export function assistanceNotices(value) {
	if (!Array.isArray(value) || value.length > 256) throw new TypeError('Malformed assistance notices');
	return Object.freeze(
		value.map((notice) => {
			if (
				notice?.schemaVersion !== 1 ||
				notice?.distributionKind !== 'identity-mirrored' ||
				typeof notice.attributionRequired !== 'boolean' ||
				!Array.isArray(notice.provenanceSources) ||
				notice.provenanceSources.length === 0 ||
				notice.provenanceSources.length > 32
			)
				throw new TypeError('Malformed assistance notice');
			const sources = notice.provenanceSources.map((source) => {
				const url = new URL(text(source, 2048));
				if (url.protocol !== 'https:' || url.username || url.password)
					throw new TypeError('Malformed assistance notice source');
				return url.href;
			});
			return Object.freeze({
				schemaVersion: 1,
				modelId: assistanceModelId(notice.modelId),
				version: text(notice.version, 64),
				purpose: text(notice.purpose, 1024),
				codeLicense: text(notice.codeLicense, 128),
				weightsLicense: text(notice.weightsLicense, 128),
				attributionRequired: notice.attributionRequired === true,
				provenanceSources: Object.freeze(sources),
				upstreamRevision: text(notice.upstreamRevision, 256),
				distributionKind: 'identity-mirrored',
			});
		}),
	);
}

export function assistanceRelocation(value) {
	if (value?.contractVersion !== 1 || typeof value.sourceRemoved !== 'boolean')
		throw new TypeError('Malformed assistance relocation');
	return Object.freeze({
		contractVersion: 1,
		totalBytes: safeInteger(value.totalBytes),
		fileCount: safeInteger(value.fileCount),
		sourceRemoved: value.sourceRemoved,
	});
}

export function assistanceSemanticSearchAuthority(value) {
	const identity = nativeProjectIdentity(value, 'assistance semantic-search');
	nativeRecord(
		value,
		['schemaFamily', 'schemaVersion', 'projectId', 'projectRevision'],
		'assistance semantic-search project authority',
	);
	if (typeof value.projectId !== 'string' || !/^[A-Za-z\d][A-Za-z\d._:-]{0,255}$/u.test(value.projectId))
		throw new TypeError('Invalid assistance semantic-search project ID');
	return Object.freeze({
		...identity,
		projectId: value.projectId,
		projectRevision: safeInteger(value.projectRevision),
	});
}

export function assistanceSemanticSearchSession(value) {
	nativeRecord(
		value,
		[
			'sessionVersion',
			'sessionId',
			'schemaFamily',
			'schemaVersion',
			'projectId',
			'projectRevision',
			'expiresAtEpochMs',
		],
		'assistance semantic-search session',
	);
	if (value.sessionVersion !== 1) throw new TypeError('Invalid assistance semantic-search session version');
	const authority = assistanceSemanticSearchAuthority({
			schemaFamily: value.schemaFamily,
			schemaVersion: value.schemaVersion,
			projectId: value.projectId,
			projectRevision: value.projectRevision,
		}),
		sessionId = opaqueId(value.sessionId, 40),
		expiresAtEpochMs = safeInteger(value.expiresAtEpochMs);
	if (expiresAtEpochMs < 1) throw new RangeError('Invalid assistance semantic-search session expiry');
	return Object.freeze({ sessionVersion: 1, sessionId, ...authority, expiresAtEpochMs });
}

export function assistanceSemanticSearchAuthorization(value) {
	nativeRecord(
		value,
		['session', 'schemaFamily', 'schemaVersion', 'projectId', 'projectRevision'],
		'assistance semantic-search authorization',
	);
	const authority = assistanceSemanticSearchAuthority({
			schemaFamily: value.schemaFamily,
			schemaVersion: value.schemaVersion,
			projectId: value.projectId,
			projectRevision: value.projectRevision,
		}),
		session = assistanceSemanticSearchSession(value.session);
	if (
		session.schemaFamily !== authority.schemaFamily ||
		session.schemaVersion !== authority.schemaVersion ||
		session.projectId !== authority.projectId ||
		session.projectRevision !== authority.projectRevision
	)
		throw new TypeError('Invalid assistance semantic-search session authority');
	return Object.freeze({ session, ...authority });
}

export function assistanceSemanticSearchQuery(value) {
	nativeRecord(
		value,
		[
			'queryVersion',
			'queryId',
			'session',
			'schemaFamily',
			'schemaVersion',
			'projectId',
			'projectRevision',
			'provider',
			'query',
		],
		'assistance semantic-search query',
	);
	if (value.queryVersion !== 1 || !['transcript', 'visual'].includes(value.provider))
		throw new TypeError('Invalid assistance semantic-search query version or provider');
	const authorization = assistanceSemanticSearchAuthorization({
			session: value.session,
			schemaFamily: value.schemaFamily,
			schemaVersion: value.schemaVersion,
			projectId: value.projectId,
			projectRevision: value.projectRevision,
		}),
		query = value.query;
	if (
		typeof query !== 'string' ||
		!query.trim() ||
		query.length > 512 ||
		[...query].some((character) => {
			const code = character.charCodeAt(0);
			return code < 32 || code === 127;
		})
	)
		throw new TypeError('Invalid assistance semantic-search query text');
	return Object.freeze({
		queryVersion: 1,
		queryId: opaqueId(value.queryId, 40),
		...authorization,
		provider: value.provider,
		query,
	});
}

export function assistanceSemanticSearchQueryResult(value) {
	if (value?.outcome === 'unavailable') {
		nativeRecord(
			value,
			['queryVersion', 'queryId', 'outcome', 'reason'],
			'assistance semantic-search unavailable query result',
		);
		if (value.queryVersion !== 1 || !['model-unavailable', 'runtime-unavailable'].includes(value.reason))
			throw new TypeError('Invalid assistance semantic-search unavailable query result');
		return Object.freeze({
			queryVersion: 1,
			queryId: opaqueId(value.queryId, 40),
			outcome: 'unavailable',
			reason: value.reason,
		});
	}
	nativeRecord(
		value,
		['queryVersion', 'queryId', 'outcome', 'provider', 'embedding'],
		'assistance semantic-search query result',
	);
	if (
		value.queryVersion !== 1 ||
		value.outcome !== 'completed' ||
		!['transcript', 'visual'].includes(value.provider) ||
		!Array.isArray(value.embedding) ||
		value.embedding.length !== 768 ||
		value.embedding.some((entry) => typeof entry !== 'number' || !Number.isFinite(entry))
	)
		throw new TypeError('Invalid assistance semantic-search query result');
	return Object.freeze({
		queryVersion: 1,
		queryId: opaqueId(value.queryId, 40),
		outcome: 'completed',
		provider: value.provider,
		embedding: Object.freeze([...value.embedding]),
	});
}

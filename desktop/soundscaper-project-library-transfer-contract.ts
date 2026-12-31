/* SPDX-License-Identifier: AGPL-3.0-only */
import { sessionSnapshotProjects } from '../src/common/editor/session-snapshots.ts';
import { soundscaperDesktopCatalogProjectName } from '../src/soundscaper/editor-project-copy-title.ts';

import { createHash } from 'node:crypto';

import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { exactRecordIdIndex } from '../src/common/editor/exact-record-id-index.ts';
import { parseScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import { scapeAudioSourceLayout, type ScapeAudioSource } from '../src/common/editor/scape-archive-media.ts';
import {
	validateSoundscaperDesktopCurrentProject,
} from './soundscaper-project-library-current-project.ts';
import {
	createSoundscaperDesktopLibraryFreezeMediaBinding,
	createLegacySoundscaperDesktopLibraryFreezeMediaBinding,
	exceedsSoundscaperDesktopFreezeIdentityByteLimit,
	isSoundscaperDesktopLibraryFreezeMediaBindingId,
	SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING,
	SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE,
} from './soundscaper-project-library-media-binding.ts';
import {
	findSoundscaperDesktopLibraryProject,
	soundscaperDesktopLibraryMediaLookup,
	validateSoundscaperDesktopLibraryMetadata,
	type SoundscaperDesktopLibraryMetadata,
	type SoundscaperDesktopLibraryProject,
} from './soundscaper-project-library-metadata.ts';
import {
	SOUNDSCAPER_DESKTOP_LIBRARY_PROJECT_SCHEMA_FAMILY,
	SOUNDSCAPER_DESKTOP_LIBRARY_PROJECT_SCHEMA_VERSION,
} from './soundscaper-project-library-contract.ts';
import { isNonEmptyString, isNonBlankString } from '../src/common/foundation/scalar-admission.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';
import { isNonArrayObject } from '../src/common/foundation/non-array-object.ts';
import { isEnumerableDataPropertyDescriptor, ownEnumerableDataDescriptor } from '../src/common/foundation/data-property-descriptor.ts';

export const MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES = 4 * 1024 * 1024;

const HOST_BUNDLE_FIELDS = ['metadata', 'document', 'bodies'] as const;
const PUBLIC_BUNDLE_FIELDS = ['metadataRevision', 'project', 'document', 'bodies'] as const;
const BODY_FIELDS = [
	'kind', 'encoding', 'bindingId', 'sourceId', 'storageKey', 'mimeType', 'byteLength', 'sha256',
] as const;
const READ_FIELDS = [
	'projectId', 'metadataRevision', 'projectRevision', 'projectSha256', 'body', 'offset', 'length',
] as const;
const READ_FIELDS_WITH_SIGNAL = [...READ_FIELDS, 'signal'] as const;
const DIGEST = /^[a-f0-9]{64}$/u;
const MAXIMUM_BODY_DESCRIPTORS = 4_094;
const MAXIMUM_PROJECT_ID_BYTES = 4 * 1024;

export interface SoundscaperDesktopProjectLibraryFreezeBody {
	readonly kind: 'audio-freeze';
	readonly encoding: typeof SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING;
	readonly bindingId: string;
	readonly sourceId: string;
	readonly storageKey: string;
	readonly mimeType: typeof SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE;
	readonly byteLength: number;
	readonly sha256: string;
}

export type SoundscaperDesktopProjectLibraryTransferBody =
	SoundscaperDesktopProjectLibraryFreezeBody;

export interface SoundscaperDesktopProjectLibraryTransferBundle {
	readonly metadataRevision: number;
	readonly project: Readonly<SoundscaperDesktopLibraryProject>;
	readonly document: string;
	readonly bodies: readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[];
}

export interface SoundscaperDesktopProjectLibraryBodyReadRequest {
	readonly projectId: string;
	readonly metadataRevision: number;
	readonly projectRevision: number;
	readonly projectSha256: string;
	readonly body: Readonly<SoundscaperDesktopProjectLibraryTransferBody>;
	readonly offset: number;
	readonly length: number;
	readonly signal?: AbortSignal;
}

export function validateSoundscaperDesktopProjectLibraryHostBundle(
	value: unknown,
	expectedProjectId: string,
	readVerifiedDocument?: (value: unknown, byteLength: number, sha256: string) => string | undefined,
	readVerifiedMetadata?: (value: unknown) => Readonly<SoundscaperDesktopLibraryMetadata> | undefined,
	readVerifiedBodies?: (value: unknown) => readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[] | undefined,
): Readonly<SoundscaperDesktopProjectLibraryTransferBundle> {
	const projectId = validateSoundscaperDesktopProjectLibraryProjectId(expectedProjectId);
	const record = snapshotClosedRecord(value, HOST_BUNDLE_FIELDS, 'Soundscaper desktop baseline host bundle');
	const metadata = readVerifiedMetadata?.(record.metadata) ?? validateSoundscaperDesktopLibraryMetadata(record.metadata);
	const project = findSoundscaperDesktopLibraryProject(metadata, projectId);
	if (!project) throw new Error('Soundscaper desktop baseline metadata has no unique requested project');
	const document = readVerifiedDocument?.(record.document, project.byteLength, project.sha256)
		?? authenticateDocument(project, record.document);
	return validatedBundle(metadata.revision, project, document, record.bodies, metadata, readVerifiedBodies?.(record.bodies));
}

export function validateSoundscaperDesktopProjectLibraryTransferBundle(
	value: unknown,
	expectedProjectId?: string,
	documentIntegrityMessage?: string,
): Readonly<SoundscaperDesktopProjectLibraryTransferBundle> {
	const record = snapshotClosedRecord(value, PUBLIC_BUNDLE_FIELDS, 'Soundscaper desktop baseline transfer bundle');
	const project = validateProjectRow(record.project);
	if (expectedProjectId !== undefined
		&& project.projectId !== validateSoundscaperDesktopProjectLibraryProjectId(expectedProjectId)) {
		throw new Error('Soundscaper desktop baseline transfer bundle returned another project');
	}
	return validatedBundle(
		nonNegativeInteger(record.metadataRevision, 'metadata revision'),
		project,
		authenticateDocument(project, record.document, documentIntegrityMessage),
		record.bodies,
		null,
	);
}

export function validateSoundscaperDesktopProjectLibraryBodyReadRequest(
	value: unknown,
	options: Readonly<{ allowSignal?: boolean }> = {},
): Readonly<SoundscaperDesktopProjectLibraryBodyReadRequest> {
	const hasSignal = isObjectValue(value) && Object.hasOwn(value, 'signal');
	if (hasSignal && options.allowSignal !== true) {
		throw new TypeError('Soundscaper desktop baseline body read cannot carry a signal across IPC');
	}
	const record = snapshotClosedRecord(
		value,
		hasSignal ? READ_FIELDS_WITH_SIGNAL : READ_FIELDS,
		'Soundscaper desktop baseline body read',
	);
	const body = validateSoundscaperDesktopProjectLibraryTransferBody(record.body);
	const offset = nonNegativeInteger(record.offset, 'body offset');
	const length = positiveInteger(record.length, 'body read length');
	if (length > MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES
		|| offset >= body.byteLength || length > body.byteLength - offset) {
		throw new RangeError('Soundscaper desktop baseline body read leaves its bounded body range');
	}
	if (record.signal !== undefined && !(record.signal instanceof AbortSignal)) {
		throw new TypeError('Soundscaper desktop baseline body read signal is invalid');
	}
	return Object.freeze({
		projectId: validateSoundscaperDesktopProjectLibraryProjectId(record.projectId),
		metadataRevision: nonNegativeInteger(record.metadataRevision, 'metadata revision'),
		projectRevision: nonNegativeInteger(record.projectRevision, 'project revision'),
		projectSha256: digest(record.projectSha256, 'project'),
		body,
		offset,
		length,
		...(record.signal !== undefined && { signal: record.signal }),
	});
}

export function validateSoundscaperDesktopProjectLibraryTransferBody(
	value: unknown,
): Readonly<SoundscaperDesktopProjectLibraryTransferBody> {
	const record = snapshotClosedRecord(value, BODY_FIELDS, 'Soundscaper desktop baseline freeze body descriptor');
	if (record.kind !== 'audio-freeze'
		|| record.encoding !== SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING
		|| record.mimeType !== SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE
		|| !isSoundscaperDesktopLibraryFreezeMediaBindingId(record.bindingId)) {
		throw new TypeError('Soundscaper desktop baseline freeze body identity is invalid');
	}
	return Object.freeze({
		kind: 'audio-freeze',
		encoding: SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING,
		bindingId: record.bindingId,
		sourceId: bodyIdentity(record.sourceId, 'source identity'),
		storageKey: bodyIdentity(record.storageKey, 'storage key'),
		mimeType: SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE,
		byteLength: positiveInteger(record.byteLength, 'body byte length'),
		sha256: digest(record.sha256, 'body'),
	});
}

export function validateSoundscaperDesktopProjectLibraryProjectId(value: unknown): string {
	if (!isNonEmptyString(value) || !value.trim()
		|| new TextEncoder().encode(value).byteLength > MAXIMUM_PROJECT_ID_BYTES) {
		throw new TypeError('Soundscaper desktop baseline project identity is invalid');
	}
	return value;
}

export function validateSoundscaperDesktopProjectLibraryBodyChunk(
	value: unknown,
	expectedLength: number,
): Uint8Array {
	assertSoundscaperDesktopProjectLibraryBodyChunk(value, expectedLength);
	return Uint8Array.from(value);
}

export function assertSoundscaperDesktopProjectLibraryBodyChunk(
	value: unknown,
	expectedLength: number,
): asserts value is Uint8Array {
	if (!(value instanceof Uint8Array)) throw new TypeError('Soundscaper desktop baseline body chunk must be binary data');
	if (value.byteLength !== expectedLength) {
		throw new RangeError('Soundscaper desktop baseline body chunk length is invalid');
	}
}

export function sameSoundscaperDesktopProjectLibraryTransferBody(
	left: Readonly<SoundscaperDesktopProjectLibraryTransferBody>,
	right: Readonly<SoundscaperDesktopProjectLibraryTransferBody>,
) {
	return left.bindingId === right.bindingId
		&& left.sha256 === right.sha256
		&& left.byteLength === right.byteLength
		&& left.sourceId === right.sourceId
		&& left.storageKey === right.storageKey
		&& left.kind === right.kind
		&& left.encoding === right.encoding
		&& left.mimeType === right.mimeType;
}

/** Derive the exact pathless PCM descriptors for every track-owned freeze. */
export function createSoundscaperDesktopProjectLibraryTransferBodies(
	projectValue: unknown,
	projectSha256Value: unknown,
): readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[] {
	const project = validateSoundscaperDesktopCurrentProject(projectValue);
	digest(projectSha256Value, 'project');
	return createTransferBodies(project);
}

/** Content-addressed Freeze bodies depend on source bytes and identity. */
export function createSoundscaperDesktopProjectLibraryContentAddressedBodies(
	projectValue: unknown,
): readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[] {
	return createTransferBodies(validateSoundscaperDesktopCurrentProject(projectValue));
}

function createTransferBodies(
	project: ReturnType<typeof validateSoundscaperDesktopCurrentProject>,
	legacyProjectSha256?: string,
): readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[] {
	const bodies = new Map<string, Readonly<SoundscaperDesktopProjectLibraryTransferBody>>();
	let latestBySource: typeof bodies | undefined;
	for (const view of [project, ...sessionSnapshotProjects(project)]) {
		const sources = view.sources as readonly Readonly<Record<string, unknown>>[];
		let sourcesById: ReadonlyMap<unknown, (typeof sources)[number] | null> | undefined;
		for (const trackValue of view.tracks) {
			const track = trackValue as Readonly<Record<string, unknown>>;
			if (!Object.hasOwn(track, 'audioFreeze')) continue;
			const freeze = normalizeAudioTrackFreezeV1(track.audioFreeze);
			const source = (sourcesById ??= exactRecordIdIndex(sources)).get(freeze.derivedSourceId);
			if (!source) throw new Error('Soundscaper freeze body source is missing or ambiguous');
			const sourceId = bodyIdentity(source.id, 'source identity');
			const storageKey = bodyIdentity(source.storageKey, 'storage key');
			const byteLength = scapeAudioSourceLayout(source as unknown as ScapeAudioSource).archiveBytes;
			const sha256 = digest(source.contentSha256, 'freeze source');
			// Named snapshots can share the same Freeze source under the same logical ID.
			const bySource = latestBySource ??= new Map();
			const previous = bySource.get(sourceId);
			if (previous?.storageKey === storageKey && previous.byteLength === byteLength && previous.sha256 === sha256) {
				bodies.set(previous.bindingId, previous);
				continue;
			}
			const binding = legacyProjectSha256 !== undefined
				? createLegacySoundscaperDesktopLibraryFreezeMediaBinding(
					String(project.id),
					JSON.stringify([source.id, source.storageKey]),
					Number(project.revision),
					legacyProjectSha256,
				)
				: createSoundscaperDesktopLibraryFreezeMediaBinding(
					sourceId,
					storageKey,
					byteLength,
					sha256,
				);
			const body = Object.freeze({
				kind: 'audio-freeze',
				encoding: SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING,
				bindingId: binding.id,
				sourceId,
				storageKey,
				mimeType: SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE,
				byteLength,
				sha256,
			});
			bySource.set(sourceId, body);
			bodies.set(binding.id, body);
		}
	}
	return Object.freeze([...bodies.values()]);
}

function authenticateDocument(
	project: Readonly<SoundscaperDesktopLibraryProject>,
	documentValue: unknown,
	integrityMessage = 'Soundscaper desktop baseline project document byte length or digest changed',
): string {
	if (!isNonEmptyString(documentValue)) {
		throw new TypeError('Soundscaper desktop baseline project document must be JSON text');
	}
	if (documentValue.length > project.byteLength) {
		throw new Error(integrityMessage);
	}
	const documentBytes = new TextEncoder().encode(documentValue);
	if (documentBytes.byteLength !== project.byteLength
		|| createHash('sha256').update(documentBytes).digest('hex') !== project.sha256) {
		throw new Error(integrityMessage);
	}
	return documentValue;
}

function validatedBundle(
	metadataRevision: number,
	project: Readonly<SoundscaperDesktopLibraryProject>,
	documentValue: string,
	bodiesValue: unknown,
	metadata: Readonly<SoundscaperDesktopLibraryMetadata> | null,
	verifiedBodies?: readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[],
): Readonly<SoundscaperDesktopProjectLibraryTransferBundle> {
	const current = validateSoundscaperDesktopCurrentProject(parseScapeProjectDocument(documentValue));
	if (current.id !== project.projectId || soundscaperDesktopCatalogProjectName(current.title) !== project.name
		|| current.revision !== project.projectRevision
		|| current.schemaFamily !== SOUNDSCAPER_DESKTOP_LIBRARY_PROJECT_SCHEMA_FAMILY
		|| project.schemaFamily !== SOUNDSCAPER_DESKTOP_LIBRARY_PROJECT_SCHEMA_FAMILY
		|| current.schemaVersion !== SOUNDSCAPER_DESKTOP_LIBRARY_PROJECT_SCHEMA_VERSION) {
		throw new Error('Soundscaper desktop baseline project document disagrees with its metadata');
	}
	const expected = createTransferBodies(current);
	let legacy: ReturnType<typeof createTransferBodies> | undefined;
	const bodies = verifiedBodies ?? denseArray(bodiesValue, 'Soundscaper desktop baseline freeze bodies', MAXIMUM_BODY_DESCRIPTORS)
		.map(validateSoundscaperDesktopProjectLibraryTransferBody);
	if (bodies.length !== expected.length || bodies.some((body, index) => {
		if (sameSoundscaperDesktopProjectLibraryTransferBody(body, expected[index]!)) return false;
		const legacyBody = (legacy ??= createTransferBodies(current, project.sha256))[index];
		return !legacyBody || !sameSoundscaperDesktopProjectLibraryTransferBody(body, legacyBody);
	})) throw new Error('Soundscaper desktop baseline freeze body set is incomplete or conflicts with the document');
	if (metadata && bodies.length > 0) {
		const findMedia = soundscaperDesktopLibraryMediaLookup(metadata);
		for (const body of bodies) {
			const media = findMedia(body.bindingId);
			if (media?.byteLength !== body.byteLength || media.sha256 !== body.sha256) {
				throw new Error('Soundscaper desktop baseline freeze body is absent from exact metadata inventory');
			}
		}
	}
	return Object.freeze({ metadataRevision, project, document: documentValue, bodies: Object.freeze(bodies) });
}

function validateProjectRow(value: unknown) {
	return validateSoundscaperDesktopLibraryMetadata({
		schemaVersion: 1, revision: 0, projects: [value], media: [],
	}).projects[0]!;
}

function snapshotClosedRecord<const Field extends string>(
	value: unknown,
	fields: readonly Field[],
	name: string,
): Readonly<Record<Field, unknown>> {
	if (!isNonArrayObject(value)
		|| (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
		throw new TypeError(`${name} must be a plain record`);
	}
	const keys = Reflect.ownKeys(value);
	if (keys.length !== fields.length || keys.some(
		(key) => typeof key !== 'string' || !fields.includes(key as Field),
	)) throw new TypeError(`${name} has missing or unsupported fields`);
	const snapshot = Object.create(null) as Record<Field, unknown>;
	for (const field of fields) {
		const descriptor = ownEnumerableDataDescriptor(value, field);
		if (!descriptor) {
			throw new TypeError(`${name}.${field} must be an own enumerable data property`);
		}
		snapshot[field] = descriptor.value;
	}
	return snapshot;
}

function denseArray(value: unknown, name: string, maximum: number): readonly unknown[] {
	if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > maximum) {
		throw new TypeError(`${name} must be a bounded dense array`);
	}
	const keys = Reflect.ownKeys(value);
	if (keys.length !== value.length + 1 || keys[keys.length - 1] !== 'length') {
		throw new TypeError(`${name} must be a bounded dense array`);
	}
	const result: unknown[] = [];
	for (let index = 0; index < value.length; index += 1) {
		if (keys[index] !== String(index)) throw new TypeError(`${name} must be a bounded dense array`);
		const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
		if (!isEnumerableDataPropertyDescriptor(descriptor)) {
			throw new TypeError(`${name} must contain data elements`);
		}
		result.push(descriptor.value);
	}
	return result;
}

function bodyIdentity(value: unknown, label: string): string {
	if (!isNonBlankString(value) || exceedsSoundscaperDesktopFreezeIdentityByteLimit(value)) {
		throw new TypeError(`Soundscaper desktop baseline ${label} is invalid`);
	}
	return value;
}

function digest(value: unknown, label: string) {
	if (typeof value !== 'string' || !DIGEST.test(value)) {
		throw new TypeError(`Soundscaper desktop baseline ${label} digest is invalid`);
	}
	return value;
}

function nonNegativeInteger(value: unknown, label: string) {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
		throw new RangeError(`Soundscaper desktop baseline ${label} must be a non-negative safe integer`);
	}
	return value;
}

function positiveInteger(value: unknown, label: string) {
	const result = nonNegativeInteger(value, label);
	if (result === 0) throw new RangeError(`Soundscaper desktop baseline ${label} must be positive`);
	return result;
}

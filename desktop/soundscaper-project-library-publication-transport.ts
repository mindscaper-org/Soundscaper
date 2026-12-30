/* SPDX-License-Identifier: AGPL-3.0-only */

import { definePublishedBinaryProperty } from '../src/common/editor/published-project-binary.ts';
import { parseScapeProjectDocument, serializeScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import {
	validateSoundscaperDesktopCurrentProject,
} from './soundscaper-project-library-current-project.ts';
import {
	MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES,
	validateSoundscaperDesktopProjectLibraryTransferBody,
	validateSoundscaperDesktopProjectLibraryProjectId,
	validateSoundscaperDesktopProjectLibraryTransferBundle,
	type SoundscaperDesktopProjectLibraryTransferBody,
	type SoundscaperDesktopProjectLibraryTransferBundle,
} from './soundscaper-project-library-transfer-contract.ts';
import { isNonArrayObject } from '../src/common/foundation/non-array-object.ts';
import { isSafeIntegerInRange } from '../src/common/foundation/safe-integer-range.ts';
import { byteViewOf } from '../src/common/foundation/data-view.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';
import { isEnumerableDataPropertyDescriptor } from '../src/common/foundation/data-property-descriptor.ts';

export interface SoundscaperDesktopProjectLibraryPublicationExpectedProject {
	readonly projectRevision: number;
	readonly projectSha256: string;
}

export interface SoundscaperDesktopProjectLibraryPublicationBeginRequest {
	readonly publicationId: string;
	readonly expectedMetadataRevision: number;
	readonly expectedProject: Readonly<SoundscaperDesktopProjectLibraryPublicationExpectedProject> | null;
	readonly project: unknown;
	readonly bodies: readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[];
	readonly writeFence?: string;
	readonly expectedDocument?: unknown;
}

export interface SoundscaperDesktopProjectLibraryPublicationAdmission {
	readonly publicationId: string;
	readonly projectEntryId: string;
	readonly maximumChunkBytes: number;
	readonly bodyCount: number;
	readonly requiredBodyIndexes: readonly number[];
}

export interface SoundscaperDesktopAdmittedPublicationChunk {
	readonly byteLength: number;
}

export interface SoundscaperDesktopPublicationChunkSource {
	readonly byteLength: number;
	capture(): SoundscaperDesktopAdmittedPublicationChunk;
}

export type SoundscaperDesktopPublicationChunk = Uint8Array | SoundscaperDesktopAdmittedPublicationChunk;

export interface SoundscaperDesktopProjectLibraryPublicationChunkRequest<Chunk extends SoundscaperDesktopPublicationChunk = Uint8Array> {
	readonly publicationId: string;
	readonly bodyIndex: number;
	readonly offset: number;
	readonly bytes: Chunk;
}

export interface SoundscaperDesktopProjectLibraryPublicationChunkAcknowledgement {
	readonly bodyIndex: number;
	readonly nextOffset: number;
	readonly complete: boolean;
}

export interface SoundscaperDesktopProjectLibraryPublicationCompletionRequest {
	readonly publicationId: string;
}

export interface SoundscaperDesktopProjectWriteFenceCheckRequest {
	readonly projectId: string;
	readonly writeFence: string;
	readonly expectedDocument: unknown;
}

export interface SoundscaperDesktopExpectedProjectDocument {
	readonly document: ReturnType<typeof validateSoundscaperDesktopCurrentProject>;
	readonly serialized: string;
}

/** Main owns this exact parsed project and text for the lifetime of one upload. */
export class SoundscaperDesktopAdmittedPublicationProject {
	readonly #snapshot: ReturnType<typeof snapshotSoundscaperDesktopPublicationProject>;

	constructor(value: unknown) {
		this.#snapshot = snapshotSoundscaperDesktopPublicationProject(value);
		freezePublicationProject(this.#snapshot.project);
		Object.freeze(this);
	}

	get project() { return this.#snapshot.project; }

	static forProject(admitted: unknown, project: unknown) {
		if (!(admitted instanceof SoundscaperDesktopAdmittedPublicationProject) || admitted.#snapshot.project !== project) {
			throw new TypeError('Soundscaper desktop baseline publication changed its admitted project snapshot');
		}
		return admitted.#snapshot;
	}
}

export function snapshotSoundscaperDesktopPublicationProject(value: unknown) {
	const document = serializeScapeProjectDocument(value);
	return Object.freeze({ document, project: validateSoundscaperDesktopCurrentProject(parseScapeProjectDocument(document)) });
}

function freezePublicationProject(value: unknown): void {
	if (!isObjectValue(value)) return;
	// The decoder owns the detached tree. Expose binary leaves only through copies.
	if (Array.isArray(value)) {
		for (let index = 0; index < value.length; index += 1) freezePublicationChild(value, String(index), value[index]);
	} else {
		const record = value as Readonly<Record<string, unknown>>;
		for (const key of Object.keys(record)) freezePublicationChild(record, key, record[key]);
	}
	Object.freeze(value);
}

function freezePublicationChild(parent: object, key: string, value: unknown): void {
	if (value instanceof Uint8Array || value instanceof ArrayBuffer) definePublishedBinaryProperty(parent, key, value);
	else freezePublicationProject(value);
}

const BEGIN_FIELDS = ['publicationId', 'expectedMetadataRevision', 'expectedProject', 'project', 'bodies'] as const;
const FENCE_CHECK_FIELDS = ['projectId', 'writeFence', 'expectedDocument'] as const;
const FENCED_BEGIN_FIELDS = [...BEGIN_FIELDS, 'writeFence', 'expectedDocument'] as const;
const EXPECTED_FIELDS = ['projectRevision', 'projectSha256'] as const;
const ADMISSION_FIELDS = ['publicationId', 'projectEntryId', 'maximumChunkBytes', 'bodyCount', 'requiredBodyIndexes'] as const;
const CHUNK_FIELDS = ['publicationId', 'bodyIndex', 'offset', 'bytes'] as const;
const ACKNOWLEDGEMENT_FIELDS = ['bodyIndex', 'nextOffset', 'complete'] as const;
const COMPLETION_FIELDS = ['publicationId'] as const;
const PUBLICATION_ID = /^[a-f0-9]{48}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const MAXIMUM_BODY_DESCRIPTORS = 4_094;
const admittedPublicationChunks = new WeakMap<object, Uint8Array>();

export function validateSoundscaperDesktopProjectLibraryPublicationBeginRequest(
	value: unknown,
): Readonly<SoundscaperDesktopProjectLibraryPublicationBeginRequest> {
	return readPublicationBeginRequest(value, snapshotSoundscaperDesktopPublicationProject).request;
}

export function prepareSoundscaperDesktopProjectLibraryPublicationBeginRequest(value: unknown) {
	return readPublicationBeginRequest(value, project => new SoundscaperDesktopAdmittedPublicationProject(project));
}

function readPublicationBeginRequest<Snapshot extends Pick<ReturnType<typeof snapshotSoundscaperDesktopPublicationProject>, 'project'>>(
	value: unknown, capture: (project: unknown) => Snapshot,
) {
	const fenced = isObjectValue(value) && Object.hasOwn(value, 'writeFence');
	const record = snapshotClosedRecord(value, fenced ? FENCED_BEGIN_FIELDS : BEGIN_FIELDS,
		'Soundscaper desktop baseline publication begin');
	const projectSnapshot = capture(record.project);
	const { project } = projectSnapshot;
	const expectedProject = validateExpectedProject(record.expectedProject);
	let fence: { token: string; expectedDocument: SoundscaperDesktopExpectedProjectDocument } | undefined;
	if (fenced) {
		if (!expectedProject || typeof record.writeFence !== 'string'
			|| !PUBLICATION_ID.test(record.writeFence)) {
			throw new TypeError('Soundscaper desktop fenced publication requires a token and expected revision');
		}
		const expectedDocument = snapshotExpectedDocument(record.expectedDocument);
		if (String(expectedDocument.document.id) !== String(project.id)) {
			throw new TypeError('Soundscaper desktop fenced publication changed project identity');
		}
		fence = Object.freeze({ token: record.writeFence, expectedDocument });
	}
	const bodies = denseArray(
		record.bodies,
		'Soundscaper desktop baseline publication body descriptors',
		MAXIMUM_BODY_DESCRIPTORS,
	).map(validateSoundscaperDesktopProjectLibraryTransferBody);
	const request = Object.freeze({
		publicationId: publicationId(record.publicationId),
		expectedMetadataRevision: nonNegativeInteger(
			record.expectedMetadataRevision,
			'expected metadata revision',
		),
		expectedProject,
		project,
		bodies: Object.freeze(bodies),
		...(!!fence && { writeFence: fence.token, expectedDocument: fence.expectedDocument.document }),
	});
	return Object.freeze({ request, fence, projectSnapshot });
}

export function validateSoundscaperDesktopProjectWriteFenceCheckRequest(
	value: unknown,
): Readonly<SoundscaperDesktopProjectWriteFenceCheckRequest> {
	return prepareSoundscaperDesktopProjectWriteFenceCheckRequest(value).request;
}

export function prepareSoundscaperDesktopProjectWriteFenceCheckRequest(value: unknown): Readonly<{
	readonly request: Readonly<SoundscaperDesktopProjectWriteFenceCheckRequest>;
	readonly expectedDocument: SoundscaperDesktopExpectedProjectDocument;
}> {
	const record = snapshotClosedRecord(value, FENCE_CHECK_FIELDS, 'Soundscaper desktop write fence check');
	const projectId = validateSoundscaperDesktopProjectLibraryProjectId(record.projectId);
	if (typeof record.writeFence !== 'string' || !PUBLICATION_ID.test(record.writeFence)) {
		throw new TypeError('Soundscaper desktop write fence token is invalid');
	}
	const expectedDocument = snapshotExpectedDocument(record.expectedDocument);
	if (String(expectedDocument.document.id) !== projectId) {
		throw new TypeError('Soundscaper desktop write fence check changed project identity');
	}
	const request = Object.freeze({ projectId, writeFence: record.writeFence, expectedDocument: expectedDocument.document });
	return Object.freeze({ request, expectedDocument });
}

function snapshotExpectedDocument(value: unknown): SoundscaperDesktopExpectedProjectDocument {
	const { document, project } = snapshotSoundscaperDesktopPublicationProject(value);
	return Object.freeze({ document: project, serialized: document });
}

export function validateSoundscaperDesktopProjectLibraryPublicationAdmission(
	value: unknown,
	expectedBodyCount: number,
): Readonly<SoundscaperDesktopProjectLibraryPublicationAdmission> {
	const record = snapshotClosedRecord(value, ADMISSION_FIELDS, 'Soundscaper desktop baseline publication admission');
	const bodyCount = nonNegativeInteger(record.bodyCount, 'publication body count');
	if (bodyCount !== expectedBodyCount || bodyCount > MAXIMUM_BODY_DESCRIPTORS) {
		throw new Error('Soundscaper desktop baseline publication admission body count changed');
	}
	if (record.maximumChunkBytes !== MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES) {
		throw new Error('Soundscaper desktop baseline publication admission chunk bound changed');
	}
	const projectEntryId = record.projectEntryId;
	if (typeof projectEntryId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/u.test(projectEntryId)) {
		throw new TypeError('Soundscaper desktop baseline publication admission project entry id is invalid');
	}
	const requiredBodyIndexes = denseArray(record.requiredBodyIndexes,
		'Soundscaper desktop baseline required publication bodies', bodyCount).map((index) =>
		nonNegativeInteger(index, 'required body index'));
	if (requiredBodyIndexes.some((index, position) => index >= bodyCount
		|| position > 0 && index <= requiredBodyIndexes[position - 1]!)) {
		throw new Error('Soundscaper desktop baseline required publication body indexes changed');
	}
	return Object.freeze({
		publicationId: publicationId(record.publicationId),
		projectEntryId,
		maximumChunkBytes: MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES,
		bodyCount,
		requiredBodyIndexes: Object.freeze(requiredBodyIndexes),
	});
}

export function validateSoundscaperDesktopProjectLibraryPublicationChunkRequest(
	value: unknown,
): Readonly<SoundscaperDesktopProjectLibraryPublicationChunkRequest> {
	return readPublicationChunkRequest(value, bytes => bytes.slice());
}

/** Main may borrow the view only through its synchronous upload admission checks. */
export function prepareSoundscaperDesktopProjectLibraryPublicationChunkRequest(value: unknown) {
	return readPublicationChunkRequest(value, bytes => Object.freeze({
		byteLength: bytes.byteLength,
		capture(): SoundscaperDesktopAdmittedPublicationChunk {
			const snapshot = bytes.slice();
			const chunk = Object.freeze({ byteLength: snapshot.byteLength });
			admittedPublicationChunks.set(chunk, snapshot);
			return chunk;
		},
	}));
}

/** Resolve only the detached Main snapshot represented by the admitted chunk. */
export function resolveSoundscaperDesktopAdmittedPublicationChunk(value: unknown): Uint8Array | undefined {
	return isObjectValue(value) ? admittedPublicationChunks.get(value) : undefined;
}

function readPublicationChunkRequest<Chunk extends SoundscaperDesktopPublicationChunk>(
	value: unknown, capture: (bytes: Uint8Array) => Chunk,
): Readonly<SoundscaperDesktopProjectLibraryPublicationChunkRequest<Chunk>> {
	const record = snapshotClosedRecord(value, CHUNK_FIELDS, 'Soundscaper desktop baseline publication chunk');
	const bytes = binaryView(record.bytes);
	if (bytes.byteLength < 1
		|| bytes.byteLength > MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES) {
		throw new RangeError('Soundscaper desktop baseline publication chunk exceeds its byte limit');
	}
	return Object.freeze({
		publicationId: publicationId(record.publicationId),
		bodyIndex: nonNegativeInteger(record.bodyIndex, 'publication body index'),
		offset: nonNegativeInteger(record.offset, 'publication chunk offset'),
		bytes: capture(bytes),
	});
}

export function validateSoundscaperDesktopProjectLibraryPublicationChunkAcknowledgement(
	value: unknown,
	request: Readonly<SoundscaperDesktopProjectLibraryPublicationChunkRequest<SoundscaperDesktopPublicationChunk>>,
): Readonly<SoundscaperDesktopProjectLibraryPublicationChunkAcknowledgement> {
	const record = snapshotClosedRecord(
		value,
		ACKNOWLEDGEMENT_FIELDS,
		'Soundscaper desktop baseline publication chunk acknowledgement',
	);
	const expectedOffset = checkedAdd(request.offset, request.bytes.byteLength, 'publication offset');
	if (record.bodyIndex !== request.bodyIndex || record.nextOffset !== expectedOffset
		|| typeof record.complete !== 'boolean') {
		throw new Error('Soundscaper desktop baseline publication acknowledgement changed its sequential write');
	}
	return Object.freeze({
		bodyIndex: request.bodyIndex,
		nextOffset: expectedOffset,
		complete: record.complete,
	});
}

export function validateSoundscaperDesktopProjectLibraryPublicationCompletionRequest(
	value: unknown,
): Readonly<SoundscaperDesktopProjectLibraryPublicationCompletionRequest> {
	const record = snapshotClosedRecord(
		value,
		COMPLETION_FIELDS,
		'Soundscaper desktop baseline publication completion',
	);
	return Object.freeze({ publicationId: publicationId(record.publicationId) });
}

export function validateSoundscaperDesktopProjectLibraryPublicationResult(
	value: unknown,
	expectedProjectId: string,
): Readonly<SoundscaperDesktopProjectLibraryTransferBundle> {
	return validateSoundscaperDesktopProjectLibraryTransferBundle(value, expectedProjectId);
}

export function validateSoundscaperDesktopProjectLibraryPublicationAbortResult(
	value: unknown,
): boolean {
	if (typeof value !== 'boolean') {
		throw new TypeError('Soundscaper desktop baseline publication abort result must be a boolean');
	}
	return value;
}

function validateExpectedProject(
	value: unknown,
): Readonly<SoundscaperDesktopProjectLibraryPublicationExpectedProject> | null {
	if (value === null) return null;
	const record = snapshotClosedRecord(value, EXPECTED_FIELDS, 'Soundscaper desktop baseline expected project');
	if (typeof record.projectSha256 !== 'string' || !DIGEST.test(record.projectSha256)) {
		throw new TypeError('Soundscaper desktop baseline expected project digest is invalid');
	}
	return Object.freeze({
		projectRevision: nonNegativeInteger(record.projectRevision, 'expected project revision'),
		projectSha256: record.projectSha256,
	});
}

function publicationId(value: unknown): string {
	if (typeof value !== 'string' || !PUBLICATION_ID.test(value)) {
		throw new TypeError('Soundscaper desktop baseline publication id is invalid');
	}
	return value;
}

function binaryView(value: unknown): Uint8Array {
	if (value instanceof ArrayBuffer) return new Uint8Array(value);
	if (ArrayBuffer.isView(value)) {
		return byteViewOf(value);
	}
	throw new TypeError('Soundscaper desktop baseline publication chunk must be binary data');
}

function denseArray(value: unknown, name: string, maximum: number): readonly unknown[] {
	if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
		|| value.length > maximum) throw new TypeError(`${name} must be a bounded dense array`);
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

function snapshotClosedRecord<const Field extends string>(
	value: unknown,
	fields: readonly Field[],
	name: string,
): Readonly<Record<Field, unknown>> {
	if (!isNonArrayObject(value)) {
		throw new TypeError(`${name} must be a plain record`);
	}
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) {
		throw new TypeError(`${name} must be a plain record`);
	}
	const keys = Reflect.ownKeys(value);
	if (keys.length !== fields.length || keys.some(
		(key) => typeof key !== 'string' || !fields.includes(key as Field),
	)) throw new TypeError(`${name} has missing or unsupported fields`);
	const result = Object.create(null) as Record<Field, unknown>;
	for (const field of fields) {
		const descriptor = Object.getOwnPropertyDescriptor(value, field);
		if (!isEnumerableDataPropertyDescriptor(descriptor)) {
			throw new TypeError(`${name}.${field} must be an own enumerable data property`);
		}
		result[field] = descriptor.value;
	}
	return result;
}

function nonNegativeInteger(value: unknown, label: string): number {
	if (typeof value !== 'number' || !isSafeIntegerInRange(value, 0)) {
		throw new RangeError(`Soundscaper desktop baseline ${label} must be a non-negative safe integer`);
	}
	return value;
}

function checkedAdd(left: number, right: number, label: string): number {
	if (left > Number.MAX_SAFE_INTEGER - right) {
		throw new RangeError(`Soundscaper desktop baseline ${label} exceeds the safe integer range`);
	}
	return left + right;
}

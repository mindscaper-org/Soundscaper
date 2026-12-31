/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { soundscaperDesktopCatalogProjectName } from '../src/soundscaper/editor-project-copy-title.ts';

import { isStrictlyHigherProjectRevision } from '../src/common/editor/project-revision-cas.ts';
import {
	SOUNDSCAPER_DESKTOP_LIBRARY_PROJECT_SCHEMA_FAMILY,
	SOUNDSCAPER_DESKTOP_LIBRARY_PROJECT_SCHEMA_VERSION,
} from './soundscaper-project-library-contract.ts';
import {
	validateSoundscaperDesktopCurrentProject,
} from './soundscaper-project-library-current-project.ts';
import {
	SoundscaperDesktopAdmittedPublicationProject, snapshotSoundscaperDesktopPublicationProject,
	type SoundscaperDesktopPublicationChunk,
} from './soundscaper-project-library-publication-transport.ts';
import {
	freezeRelativeFileForSoundscaperDesktopLibraryBinding,
} from './soundscaper-project-library-media-binding.ts';
import {
	findSoundscaperDesktopLibraryProject,
	validateSoundscaperDesktopLibraryMetadata,
	type SoundscaperDesktopLibraryMedia,
	type SoundscaperDesktopLibraryMetadata,
} from './soundscaper-project-library-metadata.ts';
import { resolveSoundscaperDesktopProjectLibraryMetadata } from './soundscaper-project-library-metadata-reader.ts';
import {
	validateSoundscaperDesktopProjectLibraryLeaseToken,
	type SoundscaperDesktopProjectLibraryLease,
} from './soundscaper-project-library-persistence-codecs.ts';
import {
	createSoundscaperDesktopProjectLibraryTransferBodies,
	sameSoundscaperDesktopProjectLibraryTransferBody,
	validateSoundscaperDesktopProjectLibraryTransferBody,
	validateSoundscaperDesktopProjectLibraryTransferBundle,
	type SoundscaperDesktopProjectLibraryTransferBody,
	type SoundscaperDesktopProjectLibraryTransferBundle,
} from './soundscaper-project-library-transfer-contract.ts';
import { isNonArrayObject } from '../src/common/foundation/non-array-object.ts';
import { isSafeIntegerInRange } from '../src/common/foundation/safe-integer-range.ts';
import { stringOr } from '../src/common/foundation/scalar-admission.ts';
import { isEnumerableDataPropertyDescriptor, ownEnumerableDataDescriptor } from '../src/common/foundation/data-property-descriptor.ts';

export type SoundscaperDesktopProjectLibraryPublicationCheckpoint =
	| 'prepared'
	| 'materialized'
	| 'committed'
	| 'complete';

export type SoundscaperDesktopProjectLibraryPublicationRefusalCode =
	| 'compare-and-swap'
	| 'destination-presence'
	| 'revision-order'
	| 'write-fence';

export interface SoundscaperDesktopProjectLibraryPublicationBodyInput {
	readonly descriptor: Readonly<SoundscaperDesktopProjectLibraryTransferBody>;
	readonly chunks: AsyncIterable<SoundscaperDesktopPublicationChunk>;
}

export interface SoundscaperDesktopProjectLibraryExpectedProject {
	readonly projectRevision: number;
	readonly projectSha256: string;
}

export interface SoundscaperDesktopProjectLibraryPublicationRequest {
	readonly lease: SoundscaperDesktopProjectLibraryLease;
	readonly expectedMetadataRevision: number;
	readonly expectedProject: SoundscaperDesktopProjectLibraryExpectedProject | null;
	readonly project: unknown;
	readonly bodies: readonly SoundscaperDesktopProjectLibraryPublicationBodyInput[];
}

export interface SoundscaperDesktopProjectLibraryPlannedBody {
	readonly bodyId: string;
	readonly mediaRelativeFile: string;
	readonly descriptor: Readonly<SoundscaperDesktopProjectLibraryTransferBody>;
	readonly chunks: AsyncIterable<SoundscaperDesktopPublicationChunk>;
}

export interface SoundscaperDesktopProjectLibraryPublicationPlan {
	readonly lease: SoundscaperDesktopProjectLibraryLease;
	readonly expectedMetadataRevision: number;
	readonly expectedProject: Readonly<SoundscaperDesktopProjectLibraryExpectedProject> | null;
	readonly document: string;
	readonly entryId: string;
	readonly projectRelativeFile: string;
	readonly previousMetadata: Readonly<SoundscaperDesktopLibraryMetadata>;
	readonly nextMetadata: Readonly<SoundscaperDesktopLibraryMetadata>;
	readonly bundle: Readonly<SoundscaperDesktopProjectLibraryTransferBundle>;
	readonly bodies: readonly Readonly<SoundscaperDesktopProjectLibraryPlannedBody>[];
}

const plannedDocumentBytes = new WeakMap<Readonly<SoundscaperDesktopProjectLibraryPublicationPlan>, Uint8Array>();

/** Transfer the encoded document to staging once for this exact plan. */
export function takeSoundscaperDesktopPlannedDocumentBytes(
	plan: Readonly<SoundscaperDesktopProjectLibraryPublicationPlan>,
): Uint8Array | undefined {
	const bytes = plannedDocumentBytes.get(plan);
	plannedDocumentBytes.delete(plan);
	return bytes;
}

const REQUEST_FIELDS = [
	'lease', 'expectedMetadataRevision', 'expectedProject', 'project', 'bodies',
] as const;
const EXPECTED_FIELDS = ['projectRevision', 'projectSha256'] as const;
const BODY_INPUT_FIELDS = ['descriptor', 'chunks'] as const;
const MAXIMUM_BODIES = 4_094;
const DIGEST = /^[a-f0-9]{64}$/u;
const REFUSAL_CODES = ['compare-and-swap', 'destination-presence', 'revision-order', 'write-fence'] as const;
const REFUSAL_MARKER_PREFIX = '[soundscaper-v1-project-library-publication-refusal:';
const REFUSAL_MARKER = /\[soundscaper-v1-project-library-publication-refusal:([a-z-]+)\]/u;

/**
 * An outcome main arbitrates between contending writers rather than a defect.
 * The code is carried both as a typed property and as a marker inside the
 * message, because a renderer receives only the message text of a refusal main
 * raised across IPC.
 */
export class SoundscaperDesktopProjectLibraryPublicationRefusal extends Error {
	readonly code: SoundscaperDesktopProjectLibraryPublicationRefusalCode;

	constructor(code: SoundscaperDesktopProjectLibraryPublicationRefusalCode, message: string) {
		super(`${message} ${REFUSAL_MARKER_PREFIX}${code}]`);
		this.name = 'SoundscaperDesktopProjectLibraryPublicationRefusal';
		this.code = code;
	}
}

export function soundscaperDesktopProjectLibraryPublicationRefusalCode(
	error: unknown,
): SoundscaperDesktopProjectLibraryPublicationRefusalCode | null {
	if (error instanceof SoundscaperDesktopProjectLibraryPublicationRefusal) return error.code;
	const message = error instanceof Error ? error.message : stringOr(error, '');
	const code = REFUSAL_MARKER.exec(message)?.[1];
	return REFUSAL_CODES.some((candidate) => candidate === code)
		? code as SoundscaperDesktopProjectLibraryPublicationRefusalCode
		: null;
}

export function planSoundscaperDesktopProjectLibraryPublication(
	value: unknown,
	currentMetadataValue: unknown,
	newEntryId: string,
	now: number,
	retainedMediaValue: unknown,
	admittedProject?: SoundscaperDesktopAdmittedPublicationProject,
): Readonly<SoundscaperDesktopProjectLibraryPublicationPlan> {
	const request = snapshotClosedRecord(value, REQUEST_FIELDS, 'Soundscaper desktop baseline publication');
	const lease = validateSoundscaperDesktopProjectLibraryLeaseToken(
		request.lease as SoundscaperDesktopProjectLibraryLease,
	);
	const expectedMetadataRevision = nonNegativeInteger(
		request.expectedMetadataRevision,
		'expected metadata revision',
	);
	const expectedProject = normalizeExpectedProject(request.expectedProject);
	if (admittedProject === undefined) validateSoundscaperDesktopCurrentProject(request.project);
	const { project, document } = admittedProject === undefined
		? snapshotSoundscaperDesktopPublicationProject(request.project)
		: SoundscaperDesktopAdmittedPublicationProject.forProject(admittedProject, request.project);
	const bodyInputs = denseArray(request.bodies, 'Soundscaper desktop baseline publication bodies', MAXIMUM_BODIES)
		.map(normalizeBodyInput);
	const currentMetadata = resolveSoundscaperDesktopProjectLibraryMetadata(currentMetadataValue)
		?? validateSoundscaperDesktopLibraryMetadata(currentMetadataValue);
	// Retention can return this exact immutable array when every catalog body still has live ownership.
	const retainedMedia = retainedMediaValue === currentMetadata.media ? currentMetadata.media
		: validateSoundscaperDesktopLibraryMetadata({ ...currentMetadata, media: retainedMediaValue }).media;
	if (retainedMedia !== currentMetadata.media) {
		const currentMediaById = new Map(currentMetadata.media.map((row) => [row.id, row]));
		if (retainedMedia.some((candidate) => !sameMedia(currentMediaById.get(candidate.id), candidate))) {
			throw new Error('Soundscaper desktop baseline retained media is outside current metadata');
		}
	}
	if (currentMetadata.revision !== expectedMetadataRevision) {
		throw new SoundscaperDesktopProjectLibraryPublicationRefusal(
			'compare-and-swap',
			'Soundscaper desktop baseline metadata revision failed compare-and-swap',
		);
	}
	const projectId = String(project.id);
	const current = findSoundscaperDesktopLibraryProject(currentMetadata, projectId);
	if (expectedProject === null) {
		if (current !== undefined) {
			throw new SoundscaperDesktopProjectLibraryPublicationRefusal(
				'destination-presence',
				'Soundscaper desktop baseline expected an absent project',
			);
		}
	} else {
		if (current === undefined || current.projectRevision !== expectedProject.projectRevision
			|| current.sha256 !== expectedProject.projectSha256) {
			throw new SoundscaperDesktopProjectLibraryPublicationRefusal(
				'compare-and-swap',
				'Soundscaper desktop baseline expected project failed compare-and-swap',
			);
		}
		if (!isStrictlyHigherProjectRevision(project.revision, expectedProject.projectRevision)) {
			throw new SoundscaperDesktopProjectLibraryPublicationRefusal(
				'revision-order',
				'Soundscaper desktop baseline publication requires a strictly higher project revision',
			);
		}
	}
	const projectBytes = new TextEncoder().encode(document);
	const projectSha256 = createHash('sha256').update(projectBytes).digest('hex');
	const expectedBodies = createSoundscaperDesktopProjectLibraryTransferBodies(project, projectSha256);
	if (bodyInputs.length !== expectedBodies.length || bodyInputs.some(({ descriptor }, index) => (
		!sameSoundscaperDesktopProjectLibraryTransferBody(descriptor, expectedBodies[index]!)
	))) throw new Error('Soundscaper desktop baseline publication requires content-addressed freeze bodies');
	const entryId = current?.id ?? newEntryId;
	const projectRelativeFile = `${entryId}/${project.revision}-${projectSha256}.json`;
	const projectRow = {
		id: entryId,
		projectId,
		name: soundscaperDesktopCatalogProjectName(project.title),
		metadataFile: projectRelativeFile,
		preferredProduct: 'soundscaper' as const,
		updatedAtMs: nonNegativeInteger(now, 'publication time'),
		schemaFamily: SOUNDSCAPER_DESKTOP_LIBRARY_PROJECT_SCHEMA_FAMILY,
		schemaVersion: SOUNDSCAPER_DESKTOP_LIBRARY_PROJECT_SCHEMA_VERSION,
		projectRevision: Number(project.revision),
		byteLength: projectBytes.byteLength,
		sha256: projectSha256,
	};
	const bodies = Object.freeze(bodyInputs.map(({ descriptor, chunks }) => Object.freeze({
		bodyId: descriptor.bindingId,
		mediaRelativeFile: freezeRelativeFileForSoundscaperDesktopLibraryBinding(descriptor.bindingId),
		descriptor,
		chunks,
	})));
	const mediaById = new Map(retainedMedia.map((row) => [row.id, row]));
	for (const { descriptor } of bodies) {
		const candidate = {
			id: descriptor.bindingId,
			relativeFile: freezeRelativeFileForSoundscaperDesktopLibraryBinding(descriptor.bindingId),
			category: 'audio-freeze' as const,
			byteLength: descriptor.byteLength,
			sha256: descriptor.sha256,
		};
		const prior = mediaById.get(candidate.id);
		if (prior && !sameMedia(prior, candidate)) {
			throw new Error('Soundscaper desktop baseline freeze metadata binding conflicts with existing inventory');
		}
		if (!prior) mediaById.set(candidate.id, candidate);
	}
	const nextMetadata = validateSoundscaperDesktopLibraryMetadata({
		schemaVersion: 1,
		revision: increment(expectedMetadataRevision, 'metadata revision'),
		projects: [...currentMetadata.projects.filter((candidate) => candidate.projectId !== projectId), projectRow],
		media: [...mediaById.values()],
	});
	const bundle = validateSoundscaperDesktopProjectLibraryTransferBundle({
		metadataRevision: nextMetadata.revision,
		project: projectRow,
		document,
		bodies: bodies.map(({ descriptor }) => descriptor),
	}, projectId);
	const plan = Object.freeze({
		lease,
		expectedMetadataRevision,
		expectedProject,
		document,
		entryId,
		projectRelativeFile,
		previousMetadata: currentMetadata,
		nextMetadata,
		bundle,
		bodies,
	});
	plannedDocumentBytes.set(plan, projectBytes);
	return plan;
}

function sameMedia(
	left: Readonly<SoundscaperDesktopLibraryMedia> | undefined,
	right: Readonly<SoundscaperDesktopLibraryMedia>,
) {
	return left?.id === right.id && left.relativeFile === right.relativeFile
		&& left.category === right.category && left.byteLength === right.byteLength && left.sha256 === right.sha256;
}

function normalizeExpectedProject(
	value: unknown,
): Readonly<SoundscaperDesktopProjectLibraryExpectedProject> | null {
	if (value === null) return null;
	const record = snapshotClosedRecord(value, EXPECTED_FIELDS, 'Soundscaper desktop baseline expected project');
	return Object.freeze({
		projectRevision: nonNegativeInteger(record.projectRevision, 'expected project revision'),
		projectSha256: digest(record.projectSha256, 'expected project'),
	});
}

function normalizeBodyInput(value: unknown): SoundscaperDesktopProjectLibraryPublicationBodyInput {
	const record = snapshotClosedRecord(value, BODY_INPUT_FIELDS, 'Soundscaper desktop baseline publication body');
	const descriptor = validateSoundscaperDesktopProjectLibraryTransferBody(record.descriptor);
	const chunks = record.chunks;
	if (!chunks || (typeof chunks !== 'object' && typeof chunks !== 'function')
		|| typeof (chunks as AsyncIterable<SoundscaperDesktopPublicationChunk>)[Symbol.asyncIterator] !== 'function') {
		throw new TypeError('Soundscaper desktop baseline publication body requires an async byte stream');
	}
	return Object.freeze({ descriptor, chunks: chunks as AsyncIterable<SoundscaperDesktopPublicationChunk> });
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

function digest(value: unknown, label: string) {
	if (typeof value !== 'string' || !DIGEST.test(value)) {
		throw new TypeError(`Soundscaper desktop baseline ${label} digest is invalid`);
	}
	return value;
}

function nonNegativeInteger(value: unknown, label: string) {
	if (typeof value !== 'number' || !isSafeIntegerInRange(value, 0)) {
		throw new RangeError(`Soundscaper desktop baseline ${label} must be a non-negative safe integer`);
	}
	return value;
}

function increment(value: number, label: string) {
	if (value === Number.MAX_SAFE_INTEGER) throw new RangeError(`Soundscaper desktop baseline ${label} cannot advance`);
	return value + 1;
}

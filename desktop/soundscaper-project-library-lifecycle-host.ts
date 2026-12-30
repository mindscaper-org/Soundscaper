/* SPDX-License-Identifier: AGPL-3.0-only */

import { createProjectCopyDocument } from '../src/common/editor/storage/project-copy-document.ts';
import { parseScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';

import {
	SoundscaperDesktopProjectLibraryCatalog,
} from './soundscaper-project-library-catalog.ts';
import { resolveSoundscaperDesktopProjectLibraryDocument } from './soundscaper-project-library-immutable-files.ts';
import {
	validateSoundscaperDesktopCurrentProject,
} from './soundscaper-project-library-current-project.ts';
import {
	validateSoundscaperDesktopProjectLibraryDeleteRequest,
	validateSoundscaperDesktopProjectLibraryDeleteResult,
	validateSoundscaperDesktopProjectLibraryDuplicateReadRequest,
	validateSoundscaperDesktopProjectLibraryDuplicateRequest,
	type SoundscaperDesktopProjectLibraryCatalogSnapshot,
	type SoundscaperDesktopProjectLibraryDeleteResult,
	type SoundscaperDesktopProjectLibraryDuplicateRequest,
	type SoundscaperDesktopProjectLibraryExpectedProject,
} from './soundscaper-project-library-lifecycle-contract.ts';
import { resolveSoundscaperDesktopManagedBodyDescriptors } from './soundscaper-project-library-managed-bodies.ts';
import { resolveSoundscaperDesktopProjectLibraryMetadata } from './soundscaper-project-library-metadata-reader.ts';
import {
	findSoundscaperDesktopLibraryProject,
	type SoundscaperDesktopLibraryMetadata,
	type SoundscaperDesktopLibraryProject,
} from './soundscaper-project-library-metadata.ts';
import {
	SoundscaperDesktopProjectLibraryPublicationHost,
} from './soundscaper-project-library-publication-host.ts';
import { SoundscaperDesktopAdmittedPublicationProject } from './soundscaper-project-library-publication-transport.ts';
import {
	validateSoundscaperDesktopProjectLibraryLeaseToken,
	type SoundscaperDesktopProjectLibraryLease,
} from './soundscaper-project-library-persistence-codecs.ts';
import {
	createSoundscaperDesktopProjectLibraryContentAddressedBodies,
	MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES,
	sameSoundscaperDesktopProjectLibraryTransferBody,
	validateSoundscaperDesktopProjectLibraryHostBundle,
	type SoundscaperDesktopProjectLibraryTransferBody,
	type SoundscaperDesktopProjectLibraryTransferBundle,
} from './soundscaper-project-library-transfer-contract.ts';
import type { SoundscaperDesktopProjectLibraryTransferSession } from './soundscaper-project-library-transfer-service.ts';
import { isNonArrayObject } from '../src/common/foundation/non-array-object.ts';
import { isEnumerableDataPropertyDescriptor } from '../src/common/foundation/data-property-descriptor.ts';

const CREATE_FIELDS = ['catalog', 'host', 'lease'] as const;

interface DuplicateReceipt {
	readonly operationId: string;
	readonly copyProjectId: string;
	readonly entryId: string;
}

// The main session owns its abort signal. Each live session retains only its latest admitted duplicate plan.
const duplicateReceipts = new WeakMap<AbortSignal, DuplicateReceipt>();

export function readSoundscaperDesktopSessionBundle(
	value: unknown,
	signal: AbortSignal,
	transfer: SoundscaperDesktopProjectLibraryTransferSession,
): Promise<Readonly<SoundscaperDesktopProjectLibraryTransferBundle> | null> {
	if (typeof value === 'string') return transfer.readProjectBundle(value, signal);
	const request = validateSoundscaperDesktopProjectLibraryDuplicateReadRequest(value);
	return transfer.readProjectBundle(request.projectId, signal).then(bundle => {
		if (bundle === null) return null;
		const receipt = duplicateReceipts.get(signal);
		if (receipt?.operationId !== request.duplicateOperationId || receipt.copyProjectId !== request.projectId
			|| receipt.entryId !== bundle.project.id) {
			throw new Error('The duplicate recovery destination contains another V21 project or has no receipt for this operation.');
		}
		return bundle;
	});
}

interface CreateOptions {
	readonly catalog: SoundscaperDesktopProjectLibraryCatalog;
	readonly host: SoundscaperDesktopProjectLibraryPublicationHost;
	readonly lease: SoundscaperDesktopProjectLibraryLease;
}

/** Main-only exact catalog/delete/duplicate authority for the selected baseline owner. */
export class SoundscaperDesktopProjectLibraryLifecycleHost {
	readonly #catalog: SoundscaperDesktopProjectLibraryCatalog;
	readonly #host: SoundscaperDesktopProjectLibraryPublicationHost;
	#lease: SoundscaperDesktopProjectLibraryLease;
	#catalogSnapshot: {
		readonly metadata: Readonly<SoundscaperDesktopLibraryMetadata>;
		readonly snapshot: Readonly<SoundscaperDesktopProjectLibraryCatalogSnapshot>;
	} | undefined;

	private constructor(options: CreateOptions) {
		this.#catalog = options.catalog;
		this.#host = options.host;
		this.#lease = options.lease;
	}

	static create(value: unknown): SoundscaperDesktopProjectLibraryLifecycleHost {
		const options = closedRecord(value, CREATE_FIELDS, 'Soundscaper desktop baseline lifecycle host');
		if (!(options.catalog instanceof SoundscaperDesktopProjectLibraryCatalog)
			|| !(options.host instanceof SoundscaperDesktopProjectLibraryPublicationHost)) {
			throw new TypeError('Soundscaper desktop baseline lifecycle requires exact main catalog and publication owners');
		}
		const lease = validateSoundscaperDesktopProjectLibraryLeaseToken(
			options.lease as SoundscaperDesktopProjectLibraryLease,
		);
		return Object.freeze(new SoundscaperDesktopProjectLibraryLifecycleHost({
			catalog: options.catalog,
			host: options.host,
			lease,
		})) as SoundscaperDesktopProjectLibraryLifecycleHost;
	}

	updateLease(value: unknown): void {
		const next = validateSoundscaperDesktopProjectLibraryLeaseToken(
			value as SoundscaperDesktopProjectLibraryLease,
		);
		if (next.leaseId !== this.#lease.leaseId || next.fencingToken !== this.#lease.fencingToken
			|| JSON.stringify(next.owner) !== JSON.stringify(this.#lease.owner)
			|| next.acquiredAtMs !== this.#lease.acquiredAtMs || next.expiresAtMs < this.#lease.expiresAtMs) {
			throw new Error('Soundscaper desktop baseline lifecycle lease renewal changed its main-owned fence');
		}
		this.#lease = next;
	}

	listProjects(): Readonly<SoundscaperDesktopProjectLibraryCatalogSnapshot> {
		const metadata = this.#catalog.readMetadata();
		if (this.#catalogSnapshot?.metadata === metadata) return this.#catalogSnapshot.snapshot;
		const projects = [...metadata.projects].sort((left, right) => (
			right.updatedAtMs - left.updatedAtMs || left.projectId.localeCompare(right.projectId)
		)).map((project) => Object.freeze({
			schemaFamily: project.schemaFamily,
			schemaVersion: project.schemaVersion,
			id: project.projectId,
			title: project.name,
			revision: project.projectRevision,
			updatedAt: new Date(project.updatedAtMs).toISOString(),
		}));
		const snapshot = Object.freeze({
			metadataRevision: metadata.revision,
			projects: Object.freeze(projects),
		});
		this.#catalogSnapshot = { metadata, snapshot };
		return snapshot;
	}

	async deleteProject(value: unknown): Promise<Readonly<SoundscaperDesktopProjectLibraryDeleteResult>> {
		const request = validateSoundscaperDesktopProjectLibraryDeleteRequest(value);
		const metadata = this.#catalog.readMetadata();
		assertMetadataRevision(metadata, request.expectedMetadataRevision);
		const current = exactProject(metadata, request.projectId);
		assertExpectedProject(current, request.expectedProject, 'delete');
		const projects = metadata.projects.filter(({ projectId }) => projectId !== request.projectId);
		const published = this.#catalog.publishMetadata({
			expectedRevision: request.expectedMetadataRevision,
			lease: this.#lease,
			metadata: {
				schemaVersion: 1,
				revision: increment(request.expectedMetadataRevision, 'metadata revision'),
				projects,
				media: this.#host.currentMedia(metadata, request.projectId),
			},
		});
		const result = validateSoundscaperDesktopProjectLibraryDeleteResult({
			projectId: request.projectId,
			metadataRevision: published.revision,
			deleted: true,
		});
		await this.#host.reclaimStorage().catch(() => undefined);
		return result;
	}

	async duplicateProject(
		value: unknown,
		signal: AbortSignal,
	): Promise<Readonly<SoundscaperDesktopProjectLibraryTransferBundle>> {
		const request = validateSoundscaperDesktopProjectLibraryDuplicateRequest(value);
		throwIfAborted(signal);
		const metadata = this.#catalog.readMetadata();
		assertMetadataRevision(metadata, request.expectedMetadataRevision);
		const sourceRow = exactProject(metadata, request.sourceProjectId);
		assertExpectedProject(sourceRow, request.expectedSource, 'duplication source');
		if (findSoundscaperDesktopLibraryProject(metadata, request.copyProjectId)) {
			throw new Error('Soundscaper desktop baseline project duplication destination already exists');
		}
		const sourceValue = await this.#host.readProjectBundle(request.sourceProjectId, signal);
		throwIfAborted(signal);
		if (sourceValue === null) throw new Error('Soundscaper desktop baseline project duplication source is unavailable');
		const source = validateSoundscaperDesktopProjectLibraryHostBundle(
			sourceValue,
			request.sourceProjectId,
			resolveSoundscaperDesktopProjectLibraryDocument,
			resolveSoundscaperDesktopProjectLibraryMetadata,
			resolveSoundscaperDesktopManagedBodyDescriptors,
		);
		if (source.metadataRevision !== request.expectedMetadataRevision
			|| source.project.projectRevision !== request.expectedSource.projectRevision
			|| source.project.sha256 !== request.expectedSource.projectSha256) {
			throw new Error('Soundscaper desktop baseline project duplication source changed before publication');
		}
		const admittedProject = new SoundscaperDesktopAdmittedPublicationProject(duplicateProjectDocument(source.document, request));
		const project = admittedProject.project;
		const bodies = createSoundscaperDesktopProjectLibraryContentAddressedBodies(project);
		const sourceBodies = matchSourceBodies(source.bodies, bodies);
		throwIfAborted(signal);
		const reused = new Set<number>();
		const publicationBodies = bodies.map((descriptor, index) => {
			const original = sourceBodies[index]!;
			if (sameSoundscaperDesktopProjectLibraryTransferBody(original, descriptor)) {
				this.#host.assertPublishedBody(original);
				reused.add(index);
			}
			return { descriptor, chunks: this.#bodyChunks(original, signal) };
		});
		return this.#host.publish({
			lease: this.#lease,
			expectedMetadataRevision: request.expectedMetadataRevision,
			expectedProject: null,
			project,
			bodies: publicationBodies,
		}, signal, undefined, reused, {
			admittedProject,
			onProjectEntryId: entryId => {
				duplicateReceipts.set(signal, { operationId: request.duplicateOperationId, copyProjectId: request.copyProjectId, entryId });
			},
		});
	}

	async *#bodyChunks(
		body: Readonly<SoundscaperDesktopProjectLibraryTransferBody>,
		signal?: AbortSignal,
	): AsyncGenerator<Uint8Array> {
		for (let offset = 0; offset < body.byteLength; offset += MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES) {
			throwIfAborted(signal);
			const length = Math.min(MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES, body.byteLength - offset);
			yield await this.#host.readBodyChunk(body, { offset, length, ...(!!signal && { signal }) });
		}
	}
}

function duplicateProjectDocument(
	document: string,
	request: Readonly<SoundscaperDesktopProjectLibraryDuplicateRequest>,
) {
	const source = validateSoundscaperDesktopCurrentProject(parseScapeProjectDocument(document));
	return createProjectCopyDocument(source, {
		id: request.copyProjectId, title: request.title, timestamp: request.timestamp,
	});
}

function matchSourceBodies(
	source: readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[],
	destination: readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[],
): readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[] {
	const byContent = new Map<string, Readonly<SoundscaperDesktopProjectLibraryTransferBody> | null>();
	for (const body of source) {
		const key = bodyContentKey(body);
		byContent.set(key, byContent.has(key) ? null : body);
	}
	return destination.map((body) => {
		const candidate = byContent.get(bodyContentKey(body));
		if (!candidate) {
			throw new Error('Soundscaper desktop baseline duplication source body ownership is incomplete or ambiguous');
		}
		return candidate;
	});
}

function bodyContentKey(body: Readonly<SoundscaperDesktopProjectLibraryTransferBody>): string {
	return JSON.stringify([body.kind, body.encoding, body.sourceId, body.storageKey, body.mimeType, body.byteLength, body.sha256]);
}

function exactProject(
	metadata: Readonly<SoundscaperDesktopLibraryMetadata>,
	projectId: string,
): Readonly<SoundscaperDesktopLibraryProject> {
	const project = findSoundscaperDesktopLibraryProject(metadata, projectId);
	if (!project) throw new Error('Soundscaper desktop baseline current catalog project is unavailable');
	return project;
}

function assertExpectedProject(
	project: Readonly<SoundscaperDesktopLibraryProject>,
	expected: Readonly<SoundscaperDesktopProjectLibraryExpectedProject>,
	label: string,
): void {
	if (project.projectRevision !== expected.projectRevision || project.sha256 !== expected.projectSha256) {
		throw new Error(`Soundscaper desktop baseline ${label} failed its exact project compare-and-swap`);
	}
}

function assertMetadataRevision(
	metadata: Readonly<SoundscaperDesktopLibraryMetadata>,
	expected: number,
): void {
	if (metadata.revision !== expected) {
		throw new Error('Soundscaper desktop baseline metadata revision failed compare-and-swap');
	}
}

function closedRecord<const Field extends string>(value: unknown, fields: readonly Field[], name: string) {
	if (!isNonArrayObject(value)
		|| (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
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

function increment(value: number, label: string): number {
	if (value === Number.MAX_SAFE_INTEGER) throw new RangeError(`Soundscaper desktop baseline ${label} cannot advance`);
	return value + 1;
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal !== undefined && !(signal instanceof AbortSignal)) {
		throw new TypeError('Soundscaper desktop baseline lifecycle signal is invalid');
	}
	signal?.throwIfAborted();
}

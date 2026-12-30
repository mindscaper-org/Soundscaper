/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	createSoundscaperDesktopProjectLibraryHandshake,
	validateSoundscaperDesktopProjectLibraryHandshake,
	type SoundscaperDesktopProjectLibraryHandshake,
} from './soundscaper-project-library-contract.ts';
import { resolveSoundscaperDesktopProjectLibraryDocument } from './soundscaper-project-library-immutable-files.ts';
import { resolveSoundscaperDesktopManagedBodyDescriptors } from './soundscaper-project-library-managed-bodies.ts';
import { resolveSoundscaperDesktopProjectLibraryMetadata } from './soundscaper-project-library-metadata-reader.ts';
import { SoundscaperDesktopProjectLibraryPublicationHost } from './soundscaper-project-library-publication-host.ts';
import {
	assertSoundscaperDesktopProjectLibraryBodyChunk,
	sameSoundscaperDesktopProjectLibraryTransferBody,
	validateSoundscaperDesktopProjectLibraryBodyChunk,
	validateSoundscaperDesktopProjectLibraryBodyReadRequest,
	validateSoundscaperDesktopProjectLibraryHostBundle,
	validateSoundscaperDesktopProjectLibraryProjectId,
	type SoundscaperDesktopProjectLibraryTransferBody,
	type SoundscaperDesktopProjectLibraryTransferBundle,
} from './soundscaper-project-library-transfer-contract.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';
import { isNonArrayObject } from '../src/common/foundation/non-array-object.ts';
import { isEnumerableDataPropertyDescriptor } from '../src/common/foundation/data-property-descriptor.ts';

const CREATE_FIELDS = ['host'] as const;
const NATIVE_BUNDLE_FIELDS = ['metadata', 'document', 'bodies'] as const;
const MAXIMUM_ACTIVE_READS = 4;
const MAXIMUM_CACHED_PROJECTS = 16;
const EMPTY_BODY_DESCRIPTORS = Object.freeze([]);

export interface SoundscaperDesktopProjectLibraryTransferHost {
	readProjectBundle(projectId: string, signal?: AbortSignal): Promise<unknown>;
	readBodyChunk(
		body: Readonly<SoundscaperDesktopProjectLibraryTransferBody>,
		options: Readonly<{ offset: number; length: number; signal?: AbortSignal }>,
	): Promise<unknown>;
}

export interface SoundscaperDesktopProjectLibraryTransferSession {
	readProjectBundle(
		projectId: string,
		signal?: AbortSignal,
	): Promise<Readonly<SoundscaperDesktopProjectLibraryTransferBundle> | null>;
	readBodyChunk(value: unknown, ownerSignal?: AbortSignal): Promise<Uint8Array>;
}

interface TransferIdentity {
	readonly metadataRevision: number;
	readonly projectRevision: number;
	readonly projectSha256: string;
}

interface TransferSnapshot extends TransferIdentity {
	readonly bodies: ReadonlyMap<string, Readonly<SoundscaperDesktopProjectLibraryTransferBody>>;
}

interface TransferBundle {
	readonly bundle: Readonly<SoundscaperDesktopProjectLibraryTransferBundle>;
	readonly snapshot: TransferSnapshot;
}

interface BundleEvidence {
	readonly metadata: object;
	readonly document: object;
	readonly bodies: readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[];
}

interface VerifiedBundle {
	readonly evidence: BundleEvidence;
	readonly transfer: TransferBundle;
}

interface BundleRead {
	readonly requested: TransferIdentity | undefined;
	readonly signal: AbortSignal | undefined;
	result?: Promise<TransferBundle | null>;
}

/** Dormant main-owned, pathless, read-only preservation service for desktop baseline. */
export class SoundscaperDesktopProjectLibraryTransferService {
	readonly localHandshake: Readonly<SoundscaperDesktopProjectLibraryHandshake>;
	readonly #hostValue: unknown;
	readonly #verifiedBundles = new WeakMap<object, VerifiedBundle>();

	private constructor(host: unknown) {
		this.#hostValue = host;
		this.localHandshake = createSoundscaperDesktopProjectLibraryHandshake();
	}

	static create(value: unknown): SoundscaperDesktopProjectLibraryTransferService {
		const options = snapshotClosedRecord(value, CREATE_FIELDS, 'Soundscaper desktop baseline transfer service options');
		return Object.freeze(
			new SoundscaperDesktopProjectLibraryTransferService(options.host),
		) as SoundscaperDesktopProjectLibraryTransferService;
	}

	openSession(value: unknown): SoundscaperDesktopProjectLibraryTransferSession {
		validateSoundscaperDesktopProjectLibraryHandshake(value);
		const host = validateHost(this.#hostValue);
		// The native host's private reader allocates a fresh buffer for every range.
		const ownedBodyReader = SoundscaperDesktopProjectLibraryPublicationHost.ownedBodyReader(host);
		const readBodyChunk: SoundscaperDesktopProjectLibraryTransferHost['readBodyChunk'] =
			ownedBodyReader ?? ((body, options) => host.readBodyChunk(body, options));
		let activeReads = 0;
		const snapshots = new Map<string, TransferSnapshot>();
		const latestReads = new Map<string, BundleRead>();
		const loadBundle = async (projectId: string, read: BundleRead): Promise<TransferBundle | null> => {
			const { signal } = read;
			try {
				const value = await host.readProjectBundle(projectId, signal);
				throwIfAborted(signal);
				if (value === null) {
					if (latestReads.get(projectId) === read) snapshots.delete(projectId);
					return null;
				}
				const transfer = validateTransferBundle(value, projectId, ownedBodyReader ? this.#verifiedBundles : undefined);
				if (latestReads.get(projectId) === read) {
					snapshots.delete(projectId);
					snapshots.set(projectId, transfer.snapshot);
					const oldest = snapshots.keys().next().value;
					if (snapshots.size > MAXIMUM_CACHED_PROJECTS && oldest !== undefined) snapshots.delete(oldest);
				}
				return transfer;
			} finally {
				if (latestReads.get(projectId) === read) latestReads.delete(projectId);
			}
		};
		const readBundle = async (
			projectIdValue: string,
			signal?: AbortSignal,
			requested?: TransferIdentity,
		): Promise<TransferBundle | null> => {
			throwIfAborted(signal);
			const projectId = validateSoundscaperDesktopProjectLibraryProjectId(projectIdValue);
			const active = latestReads.get(projectId);
			if (requested && active?.requested && active.result && active.signal === signal
				&& sameSnapshot(active.requested, requested)) return active.result;
			// Explicit bundle reads establish new authority, even while a range lookup is pending.
			const read: BundleRead = { requested, signal };
			latestReads.set(projectId, read);
			read.result = loadBundle(projectId, read);
			return read.result;
		};
		return Object.freeze({
			async readProjectBundle(projectId: string, signal?: AbortSignal) {
				return (await readBundle(projectId, signal))?.bundle ?? null;
			},
			async readBodyChunk(value: unknown, ownerSignal?: AbortSignal): Promise<Uint8Array> {
				const request = validateSoundscaperDesktopProjectLibraryBodyReadRequest(
					value,
					{ allowSignal: ownerSignal === undefined },
				);
				const signal = ownerSignal ?? request.signal;
				throwIfAborted(signal);
				if (activeReads >= MAXIMUM_ACTIVE_READS) {
					throw new RangeError('Soundscaper desktop baseline body read capacity is exhausted');
				}
				activeReads += 1;
				try {
					const cached = snapshots.get(request.projectId);
					const current = cached && sameSnapshot(cached, request)
						? cached
						: (await readBundle(request.projectId, signal, request))?.snapshot;
					if (!current || !sameSnapshot(current, request)) {
						throw new Error('Soundscaper desktop baseline project snapshot changed before body transfer');
					}
					const currentBody = current.bodies.get(request.body.bindingId);
					if (!currentBody || !sameSoundscaperDesktopProjectLibraryTransferBody(currentBody, request.body)) {
						throw new Error('Soundscaper desktop baseline body descriptor changed before transfer');
					}
					throwIfAborted(signal);
					const bytes = await readBodyChunk(currentBody, {
						offset: request.offset,
						length: request.length,
						...(signal !== undefined && { signal }),
					});
					throwIfAborted(signal);
					if (ownedBodyReader) {
						assertSoundscaperDesktopProjectLibraryBodyChunk(bytes, request.length);
						return bytes;
					}
					return validateSoundscaperDesktopProjectLibraryBodyChunk(bytes, request.length);
				} finally {
					activeReads -= 1;
				}
			},
		});
	}
}

function validateTransferBundle(value: unknown, projectId: string, verifiedBundles?: WeakMap<object, VerifiedBundle>): TransferBundle {
	const evidence = verifiedBundles && readBundleEvidence(value);
	if (evidence) {
		const previous = verifiedBundles?.get(evidence.document);
		if (previous?.evidence.metadata === evidence.metadata && previous.transfer.bundle.project.projectId === projectId
			&& (previous.evidence.bodies === evidence.bodies || (previous.evidence.bodies.length === evidence.bodies.length
				&& previous.evidence.bodies.every((body, index) => body === evidence.bodies[index])))) return previous.transfer;
	}
	const bundle = validateSoundscaperDesktopProjectLibraryHostBundle(
		value, projectId, resolveSoundscaperDesktopProjectLibraryDocument, resolveSoundscaperDesktopProjectLibraryMetadata,
		verifiedBundles ? resolveSoundscaperDesktopManagedBodyDescriptors : undefined,
	);
	const transfer: TransferBundle = { bundle, snapshot: {
		metadataRevision: bundle.metadataRevision,
		projectRevision: bundle.project.projectRevision,
		projectSha256: bundle.project.sha256,
		bodies: new Map(bundle.bodies.map(body => [body.bindingId, body])),
	} };
	// An object document can pass initial validation only with the native file proof.
	// Weak keys follow the file reader's bounded proof lifetime.
	if (evidence) verifiedBundles?.set(evidence.document, { evidence, transfer });
	return transfer;
}

function readBundleEvidence(value: unknown): BundleEvidence | undefined {
	const record = snapshotClosedRecord(value, NATIVE_BUNDLE_FIELDS, 'Soundscaper desktop baseline host bundle');
	const { bodies, document } = record;
	if (!isObjectValue(document)) return;
	const verifiedBodies = resolveSoundscaperDesktopManagedBodyDescriptors(bodies);
	if (!verifiedBodies && (!Array.isArray(bodies) || bodies.length !== 0 || !Object.isFrozen(bodies)
		|| Object.getPrototypeOf(bodies) !== Array.prototype || Reflect.ownKeys(bodies).length !== 1)) return;
	const metadata = resolveSoundscaperDesktopProjectLibraryMetadata(record.metadata);
	return metadata ? { metadata, document, bodies: verifiedBodies ?? EMPTY_BODY_DESCRIPTORS } : undefined;
}

function sameSnapshot(
	snapshot: TransferIdentity,
	request: TransferIdentity,
): boolean {
	return snapshot.metadataRevision === request.metadataRevision
		&& snapshot.projectRevision === request.projectRevision
		&& snapshot.projectSha256 === request.projectSha256;
}

function validateHost(value: unknown): SoundscaperDesktopProjectLibraryTransferHost {
	if (!value || typeof value !== 'object') {
		throw new TypeError('Soundscaper desktop baseline transfer service requires a main-owned host');
	}
	for (const method of ['readProjectBundle', 'readBodyChunk'] as const) {
		const descriptor = Object.getOwnPropertyDescriptor(value, method)
			?? findPrototypeDescriptor(value, method);
		if (!descriptor || !Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'function') {
			throw new TypeError(`Soundscaper desktop baseline transfer host is missing ${method}`);
		}
	}
	return value as SoundscaperDesktopProjectLibraryTransferHost;
}

function findPrototypeDescriptor(value: object, key: string): PropertyDescriptor | undefined {
	let prototype = Object.getPrototypeOf(value) as object | null;
	while (prototype) {
		const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
		if (descriptor) return descriptor;
		prototype = Object.getPrototypeOf(prototype) as object | null;
	}
	return undefined;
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

function throwIfAborted(signal?: AbortSignal): void {
	signal?.throwIfAborted();
}

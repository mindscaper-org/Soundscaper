/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DatabaseSync, StatementSync } from 'node:sqlite';

import { freezeRelativeFileForSoundscaperDesktopLibraryBinding } from './soundscaper-project-library-media-binding.ts';
import {
	sameSoundscaperDesktopProjectLibraryTransferBody,
	validateSoundscaperDesktopProjectLibraryTransferBody,
	type SoundscaperDesktopProjectLibraryTransferBody,
} from './soundscaper-project-library-transfer-contract.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

const MAXIMUM_CACHED_DESCRIPTORS = 64;
const verifiedDescriptorLists = new WeakMap<object, readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[]>();

/** Resolve only the bounded ordered lists produced by a live managed-body read. */
export function resolveSoundscaperDesktopManagedBodyDescriptors(value: unknown) {
	return isObjectValue(value) ? verifiedDescriptorLists.get(value) : undefined;
}

interface CachedDescriptor {
	readonly json: string;
	readonly body: Readonly<SoundscaperDesktopProjectLibraryTransferBody>;
}

/** Reuse validated persisted descriptors after reading each live catalog row. */
export class SoundscaperDesktopProjectLibraryManagedBodies {
	readonly #database: DatabaseSync;
	readonly #descriptors = new Map<string, CachedDescriptor>();
	#lastRevisionBodies: readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[] | undefined;
	#selectPublished: StatementSync | undefined;
	#selectRevisionBodies: StatementSync | undefined;

	constructor(database: DatabaseSync) {
		this.#database = database;
	}

	readRevisionDescriptors(projectId: string, revision: number): readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[] {
		const select = this.#selectRevisionBodies ??= this.#database.prepare(`
			SELECT body.body_id AS bodyId, body.descriptor_json AS descriptor
			FROM project_revision_bodies AS ownership
			JOIN managed_bodies AS body ON body.body_id = ownership.body_id
			WHERE ownership.project_id = ? AND ownership.project_revision = ?
			ORDER BY ownership.ordinal
		`);
		const rows = select.all(projectId, revision);
		const lastBodies = this.#lastRevisionBodies;
		// A list can be reused only while each live ordinal still matches its cached exact row.
		if (lastBodies?.length === rows.length && rows.every(({ bodyId, descriptor }, index) => {
			const body = lastBodies[index]!;
			const cached = this.#descriptors.get(body.bindingId);
			return bodyId === body.bindingId && cached?.body === body && cached.json === descriptor;
		})) return lastBodies;
		// A large ordered scan can evict an exact cached descriptor before reaching its ordinal.
		const previous = rows.length > MAXIMUM_CACHED_DESCRIPTORS ? new Map(this.#descriptors) : undefined;
		const bodies = Object.freeze(rows.map(({ bodyId, descriptor }) => this.#readPersistedDescriptor(bodyId, descriptor, previous)));
		if (bodies.length <= MAXIMUM_CACHED_DESCRIPTORS) {
			this.#lastRevisionBodies = bodies;
			verifiedDescriptorLists.set(bodies, bodies);
		}
		return bodies;
	}

	requireRelativeFile(body: Readonly<SoundscaperDesktopProjectLibraryTransferBody>): string {
		const bodyId = body.bindingId;
		const select = this.#selectPublished ??= this.#database.prepare(`
			SELECT descriptor_json AS descriptor, relative_file AS relativeFile,
				byte_length AS byteLength, sha256
			FROM managed_bodies WHERE body_id = ? AND state = 'published'
		`);
		const row = select.get(bodyId);
		if (!row || typeof row.descriptor !== 'string' || typeof row.relativeFile !== 'string') {
			this.#descriptors.delete(bodyId);
			throw new Error('Soundscaper desktop baseline managed body is unavailable');
		}
		const relativeFile = freezeRelativeFileForSoundscaperDesktopLibraryBinding(bodyId);
		if (row.relativeFile !== relativeFile || row.byteLength !== body.byteLength || row.sha256 !== body.sha256) {
			throw new Error('Soundscaper desktop baseline managed body identity changed');
		}
		this.#readPersistedDescriptor(bodyId, row.descriptor, undefined, body);
		return relativeFile;
	}

	#readPersistedDescriptor(
		bodyId: unknown,
		json: unknown,
		cached?: ReadonlyMap<string, CachedDescriptor>,
		expected?: Readonly<SoundscaperDesktopProjectLibraryTransferBody>,
	): Readonly<SoundscaperDesktopProjectLibraryTransferBody> {
		if (typeof bodyId !== 'string' || typeof json !== 'string') {
			throw new TypeError('Soundscaper desktop baseline body descriptor is invalid');
		}
		const previous = this.#descriptors.get(bodyId) ?? cached?.get(bodyId);
		const descriptor = previous?.json === json ? previous : {
			json,
			body: validateSoundscaperDesktopProjectLibraryTransferBody(JSON.parse(json) as unknown),
		};
		if (descriptor.body.bindingId !== bodyId
			|| (expected && !sameSoundscaperDesktopProjectLibraryTransferBody(expected, descriptor.body))) {
			throw new Error('Soundscaper desktop baseline managed body identity changed');
		}
		this.#descriptors.delete(bodyId);
		this.#descriptors.set(bodyId, descriptor);
		const oldest = this.#descriptors.keys().next().value;
		if (this.#descriptors.size > MAXIMUM_CACHED_DESCRIPTORS && oldest !== undefined) this.#descriptors.delete(oldest);
		return descriptor.body;
	}
}

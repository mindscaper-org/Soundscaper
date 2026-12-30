/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EditorProjectRuntimeProfile } from '../common/editor/project-runtime-profile.ts';
import { isStrictlyHigherProjectRevision } from '../common/editor/project-revision-cas.ts';
import { compactProjectSourceMetadata } from '../common/editor/retention.js';
import { sameSerializedScapeProjectDocument } from '../common/editor/scape-project-document.ts';
import { createProjectCopyDocument } from '../common/editor/storage/project-copy-document.ts';
import { soundscaperProjectClone } from './editor-project-profile.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import {
	snapshotSoundscaperDesktopProject,
	validateSoundscaperDesktopProjectId,
	type SoundscaperDesktopBundleSnapshot,
	type SoundscaperDesktopCatalogSnapshot,
} from './desktop-project-library-renderer-contract.ts';
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';
import { isEnumerableDataPropertyDescriptor } from '../common/foundation/data-property-descriptor.ts';

const DUPLICATE_FIELDS = ['id', 'title', 'timestamp'] as const;
const MAXIMUM_TITLE_BYTES = 1_024;

export function createSoundscaperDesktopRendererOperationId(): string {
	if (typeof globalThis.crypto?.randomUUID !== 'function') {
		throw new Error('A cryptographic renderer operation identity is required for document reconciliation.');
	}
	return `desktop-v1:${globalThis.crypto.randomUUID()}`;
}

export function createSoundscaperDesktopPublicationId(): string {
	if (typeof globalThis.crypto?.getRandomValues !== 'function') {
		throw new Error('A cryptographic renderer publication identity is required.');
	}
	return [...globalThis.crypto.getRandomValues(new Uint8Array(24))]
		.map((value) => value.toString(16).padStart(2, '0')).join('');
}

export interface SoundscaperDesktopDuplicateOptions {
	readonly id: string;
	readonly title: string;
	readonly timestamp: string;
}

export type SoundscaperDesktopWitness = Readonly<{
	readonly kind: 'absent';
	readonly expectedMetadataRevision: number;
}> | SoundscaperDesktopCurrentWitness;

export type SoundscaperDesktopCurrentWitness = Readonly<{
	readonly kind: 'current';
	readonly entryId: string;
	readonly expectedMetadataRevision: number;
	/** The catalog revision for which the project digest is known. */
	readonly verifiedMetadataRevision: number;
	readonly expectedProject: Readonly<{ readonly projectRevision: number; readonly projectSha256: string }>;
	readonly shadowSha256: string;
	readonly project: SoundscaperProject;
}>;

/** Private one-use project witnesses rebased only by a validated local catalog mutation. */
export class SoundscaperDesktopWitnessLedger {
	readonly #profile: EditorProjectRuntimeProfile;
	readonly #witnesses = new Map<string, SoundscaperDesktopWitness>();

	constructor(profile: EditorProjectRuntimeProfile) { this.#profile = profile; }

	rememberAbsent(projectId: string, metadataRevision: number): void {
		this.#witnesses.set(projectId, Object.freeze({ kind: 'absent', expectedMetadataRevision: metadataRevision }));
	}

	rememberCurrent(snapshot: Readonly<SoundscaperDesktopBundleSnapshot>): void {
		this.#witnesses.set(snapshot.bundle.project.projectId, currentWitness(this.#profile, snapshot));
	}

	take(projectId: string): SoundscaperDesktopWitness {
		const witness = this.#witnesses.get(projectId);
		if (!witness) throw new Error('An authoritative desktop  load witness is required before mutation.');
		this.#witnesses.delete(projectId);
		return witness;
	}

	takeCurrent(projectId: string): SoundscaperDesktopCurrentWitness {
		const witness = this.take(projectId);
		if (witness.kind !== 'current') throw new Error('A current desktop  project witness is required.');
		return witness;
	}

	commitSnapshot(
		priorMetadataRevision: number,
		snapshot: Readonly<SoundscaperDesktopBundleSnapshot>,
	): void {
		this.#rebase(priorMetadataRevision, snapshot.bundle.metadataRevision, snapshot.bundle.project.projectId);
		this.rememberCurrent(snapshot);
	}

	commitDelete(projectId: string, priorMetadataRevision: number, metadataRevision: number): void {
		this.#rebase(priorMetadataRevision, metadataRevision, projectId);
		this.#witnesses.delete(projectId);
	}

	restoreCurrent(witness: SoundscaperDesktopCurrentWitness, metadataRevision: number): void {
		this.#witnesses.set(String(witness.project.id), Object.freeze({
			...witness,
			expectedMetadataRevision: metadataRevision,
		}));
	}

	observeCatalog(snapshot: Readonly<SoundscaperDesktopCatalogSnapshot>): void {
		const witnessCount = this.#witnesses.size;
		if (witnessCount === 0) return;
		const revisions = new Map<string, number>();
		for (const { id, revision } of snapshot.projects) {
			if (!this.#witnesses.has(id)) continue;
			revisions.set(id, revision);
			if (revisions.size === witnessCount) break;
		}
		for (const [projectId, witness] of this.#witnesses) {
			const revision = revisions.get(projectId);
			if ((witness.kind === 'absent' && revision !== undefined)
				|| (witness.kind === 'current'
					&& revision !== witness.expectedProject.projectRevision)) {
				this.#witnesses.delete(projectId);
				continue;
			}
			this.#witnesses.set(projectId, Object.freeze({
				...witness,
				expectedMetadataRevision: snapshot.metadataRevision,
			}));
		}
	}

	clear(): void { this.#witnesses.clear(); }

	#rebase(from: number, to: number, excludedProjectId: string): void {
		if (to !== from + 1) {
			this.#witnesses.clear();
			return;
		}
		for (const [projectId, witness] of this.#witnesses) {
			if (projectId === excludedProjectId) continue;
			if (witness.expectedMetadataRevision !== from) {
				this.#witnesses.delete(projectId);
				continue;
			}
			this.#witnesses.set(projectId, Object.freeze(witness.kind === 'current' && witness.verifiedMetadataRevision === from
				? { ...witness, expectedMetadataRevision: to, verifiedMetadataRevision: to }
				: { ...witness, expectedMetadataRevision: to }));
		}
	}
}

export function validateSoundscaperDesktopDuplicateOptions(
	value: unknown,
): Readonly<SoundscaperDesktopDuplicateOptions> {
	const raw = closedRecord(value, DUPLICATE_FIELDS, 'Soundscaper desktop  duplicate options');
	if (typeof raw.title !== 'string' || !raw.title.trim()
		|| new TextEncoder().encode(raw.title).byteLength > MAXIMUM_TITLE_BYTES) {
		throw new TypeError('The Soundscaper desktop  duplicate title is invalid.');
	}
	if (typeof raw.timestamp !== 'string') throw new TypeError('The duplicate timestamp is invalid.');
	const time = Date.parse(raw.timestamp);
	if (!Number.isFinite(time) || new Date(time).toISOString() !== raw.timestamp) {
		throw new TypeError('The duplicate timestamp is invalid.');
	}
	return Object.freeze({
		id: validateSoundscaperDesktopProjectId(raw.id),
		title: raw.title,
		timestamp: raw.timestamp,
	});
}

export function createSoundscaperDesktopDuplicateProject(
	profile: EditorProjectRuntimeProfile,
	source: SoundscaperProject,
	options: Readonly<SoundscaperDesktopDuplicateOptions>,
): SoundscaperProject {
	return soundscaperProjectClone(profile, createProjectCopyDocument(source, options));
}

export function sameSoundscaperDesktopProject(
	left: SoundscaperProject,
	right: SoundscaperProject,
): boolean {
	return left.id === right.id && left.revision === right.revision
		&& sameSerializedScapeProjectDocument(left, right);
}

export function assertSoundscaperDesktopWitnessRevision(
	witness: SoundscaperDesktopWitness, revision: number, allowImportedRevision: boolean,
): void {
	if (witness.kind === 'absent' && !allowImportedRevision && revision !== 0) {
		throw new Error('The desktop  absence witness can publish only fresh revision zero.');
	}
	if (witness.kind === 'current' && !isStrictlyHigherProjectRevision(revision, witness.expectedProject.projectRevision)) {
		throw new Error('The desktop  publication is stale against its private revision witness.');
	}
}

export function assertSoundscaperDesktopPublicationResult(
	request: Readonly<{ expectedMetadataRevision: number; document: string; documentSha256: string }>,
	result: Readonly<SoundscaperDesktopBundleSnapshot>,
	projectEntryId: string,
): void {
	if (result.bundle.metadataRevision !== request.expectedMetadataRevision + 1
		|| result.bundle.project.id !== projectEntryId
		|| result.bundle.document !== request.document
		|| result.bundle.project.sha256 !== request.documentSha256) {
		throw new Error('The committed desktop  publication changed its requested project.');
	}
}

export function soundscaperDesktopShadowProject(project: SoundscaperProject): SoundscaperProject {
	return compactProjectSourceMetadata(project);
}

export function soundscaperDesktopShadowMode(
	current: SoundscaperProject | null,
	project: SoundscaperProject,
): 'create' | 'same' | 'update' {
	if (current === null) return 'create';
	if (sameSoundscaperDesktopProject(current, project)) return 'same';
	const revision = Number(current.revision);
	if (String(current.id) !== String(project.id) || !Number.isSafeInteger(revision)
		|| !isStrictlyHigherProjectRevision(project.revision, revision)) {
		throw new Error('Desktop reconciliation requires a strictly higher V21 shadow revision.');
	}
	return 'update';
}

export function assertSoundscaperDesktopLocalPublicationCas(
	profile: EditorProjectRuntimeProfile,
	current: SoundscaperProject | null,
	request: Readonly<{
		allowImportedRevision: boolean;
		project: SoundscaperProject;
	}>,
	witness: SoundscaperDesktopWitness,
): void {
	if (witness.kind === 'absent') {
		if (current !== null || (!request.allowImportedRevision && Number(request.project.revision) !== 0)) {
			throw new Error('Desktop create requires an absent V21 shadow and fresh revision zero.');
		}
		return;
	}
	if (!current || String(current.id) !== String(request.project.id)) {
		throw new Error('Desktop publication requires its exact reconciled V21 shadow base.');
	}
	const snapshot = snapshotSoundscaperDesktopProject(profile, current);
	if (Number(current.revision) !== witness.expectedProject.projectRevision
		|| snapshot.sha256 !== witness.shadowSha256
		|| !isStrictlyHigherProjectRevision(request.project.revision, current.revision)) {
		throw new Error('The V21 shadow failed the desktop publication compare-and-swap.');
	}
}

function currentWitness(
	profile: EditorProjectRuntimeProfile,
	snapshot: Readonly<SoundscaperDesktopBundleSnapshot>,
): SoundscaperDesktopCurrentWitness {
	const project = soundscaperProjectClone(profile, snapshot.project);
	const shadow = soundscaperDesktopShadowProject(project);
	return Object.freeze({
		kind: 'current',
		entryId: snapshot.bundle.project.id,
		expectedMetadataRevision: snapshot.bundle.metadataRevision,
		verifiedMetadataRevision: snapshot.bundle.metadataRevision,
		expectedProject: Object.freeze({
			projectRevision: snapshot.bundle.project.projectRevision,
			projectSha256: snapshot.bundle.project.sha256,
		}),
		shadowSha256: shadow === project ? snapshot.bundle.project.sha256 : snapshotSoundscaperDesktopProject(profile, shadow).sha256,
		project,
	});
}

function closedRecord<const Field extends string>(value: unknown, fields: readonly Field[], name: string) {
	if (!isNonArrayObject(value)
		|| Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError(`${name} must be a plain object.`);
	const keys = Reflect.ownKeys(value);
	if (keys.length !== fields.length || keys.some(
		(key) => typeof key !== 'string' || !fields.includes(key as Field),
	)) throw new TypeError(`${name} has missing or unsupported fields.`);
	const result = Object.create(null) as Record<Field, unknown>;
	for (const field of fields) {
		const descriptor = Object.getOwnPropertyDescriptor(value, field);
		if (!isEnumerableDataPropertyDescriptor(descriptor)) {
			throw new TypeError(`${name}.${field} must be an own data property.`);
		}
		result[field] = descriptor.value;
	}
	return result;
}

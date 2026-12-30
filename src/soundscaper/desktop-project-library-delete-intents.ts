/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EditorProjectRuntimeProfile } from '../common/editor/project-runtime-profile.ts';
import {
	validateSoundscaperDesktopBundle,
	validateSoundscaperDesktopCatalogSnapshot,
	validateSoundscaperDesktopProjectId,
	snapshotSoundscaperDesktopProject,
	type SoundscaperDesktopRendererBridge,
} from './desktop-project-library-renderer-contract.ts';
import type { SoundscaperDesktopCurrentWitness } from './desktop-project-library-renderer-lifecycle.ts';
import { resolveSoundscaperDesktopProjectRecoveryBridge } from './desktop-project-recovery-bridge.ts';
import { hasSoundscaperProjectRecoveryEvidence, isSoundscaperRecoveryBlockedFailure } from './editor-project-recovery-evidence.ts';
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';
import { isEnumerableDataPropertyDescriptor } from '../common/foundation/data-property-descriptor.ts';

export const SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX = 'soundscaper.desktop-v1.delete-intent.v1:';
const FIELDS = [
	'kind', 'version', 'projectId', 'metadataRevision', 'projectRevision', 'projectSha256',
] as const;
const MAXIMUM_INTENTS = 4_096;
const CLOSED_INTENT_ERROR = 'A closed desktop  delete intent is required.';

export interface SoundscaperDesktopDeleteIntentStore {
	putIfAbsent(key: string, value: unknown): PromiseLike<boolean> | boolean;
	deleteIfCurrent(key: string, expected: unknown): PromiseLike<boolean> | boolean;
	listByPrefix(prefix: string): PromiseLike<readonly Readonly<{
		key: string; projectId?: string; value: unknown;
	}>[]> | readonly Readonly<{ key: string; projectId?: string; value: unknown }>[];
}

export interface SoundscaperDesktopDeleteIntentShadowStore {
	loadProject(projectId: string): PromiseLike<unknown> | unknown;
	readonly projectRepository: Readonly<{
		deleteExact(project: unknown): PromiseLike<boolean> | boolean;
	}>;
	readonly linkedOriginalStoreService: Readonly<{
		deleteProject<Value>(projectId: string, operation: () => PromiseLike<Value> | Value): Promise<Value>;
	}>;
}

export interface SoundscaperDesktopDeleteIntent {
	readonly kind: 'soundscaper-desktop-v1-delete-intent';
	readonly version: 1;
	readonly projectId: string;
	readonly metadataRevision: number;
	readonly projectRevision: number;
	/** Digest of the exact compact shadow to remove once Main confirms deletion. */
	readonly projectSha256: string;
}

export async function reconcileSoundscaperDesktopDeleteIntents(options: Readonly<{
	profile: EditorProjectRuntimeProfile;
	bridge: SoundscaperDesktopRendererBridge;
	shadow: SoundscaperDesktopDeleteIntentShadowStore;
	intents: SoundscaperDesktopDeleteIntents;
}>): Promise<void> {
	for (const intent of await options.intents.list()) {
		const bundle = await readDeleteIntentBundle(options.profile, options.bridge, intent.projectId);
		if (bundle === undefined) continue;
		if (bundle !== null) {
			await options.intents.remove(intent);
			continue;
		}
		const catalog = validateSoundscaperDesktopCatalogSnapshot(await options.bridge.listProjects());
		if (catalog.projects.some(({ id }) => id === intent.projectId)) {
			// Another session can recreate the project after the first bundle read observed absence.
			const current = await readDeleteIntentBundle(options.profile, options.bridge, intent.projectId);
			if (current === undefined) continue;
			if (current === null) throw new Error('A pending desktop  delete is catalogued without a readable bundle.');
			if (current.bundle.metadataRevision < catalog.metadataRevision) {
				throw new Error('The desktop delete reconciliation bundle predates its catalog entry.');
			}
			await options.intents.remove(intent);
			continue;
		}
		if (catalog.metadataRevision < intent.metadataRevision + 1) {
			throw new Error('A pending desktop  delete lacks a newer authoritative catalog tombstone.');
		}
		await options.shadow.linkedOriginalStoreService.deleteProject(intent.projectId, async () => {
			const currentValue = await options.shadow.loadProject(intent.projectId);
			if (currentValue === null || currentValue === undefined) return;
			const current = snapshotSoundscaperDesktopProject(options.profile, currentValue);
			if (Number(current.project.revision) !== intent.projectRevision
				|| current.sha256 !== intent.projectSha256
				|| !await options.shadow.projectRepository.deleteExact(current.project)) {
				throw new Error('A pending desktop  delete shadow changed before exact cleanup.');
			}
		});
		const remaining = await options.shadow.loadProject(intent.projectId);
		if (remaining !== null && remaining !== undefined) {
			throw new Error('A pending desktop  delete shadow remained after restart cleanup.');
		}
		await options.intents.remove(intent);
	}
}

async function readDeleteIntentBundle(profile: EditorProjectRuntimeProfile, bridge: SoundscaperDesktopRendererBridge, projectId: string) {
	try {
		const raw = await bridge.readProjectBundle(projectId);
		return raw === null ? null : validateSoundscaperDesktopBundle(profile, raw, projectId);
	} catch (error) {
		if (isSoundscaperRecoveryBlockedFailure(error)) throw error;
		const recovery = resolveSoundscaperDesktopProjectRecoveryBridge();
		if (!recovery || !hasSoundscaperProjectRecoveryEvidence(await recovery.readProjectRecoveryCandidates(projectId), error)) throw error;
		// Keep the intent, shadow and aliases available for repair after confirmed damage.
		return undefined;
	}
}

export class SoundscaperDesktopDeleteIntents {
	readonly #store: SoundscaperDesktopDeleteIntentStore;

	constructor(store: SoundscaperDesktopDeleteIntentStore) { this.#store = store; }

	async create(witness: SoundscaperDesktopCurrentWitness): Promise<SoundscaperDesktopDeleteIntent> {
		const intent = Object.freeze({
			kind: 'soundscaper-desktop-v1-delete-intent' as const,
			version: 1 as const,
			projectId: validateSoundscaperDesktopProjectId(String(witness.project.id)),
			metadataRevision: witness.expectedMetadataRevision,
			projectRevision: witness.expectedProject.projectRevision,
			projectSha256: witness.shadowSha256,
		});
		if (!await this.#store.putIfAbsent(key(intent.projectId), intent)) {
			throw new Error('A desktop  delete intent already owns this project.');
		}
		return intent;
	}

	async remove(intent: SoundscaperDesktopDeleteIntent): Promise<void> {
		if (!await this.#store.deleteIfCurrent(key(intent.projectId), intent)) {
			throw new Error('The desktop  delete intent changed before cleanup.');
		}
	}

	async list(): Promise<readonly SoundscaperDesktopDeleteIntent[]> {
		const rows = intentRows(await this.#store.listByPrefix(SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX));
		const projectIds = new Set<string>();
		return Object.freeze(rows.map((row) => {
			const intent = validate(row.value);
			if (row.key !== key(intent.projectId)) throw new Error('A desktop  delete intent key drifted.');
			if (projectIds.has(intent.projectId)) throw new Error('Desktop  delete intents contain a duplicate project.');
			projectIds.add(intent.projectId);
			return intent;
		}));
	}
}

function key(projectId: string): string { return `${SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX}${encodeURIComponent(projectId)}`; }

function validate(value: unknown): SoundscaperDesktopDeleteIntent {
	if (!isNonArrayObject(value)
		|| (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
		|| Reflect.ownKeys(value).length !== FIELDS.length) {
		throw new TypeError(CLOSED_INTENT_ERROR);
	}
	const raw = Object.create(null) as Record<(typeof FIELDS)[number], unknown>;
	for (const field of FIELDS) {
		const descriptor = Object.getOwnPropertyDescriptor(value, field);
		if (!descriptor) throw new TypeError(CLOSED_INTENT_ERROR);
		if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
			throw new TypeError(`A desktop  delete intent ${field} must be an own enumerable data property.`);
		}
		raw[field] = descriptor.value;
	}
	if (raw.kind !== 'soundscaper-desktop-v1-delete-intent' || raw.version !== 1
		|| !Number.isSafeInteger(raw.metadataRevision) || Number(raw.metadataRevision) < 0
		|| !Number.isSafeInteger(raw.projectRevision) || Number(raw.projectRevision) < 0
		|| typeof raw.projectSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(raw.projectSha256)) {
		throw new TypeError('The desktop  delete intent is invalid.');
	}
	return Object.freeze({
		...raw,
		projectId: validateSoundscaperDesktopProjectId(raw.projectId),
	}) as SoundscaperDesktopDeleteIntent;
}

function intentRows(
	value: unknown,
): readonly Readonly<{ readonly key: string; readonly value: unknown }>[] {
	if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
		|| value.length > MAXIMUM_INTENTS || Reflect.ownKeys(value).length !== value.length + 1) {
		throw new TypeError('Desktop delete intent rows must be a bounded dense array.');
	}
	const rows: Readonly<{ readonly key: string; readonly value: unknown }>[] = [];
	for (let index = 0; index < value.length; index += 1) {
		const item = Object.getOwnPropertyDescriptor(value, String(index));
		if (!isEnumerableDataPropertyDescriptor(item)) {
			throw new TypeError(`Desktop delete intent row ${index} must be an own data property.`);
		}
		const row = item.value;
		const rowKeys = isNonArrayObject(row)
			? Reflect.ownKeys(row) : [];
		if (!isNonArrayObject(row)
			|| (Object.getPrototypeOf(row) !== Object.prototype && Object.getPrototypeOf(row) !== null)
			|| rowKeys.length < 2 || rowKeys.length > 3
			|| rowKeys.some((field) => field !== 'key' && field !== 'projectId' && field !== 'value')) {
			throw new TypeError(`Desktop delete intent row ${index} must be a closed record.`);
		}
		const keyDescriptor = Object.getOwnPropertyDescriptor(row, 'key');
		const projectIdDescriptor = Object.getOwnPropertyDescriptor(row, 'projectId');
		const valueDescriptor = Object.getOwnPropertyDescriptor(row, 'value');
		if (!isEnumerableDataPropertyDescriptor(keyDescriptor)
			|| !isEnumerableDataPropertyDescriptor(valueDescriptor)
			|| typeof keyDescriptor.value !== 'string'
			|| projectIdDescriptor !== undefined && (!projectIdDescriptor.enumerable
				|| !Object.hasOwn(projectIdDescriptor, 'value')
				|| typeof projectIdDescriptor.value !== 'string')) {
			throw new TypeError(`Desktop delete intent row ${index} fields must be own data properties.`);
		}
		rows.push(Object.freeze({ key: keyDescriptor.value, value: valueDescriptor.value }));
	}
	return Object.freeze(rows);
}

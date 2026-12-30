/* SPDX-License-Identifier: AGPL-3.0-only */

import { SOUNDSCAPER_DESKTOP_MAXIMUM_CHUNK_BYTES } from './desktop-project-library-renderer-contract.ts';
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';
import { isSafeIntegerInRange } from '../common/foundation/safe-integer-range.ts';
import { isEnumerableDataPropertyDescriptor } from '../common/foundation/data-property-descriptor.ts';

const READ_FIELDS = ['signal', 'assertCurrent'] as const;

export interface SoundscaperDesktopReadOptions {
	readonly signal?: AbortSignal;
	readonly assertCurrent?: () => void;
}

export function validateSoundscaperDesktopAdmission(value: unknown, bodyCount: number) {
	const result = allowedRecord(value,
		['publicationId', 'projectEntryId', 'maximumChunkBytes', 'bodyCount', 'requiredBodyIndexes'], [],
		'Soundscaper desktop admission');
	if (typeof result.publicationId !== 'string' || !/^[a-f0-9]{48}$/u.test(result.publicationId)
		|| typeof result.projectEntryId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/u.test(result.projectEntryId)
		|| result.maximumChunkBytes !== SOUNDSCAPER_DESKTOP_MAXIMUM_CHUNK_BYTES
		|| result.bodyCount !== bodyCount) throw new Error('The Soundscaper desktop admission changed.');
	const raw = result.requiredBodyIndexes;
	if (!Array.isArray(raw) || Object.getPrototypeOf(raw) !== Array.prototype
		|| raw.length > bodyCount || Reflect.ownKeys(raw).length !== raw.length + 1) {
		throw new TypeError('The Soundscaper desktop required bodies are invalid.');
	}
	const requiredBodyIndexes: number[] = [];
	for (let position = 0; position < raw.length; position += 1) {
		const entry = Object.getOwnPropertyDescriptor(raw, String(position));
		const index: unknown = entry?.value;
		if (!isEnumerableDataPropertyDescriptor(entry)
			|| typeof index !== 'number' || !isSafeIntegerInRange(index, 0) || index >= bodyCount
			|| position > 0 && index <= requiredBodyIndexes[position - 1]!) {
			throw new TypeError('The Soundscaper desktop required body indexes changed.');
		}
		requiredBodyIndexes.push(index);
	}
	return Object.freeze({ publicationId: result.publicationId, projectEntryId: result.projectEntryId,
		maximumChunkBytes: SOUNDSCAPER_DESKTOP_MAXIMUM_CHUNK_BYTES,
		requiredBodyIndexes: Object.freeze(requiredBodyIndexes) });
}

export function isSoundscaperDesktopWriteFenceRefusal(error: unknown): boolean {
	return hasPublicationRefusalCode(error, 'write-fence');
}

export function isSoundscaperDesktopCreateRefusal(error: unknown): boolean {
	return hasPublicationRefusalCode(error, 'compare-and-swap') || hasPublicationRefusalCode(error, 'destination-presence');
}

function hasPublicationRefusalCode(error: unknown, code: 'write-fence' | 'compare-and-swap' | 'destination-presence'): boolean {
	return error instanceof Error && error.message.includes(`[soundscaper-v1-project-library-publication-refusal:${code}]`);
}

export function readOptions(value: unknown): SoundscaperDesktopReadOptions {
	const raw = allowedRecord(value, [], READ_FIELDS, 'Soundscaper desktop read options');
	if (raw.assertCurrent !== undefined && typeof raw.assertCurrent !== 'function') {
		throw new TypeError('The Soundscaper desktop read owner check must be a function.');
	}
	return {
		signal: raw.signal === undefined ? undefined : abortSignal(raw.signal),
		assertCurrent: raw.assertCurrent as SoundscaperDesktopReadOptions['assertCurrent'],
	};
}

export function abortSignal(value: unknown): AbortSignal {
	if (!(value instanceof AbortSignal)) throw new TypeError('A Soundscaper desktop AbortSignal is required.');
	return value;
}

export function allowedRecord<const Required extends string, const Optional extends string>(
	value: unknown,
	required: readonly Required[],
	optional: readonly Optional[],
	name: string,
): Record<Required | Optional, unknown> {
	if (!isNonArrayObject(value)
		|| (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
		throw new TypeError(`${name} must be a plain record.`);
	}
	const allowed = new Set<string>([...required, ...optional]);
	const keys = Reflect.ownKeys(value);
	if (keys.some((key) => typeof key !== 'string' || !allowed.has(key))) {
		throw new TypeError(`${name} has unsupported fields.`);
	}
	const result = Object.create(null) as Record<Required | Optional, unknown>;
	for (const field of required) result[field] = ownData(value, field, name);
	for (const field of optional) if (Object.hasOwn(value, field)) result[field] = ownData(value, field, name);
	return result;
}

export function ownData(value: object, field: string, name: string): unknown {
	const descriptor = Object.getOwnPropertyDescriptor(value, field);
	if (!isEnumerableDataPropertyDescriptor(descriptor)) {
		throw new TypeError(`${name}.${field} must be an own data property.`);
	}
	return descriptor.value;
}

export function inheritedData(value: object, field: string): unknown {
	let candidate: object | null = value;
	while (candidate) {
		const descriptor = Object.getOwnPropertyDescriptor(candidate, field);
		if (descriptor) return Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
		candidate = Object.getPrototypeOf(candidate) as object | null;
	}
	return undefined;
}

export function assertSoundscaperDesktopShadowStore(value: unknown): void {
	if (!value || typeof value !== 'object') throw new TypeError('The exact Soundscaper baseline shadow store is required.');
	const repository = ownData(value, 'projectRepository', 'Soundscaper baseline shadow store');
	const settings = ownData(value, 'settingsRepository', 'Soundscaper baseline shadow store');
	const lifecycle = ownData(value, 'linkedOriginalStoreService', 'Soundscaper baseline shadow store');
	if (!repository || typeof repository !== 'object' || !settings || typeof settings !== 'object'
		|| !lifecycle || typeof lifecycle !== 'object') {
		throw new TypeError('The exact Soundscaper baseline shadow repositories are required.');
	}
	for (const method of ['deleteExact', 'createForScapeImportIfAbsent', 'saveIfCurrent'] as const) {
		if (typeof inheritedData(repository, method) !== 'function') {
			throw new TypeError(`The Soundscaper baseline shadow project repository requires ${method}.`);
		}
	}
	for (const method of ['putIfAbsent', 'deleteIfCurrent', 'listByPrefix'] as const) {
		if (typeof inheritedData(settings, method) !== 'function') {
			throw new TypeError(`The Soundscaper baseline shadow settings repository requires ${method}.`);
		}
	}
	for (const method of [
		'loadProject', 'getStatus', 'getSourceMetadata', 'readSourceChunks',
		'beginSourceWrite', 'discardSourceIfCurrent',
	] as const) {
		if (typeof inheritedData(value, method) !== 'function') {
			throw new TypeError(`The Soundscaper baseline shadow store requires ${method}.`);
		}
	}
	if (typeof inheritedData(lifecycle, 'deleteProject') !== 'function'
		|| typeof ownData(value, 'databaseName', 'Soundscaper baseline shadow store') !== 'string') {
		throw new TypeError('The exact Soundscaper baseline shadow lifecycle is required.');
	}
}

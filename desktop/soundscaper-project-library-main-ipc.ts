/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	SoundscaperDesktopProjectLibraryMain,
} from './soundscaper-project-library-main.ts';
import {
	SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS,
} from './soundscaper-project-library-main-channels.ts';
import type {
	SoundscaperDesktopProjectLibraryMainSession,
} from './soundscaper-project-library-main-session.ts';

export { SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS } from './soundscaper-project-library-main-channels.ts';

import { SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS } from '../src/soundscaper/desktop-project-recovery-bridge.ts';
import { isNonArrayObject } from '../src/common/foundation/non-array-object.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';
import { isEnumerableDataPropertyDescriptor } from '../src/common/foundation/data-property-descriptor.ts';

const OPTION_FIELDS = ['handle', 'removeHandler', 'ownerFor', 'main'] as const;

type Handler = (event: unknown, value?: unknown) => Promise<unknown> | unknown;

export interface SoundscaperDesktopProjectLibraryMainIpcRegistration {
	dispose(): Promise<void>;
	revokeOwner(owner: object): Promise<void>;
}

/** Trusted Electron boundary for one product-owned baseline main instance. */
export function registerSoundscaperDesktopProjectLibraryMainIpc(
	value: unknown,
): SoundscaperDesktopProjectLibraryMainIpcRegistration {
	const options = snapshotClosedRecord(value, OPTION_FIELDS, 'Soundscaper desktop baseline main IPC options');
	if (typeof options.handle !== 'function' || typeof options.removeHandler !== 'function'
		|| typeof options.ownerFor !== 'function'
		|| !(options.main instanceof SoundscaperDesktopProjectLibraryMain)) {
		throw new TypeError('Soundscaper desktop baseline main IPC requires exact Electron seams and main owner');
	}
	const handle = options.handle as (channel: string, handler: Handler) => void;
	const removeHandler = options.removeHandler as (channel: string) => void;
	const ownerFor = options.ownerFor as (event: unknown) => unknown;
	const main = options.main;
	const connections = new Map<object, SoundscaperDesktopProjectLibraryMainSession>();
	const retiring = new Map<object, Promise<void>>();
	const refused = new WeakSet<object>();
	const registered: string[] = [];
	let disposal: Promise<void> | null = null;

	const owner = (event: unknown): object => {
		if (disposal) throw new Error('Soundscaper desktop baseline main IPC is disposed');
		return objectReference(ownerFor(event));
	};
	const connection = (event: unknown): SoundscaperDesktopProjectLibraryMainSession => {
		const renderer = owner(event);
		const session = connections.get(renderer);
		if (session) return session;
		throw new Error(refused.has(renderer)
			? 'Soundscaper desktop baseline renderer handshake was refused'
			: 'Soundscaper desktop baseline renderer handshake is required before operational IPC');
	};
	const register = (channel: string, handler: Handler): void => {
		handle(channel, handler);
		registered.push(channel);
	};
	function removeHandlers(): unknown[] {
		const failures: unknown[] = [];
		for (const channel of registered.splice(0).reverse()) {
			try { removeHandler(channel); } catch (error) { failures.push(error); }
		}
		return failures;
	}
	function revokeOwner(renderer: object): Promise<void> {
		const target = objectReference(renderer);
		refused.add(target);
		const closing = retiring.get(target);
		if (closing) return closing;
		const session = connections.get(target);
		if (!session) return Promise.resolve();
		connections.delete(target);
		const retired = startTrackedCleanup(pending => { retiring.set(target, pending); }, () => session.close());
		const forget = () => { retiring.delete(target); };
		void retired.then(forget, forget);
		return retired;
	}

	try {
		register(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.read, (event, projectId) => { connection(event); return main.readProjectRecoveryCandidates(projectId as string); });
		register(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.readCandidate, (event, selection) => {
			connection(event);
			return main.readProjectRecoveryCandidate(selection);
		});
		register(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list, (event) => { connection(event); return main.listProjectRecoverySummaries(); });
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.handshake, (event, handshake) => {
			const renderer = owner(event);
			if (connections.has(renderer) || refused.has(renderer)) {
				throw new Error('Soundscaper desktop baseline renderer handshake is already settled');
			}
			try {
				connections.set(renderer, main.openSession(handshake));
				return main.localHandshake;
			} catch (error) {
				refused.add(renderer);
				throw new TypeError('Soundscaper desktop baseline renderer handshake was refused', { cause: error });
			}
		});
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.readProjectBundle,
			(event, request) => connection(event).readProjectBundle(request));
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.readBodyChunk,
			(event, request) => connection(event).readBodyChunk(request));
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.listProjects,
			(event) => connection(event).listProjects());
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.claimProjectWriteFence,
			(event, projectId) => connection(event).claimProjectWriteFence(projectId as string));
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.checkProjectWriteFence,
			(event, request) => connection(event).checkProjectWriteFence(request));
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.deleteProject,
			(event, request) => connection(event).deleteProject(request));
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.duplicateProject,
			(event, request) => connection(event).duplicateProject(request));
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.beginPublication,
			(event, request) => connection(event).beginPublication(request));
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.writePublicationChunk,
			(event, request) => connection(event).writePublicationChunk(request));
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.finishPublication,
			(event, request) => connection(event).finishPublication(request));
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.abortPublication,
			(event, request) => connection(event).abortPublication(request));
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.persistNativePluginState,
			(event, bytes) => {
				connection(event);
				return main.persistNativePluginState(bytes);
			});
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.readNativePluginState,
			(event, bodyId) => {
				connection(event);
				return main.readNativePluginState(bodyId);
			});
		register(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.readNativePluginStateMetadata,
			(event, bodyId) => {
				connection(event);
				const body = main.readNativePluginState(bodyId);
				if (body === null) return null;
				const { kind, bodyId: id, byteLength, sha256 } = body;
				return Object.freeze({ kind, bodyId: id, byteLength, sha256 });
			});
	} catch (error) {
		const cleanup = removeHandlers();
		if (cleanup.length > 0) {
			throw new AggregateError([error, ...cleanup], 'Soundscaper desktop baseline IPC registration and rollback failed', { cause: error });
		}
		throw error;
	}

	return Object.freeze({
		dispose(): Promise<void> {
			if (disposal) return disposal;
			return startTrackedCleanup(pending => { disposal = pending; }, async () => {
				const owners = [...connections.keys()];
				const closures = [...retiring.values(), ...owners.map(revokeOwner)];
				const failures = await Promise.resolve().then(removeHandlers);
				for (const result of await Promise.allSettled(closures)) {
					if (result.status === 'rejected') failures.push(result.reason);
				}
				if (failures.length === 1) throw failures[0];
				if (failures.length > 1) throw new AggregateError(failures, 'Soundscaper desktop baseline IPC cleanup failed');
			});
		},
		revokeOwner,
	});
}

/** Record the completion before session closure can synchronously re-enter the registry. */
function startTrackedCleanup(retain: (completion: Promise<void>) => void, close: () => Promise<void>): Promise<void> {
	let complete!: (result: PromiseLike<void>) => void;
	const completion = new Promise<void>(resolve => { complete = resolve; });
	retain(completion);
	complete((async () => { await close(); })());
	return completion;
}

function objectReference(value: unknown): object {
	if ((!isObjectValue(value)) && typeof value !== 'function') {
		throw new TypeError('Soundscaper desktop baseline renderer owner must be an object reference');
	}
	return value;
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

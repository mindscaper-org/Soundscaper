/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TestContext } from 'node:test';
import { createNativeMediaCapabilitySnapshotV1 } from '../../src/common/editor/native-media-capability-snapshot.ts';
import type { FramescaperNativeProjectActionRuntime } from '../../src/common/editor/ui/framescaper-native-project-actions.ts';
import { FRAMESCAPER_NATIVE_MEDIA_PROJECT_RUNTIME_PROFILE as PROFILE } from '../../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperProjectNativeMedia } from '../../src/framescaper/editor-project-native-media.ts';
import { framescaperV20Options } from './framescaper-model-fixture.ts';

export type Data = Record<string, unknown>;
interface Sink { write(bytes: Uint8Array): Promise<void> | void }

export const GRANT = 'a'.repeat(16);
export const STAGE = 'b'.repeat(40);
export const JOB = 'c'.repeat(40);
export const SHA = '1'.repeat(64);
export const CONTENT = '12'.repeat(32);

export const QUEUE_ENTRY = Object.freeze({
	domain: 'queue', id: 'persistent-render-queue', buildSupported: true,
	probeSucceeded: true, selfTestPassed: true, userEnabled: true,
});

export function options(silent: boolean): Data {
	const input = framescaperV20Options();
	if (!silent) return input;
	input.sources = (input.sources as Data[]).filter((row) => row.kind !== 'audio');
	input.clips = (input.clips as Data[]).filter((row) => row.kind !== 'audio');
	input.tracks = (input.tracks as Data[]).filter((row) => row.type !== 'audio');
	input.sequences = (input.sequences as Data[]).map((sequence) => ({
		...sequence,
		trackIds: (sequence.trackIds as string[]).filter((id) => id !== 'audio-track'),
	}));
	return input;
}

/** Silent legacy-unmanaged colour is the only V14 family main renders carrier-free. */
export function carrierFreeProject(): Data {
	const input = options(true);
	const derived = createFramescaperProjectNativeMedia(PROFILE, input as never) as unknown as Data;
	input.finishing = {
		sourceColorInterpretations: (derived.videoSourceColorInterpretations as Data[])
			.map((row) => ({ ...row, provenance: 'legacy-unmanaged-encoded' })),
	};
	return createFramescaperProjectNativeMedia(PROFILE, input as never) as unknown as Data;
}

export function silentCarrierProject(): Data {
	return createFramescaperProjectNativeMedia(PROFILE, options(true) as never) as unknown as Data;
}

export function audioCarrierProject(): Data {
	return createFramescaperProjectNativeMedia(PROFILE, options(false) as never) as unknown as Data;
}

export function destination(project: Data, suffix = '.mov'): string {
	return `renders/framescaper-${String(project.id)}-r${String(project.revision)}${suffix}`;
}

export function projection(queue: readonly Data[] = [], overrides: Data = {}): Data {
	return {
		snapshotVersion: 1, runtimeAvailable: true, nativeMediaEnabled: true,
		queue, roots: [], watchRules: [], ...overrides,
	};
}

export function pausedRow(project: Data, overrides: Data = {}): Data {
	return {
		jobId: JOB, schemaFamily: 'framescaper', schemaVersion: 1, taskKind: 'encoded-export',
		projectId: project.id, relativeDestination: destination(project),
		state: 'paused', position: 0, progress: null, attempt: 1,
		lastFailureCode: 'awaiting-carrier-regeneration', ...overrides,
	};
}

function services(overrides: Data = {}): Data {
	return {
		snapshot: async () => projection(),
		control: async () => undefined,
		reorder: async () => undefined,
		remove: async () => undefined,
		capabilities: async () => createNativeMediaCapabilitySnapshotV1({
			masterEnabled: true, entries: [QUEUE_ENTRY],
		} as never),
		...overrides,
	};
}

/** The whole authenticated live-carrier port set, so each test breaks exactly one part. */
export function liveServices(overrides: Data = {}): Data {
	return services({
		selectRoot: async () => ({ grantId: GRANT, displayName: 'Exports', revoked: false }),
		revalidateRoot: async () => true,
		stageLiveRenderInputs: async (request: Data) => ({
			stageId: STAGE, carrierByteLength: request.carrierByteLength, scratchByteLength: 4,
		}),
		writeLiveRenderInput: async (request: Data) => ({
			sequence: request.sequence,
			receivedBytes: Number(request.offset) + (request.bytes as Uint8Array).byteLength,
		}),
		completeLiveRenderInput: async (request: Data) => ({
			byteLength: request.byteLength, sha256: request.sha256,
		}),
		abandonRenderInputs: async () => true,
		enqueue: async () => ({}),
		...overrides,
	});
}

export function producer(overrides: Data = {}): Data {
	return {
		carrierByteLength: 1, audio: null,
		stream: async (sink: Sink) => {
			await sink.write(Uint8Array.of(7));
			return { byteLength: 1, sha256: SHA, chunkCount: 1 };
		},
		...overrides,
	};
}

export function owner(project: Data, prepared: Data | null = null): Data {
	return prepared === null
		? { project }
		: { project, prepareNativeRenderInputStreamNativeMedia: async () => prepared };
}

export function install(context: TestContext, bridge: Data): void {
	const global = globalThis as unknown as Data;
	const previous = global.framescaperDesktop;
	global.framescaperDesktop = { v1: { nativeServices: bridge } };
	context.after(() => {
		if (previous === undefined) delete global.framescaperDesktop;
		else global.framescaperDesktop = previous;
	});
}

export function replace(bridge: Data): void {
	(globalThis as unknown as Data).framescaperDesktop = { v1: { nativeServices: bridge } };
}

export function enqueue(runtime: FramescaperNativeProjectActionRuntime, request?: unknown): ReturnType<FramescaperNativeProjectActionRuntime['run']> {
	return runtime.run('render-queue-enqueue', request);
}

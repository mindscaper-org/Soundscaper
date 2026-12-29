/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { SoundscaperDesktopRendererBridge } from
	'../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { snapshotSoundscaperDesktopProject } from
	'../src/soundscaper/desktop-project-library-renderer-contract.ts';
import {
	reconcileSoundscaperDesktopDeleteIntents,
	SoundscaperDesktopDeleteIntents,
	type SoundscaperDesktopDeleteIntent,
	type SoundscaperDesktopDeleteIntentShadowStore,
	type SoundscaperDesktopDeleteIntentStore,
} from '../src/soundscaper/desktop-project-library-delete-intents.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE } from
	'../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProject, type SoundscaperProject } from
	'../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import type { SoundscaperDesktopProjectRecoveryBridge } from '../src/soundscaper/desktop-project-recovery-bridge.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { captureTestProperty } from './helpers/test-property-override.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const PREFIX = 'soundscaper.desktop-v1.delete-intent.v1:';

void test('restarting with persisted desktop delete intents verifies field names without serializing them', async context => {
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false });
	context.after(async () => { await store.close(); });
	await store.ready();
	const expected = createFixtureArray(128, (index) => ({
		...validIntent(), projectId: `pending-${String(index).padStart(3, '0')}`,
		metadataRevision: index * 2 + 1, projectRevision: index,
	}));
	for (const intent of expected) assert.ok(await store.settingsRepository.putIfAbsent(intentKey(intent.projectId), intent));
	const intents = new SoundscaperDesktopDeleteIntents(store.settingsRepository);
	const stringify = JSON.stringify;
	let fieldSerializations = 0;
	const observe = context.mock.method(JSON, 'stringify', function (this: typeof JSON, ...args: Parameters<typeof stringify>) {
		const value: unknown = args[0];
		if (Array.isArray(value) && value.length === 6 && value[0] === 'kind'
			&& new Error().stack?.includes('desktop-project-library-delete-intents.ts')) fieldSerializations++;
		return Reflect.apply(stringify, this, args) as ReturnType<typeof stringify>;
	});
	try { assert.deepEqual(await intents.list(), expected); }
	finally { observe.mock.restore(); }
	await intents.remove(expected[0]!);
	assert.deepEqual(await intents.list(), expected.slice(1));
	const { metadataRevision: _metadataRevision, ...remaining } = validIntent();
	const invalid = { ...remaining, extra: true };
	assert.ok(await store.settingsRepository.putIfAbsent(intentKey(invalid.projectId), invalid));
	await assert.rejects(() => intents.list(), /closed desktop.*delete intent/u);
	assert.equal(fieldSerializations, 0, 'closed intent fields should be checked directly');
});

test('desktop delete intent creation is put-if-absent and retains exact removal authority', async () => {
	const fixture = deletionFixture();
	const first = await fixture.intents.create(fixture.witness);
	await assert.rejects(() => fixture.intents.create(fixture.witness), /already owns/iu);

	fixture.rows.set(intentKey(fixture.project.id), {
		...first, metadataRevision: first.metadataRevision + 1,
	});
	await assert.rejects(() => fixture.intents.remove(first), /changed before cleanup/iu);
	assert.equal(fixture.rows.size, 1);
});

test('desktop delete intent listing refuses a drifted persistence key', async () => {
	const fixture = deletionFixture();
	fixture.rows.set(intentKey('another-project'), fixture.intent);
	await assert.rejects(() => fixture.intents.list(), /key drifted/iu);
});

test('desktop delete intent listing refuses duplicate project rows', async () => {
	const fixture = deletionFixture([
		{ key: intentKey('delete-project'), value: validIntent() },
		{ key: intentKey('delete-project'), value: validIntent() },
	]);
	await assert.rejects(() => fixture.intents.list(), /duplicate project/iu);
});

test('desktop delete intent listing rejects accessors without evaluating them', async () => {
	const value = { ...validIntent() } as Record<string, unknown>;
	let reads = 0;
	Object.defineProperty(value, 'projectSha256', {
		enumerable: true,
		get() { reads += 1; return 'a'.repeat(64); },
	});
	const fixture = deletionFixture([{ key: intentKey('delete-project'), value }]);

	await assert.rejects(() => fixture.intents.list(), /own enumerable data/iu);
	assert.equal(reads, 0);
});

test('desktop delete intent listing refuses sparse store rows', async () => {
	const rows = new Array<Readonly<{ key: string; value: unknown }>>(1);
	const fixture = deletionFixture(rows);
	await assert.rejects(() => fixture.intents.list(), /bounded dense array/iu);
});

test('desktop delete intent listing rejects accessor row slots without evaluating them', async () => {
	const rows = [{ key: intentKey('delete-project'), value: validIntent() }];
	let reads = 0;
	Object.defineProperty(rows, '0', {
		enumerable: true,
		get() { reads += 1; return { key: intentKey('delete-project'), value: validIntent() }; },
	});
	const fixture = deletionFixture(rows);

	await assert.rejects(() => fixture.intents.list(), /row 0 must be an own data property/iu);
	assert.equal(reads, 0);
});

test('desktop delete intent listing accepts the repository project-id projection', async () => {
	const fixture = deletionFixture([{
		key: intentKey('delete-project'), projectId: 'delete-project', value: validIntent(),
	}]);
	assert.deepEqual(await fixture.intents.list(), [validIntent()]);
});

test('desktop delete reconciliation refuses a catalogued project with no readable bundle', async () => {
	const fixture = deletionFixture();
	await fixture.intents.create(fixture.witness);
	await assert.rejects(() => reconcileSoundscaperDesktopDeleteIntents({
		profile: SOUNDSCAPER_PROJECT_RUNTIME_PROFILE,
		bridge: bridge({
			metadataRevision: fixture.intent.metadataRevision + 1,
			projects: [projectSummary(fixture.project)],
		}),
		shadow: absentShadow(null),
		intents: fixture.intents,
	}), /catalogued without a readable bundle/iu);
	assert.equal(fixture.rows.size, 1);
});

test('desktop delete reconciliation requires a newer catalog tombstone', async () => {
	const fixture = deletionFixture();
	await fixture.intents.create(fixture.witness);
	await assert.rejects(() => reconcileSoundscaperDesktopDeleteIntents({
		profile: SOUNDSCAPER_PROJECT_RUNTIME_PROFILE,
		bridge: bridge({ metadataRevision: fixture.intent.metadataRevision, projects: [] }),
		shadow: absentShadow(null),
		intents: fixture.intents,
	}), /newer authoritative catalog tombstone/iu);
	assert.equal(fixture.rows.size, 1);
});

test('desktop delete reconciliation refuses a changed shadow before exact cleanup', async () => {
	const fixture = deletionFixture();
	await fixture.intents.create(fixture.witness);
	const changed = createSoundscaperProject({
		id: fixture.project.id, title: 'Changed shadow', revision: fixture.project.revision + 1,
		now: '2026-09-30T12:01:00.000Z',
	});
	let deleteCalls = 0;
	await assert.rejects(() => reconcileSoundscaperDesktopDeleteIntents({
		profile: SOUNDSCAPER_PROJECT_RUNTIME_PROFILE,
		bridge: bridge({ metadataRevision: fixture.intent.metadataRevision + 1, projects: [] }),
		shadow: shadowStore(() => changed, () => { deleteCalls += 1; return true; }),
		intents: fixture.intents,
	}), /shadow changed before exact cleanup/iu);
	assert.equal(deleteCalls, 0);
	assert.equal(fixture.rows.size, 1);
});

test('desktop delete reconciliation requires deleteExact to confirm cleanup', async () => {
	const fixture = deletionFixture();
	await fixture.intents.create(fixture.witness);
	let deleteCalls = 0;
	await assert.rejects(() => reconcileSoundscaperDesktopDeleteIntents({
		profile: SOUNDSCAPER_PROJECT_RUNTIME_PROFILE,
		bridge: bridge({ metadataRevision: fixture.intent.metadataRevision + 1, projects: [] }),
		shadow: shadowStore(() => fixture.project, () => { deleteCalls += 1; return false; }),
		intents: fixture.intents,
	}), /shadow changed before exact cleanup/iu);
	assert.equal(deleteCalls, 1);
	assert.equal(fixture.rows.size, 1);
});

test('desktop delete reconciliation accepts undefined as an absent shadow after restart', async () => {
	const fixture = deletionFixture();
	await fixture.intents.create(fixture.witness);
	let deleteCalls = 0;
	await reconcileSoundscaperDesktopDeleteIntents({
		profile: SOUNDSCAPER_PROJECT_RUNTIME_PROFILE,
		bridge: bridge({ metadataRevision: fixture.intent.metadataRevision + 1, projects: [] }),
		shadow: shadowStore(() => undefined, () => { deleteCalls += 1; return true; }),
		intents: fixture.intents,
	});
	assert.equal(deleteCalls, 0);
	assert.equal(fixture.rows.size, 0);
});

test('desktop startup defers a damaged pending delete without changing its intent, shadow or aliases', async (context) => {
	const fixture = deletionFixture();
	await fixture.intents.create(fixture.witness);
	const error = new Error('Soundscaper desktop baseline immutable file is missing');
	let cleanupCalls = 0;
	installRecoveryBridge(context, {
		listProjectRecoverySummaries: async () => [],
		readProjectRecoveryCandidates: async () => [{ key: 'native-current', kind: 'current', revision: fixture.project.revision, project: fixture.project }],
	});
	const reconcile = (failure: Error) => reconcileSoundscaperDesktopDeleteIntents({
		profile: SOUNDSCAPER_PROJECT_RUNTIME_PROFILE,
		bridge: { ...bridge({}), readProjectBundle: async () => { throw failure; } },
		shadow: shadowStore(() => fixture.project, () => { cleanupCalls += 1; return true; }),
		intents: fixture.intents,
	});
	await reconcile(error);
	const unrelated = Object.assign(new Error('ENOENT: unrelated runtime file unavailable'), { code: 'ENOENT' });
	await assert.rejects(reconcile(unrelated), (failure: unknown) => failure === unrelated);
	assert.equal(cleanupCalls, 0);
	assert.deepEqual(await fixture.intents.list(), [fixture.intent]);
});

test('native damaged-delete deferral requires readable recovery evidence and keeps blocked failures fatal', async (context) => {
	const fixture = deletionFixture();
	await fixture.intents.create(fixture.witness);
	let reads = 0;
	installRecoveryBridge(context, {
		listProjectRecoverySummaries: async () => [],
		readProjectRecoveryCandidates: async () => { reads += 1; throw new Error('Recovery catalog unavailable'); },
	});
	const reconcile = (error: Error) => reconcileSoundscaperDesktopDeleteIntents({
		profile: SOUNDSCAPER_PROJECT_RUNTIME_PROFILE,
		bridge: { ...bridge({}), readProjectBundle: async () => { throw error; } },
		shadow: absentShadow(null), intents: fixture.intents,
	});
	await assert.rejects(reconcile(new DOMException('Closing', 'AbortError')), /Closing/iu);
	assert.equal(reads, 0);
	await assert.rejects(reconcile(new Error('Soundscaper desktop baseline immutable file is missing')), /catalog unavailable/iu);
	assert.equal(reads, 1);
	assert.deepEqual(await fixture.intents.list(), [fixture.intent]);
});

function installRecoveryBridge(context: test.TestContext, recovery: SoundscaperDesktopProjectRecoveryBridge): void {
	const restoreSoundscaperProjectRecoveryDesktop = captureTestProperty(globalThis, 'soundscaperProjectRecoveryDesktop');
	Object.defineProperty(globalThis, 'soundscaperProjectRecoveryDesktop', { configurable: true, value: Object.freeze(recovery) });
	context.after(restoreSoundscaperProjectRecoveryDesktop);
}

function deletionFixture(
	listedRows?: readonly Readonly<{ key: string; projectId?: string; value: unknown }>[],
): Readonly<{
	project: SoundscaperProject;
	intent: SoundscaperDesktopDeleteIntent;
	witness: Parameters<SoundscaperDesktopDeleteIntents['create']>[0];
	rows: Map<string, unknown>;
	intents: SoundscaperDesktopDeleteIntents;
}> {
	const project = createSoundscaperProject({
		id: 'delete-project', title: 'Delete project', revision: 3,
		now: '2026-09-30T12:00:00.000Z',
	});
	const snapshot = snapshotSoundscaperDesktopProject(SOUNDSCAPER_PROJECT_RUNTIME_PROFILE, project);
	const intent = Object.freeze({
		kind: 'soundscaper-desktop-v1-delete-intent' as const,
		version: 1 as const,
		projectId: String(project.id),
		metadataRevision: 4,
		projectRevision: Number(project.revision),
		projectSha256: snapshot.sha256,
	});
	const witness = Object.freeze({
		kind: 'current' as const,
		entryId: 'published-delete-entry',
		expectedMetadataRevision: intent.metadataRevision,
		verifiedMetadataRevision: intent.metadataRevision,
		expectedProject: Object.freeze({
			projectRevision: intent.projectRevision,
			projectSha256: intent.projectSha256,
		}),
		shadowSha256: intent.projectSha256,
		project,
	});
	const rows = new Map<string, unknown>();
	const store: SoundscaperDesktopDeleteIntentStore = {
		putIfAbsent(key, value) {
			if (rows.has(key)) return false;
			rows.set(key, value);
			return true;
		},
		deleteIfCurrent(key, expected) {
			if (JSON.stringify(rows.get(key)) !== JSON.stringify(expected)) return false;
			rows.delete(key);
			return true;
		},
		listByPrefix(prefix) {
			if (listedRows !== undefined) return listedRows;
			return [...rows]
				.filter(([key]) => key.startsWith(prefix))
				.map(([key, value]) => ({ key, value }));
		},
	};
	return Object.freeze({
		project, intent, witness, rows,
		intents: new SoundscaperDesktopDeleteIntents(store),
	});
}

function validIntent(): SoundscaperDesktopDeleteIntent {
	return deletionFixture().intent;
}

function intentKey(projectId: string): string {
	return `${PREFIX}${encodeURIComponent(projectId)}`;
}

function bridge(catalog: unknown): SoundscaperDesktopRendererBridge {
	return {
		readProjectBundle: async () => null,
		listProjects: async () => catalog,
	} as unknown as SoundscaperDesktopRendererBridge;
}

function projectSummary(project: SoundscaperProject) {
	return {
		schemaFamily: 'soundscaper', schemaVersion: 1,
		id: String(project.id), title: String(project.title), revision: Number(project.revision),
		updatedAt: String(project.updatedAt),
	};
}

function absentShadow(value: null | undefined): SoundscaperDesktopDeleteIntentShadowStore {
	return shadowStore(() => value, () => { throw new Error('deleteExact must not be called'); });
}

function shadowStore(
	loadProject: () => unknown,
	deleteExact: (project: unknown) => boolean,
): SoundscaperDesktopDeleteIntentShadowStore {
	return {
		loadProject,
		projectRepository: { deleteExact },
		linkedOriginalStoreService: {
			deleteProject: async (_projectId, operation) => operation(),
		},
	};
}

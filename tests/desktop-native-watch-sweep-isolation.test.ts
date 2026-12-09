/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';

import {
	acquireFramescaperNativeServicesWriterLease,
	initializeFramescaperNativeServicesDatabase,
} from '../desktop/native-services-database.ts';
import { initializeFramescaperNativeServicesDatabaseV3 } from '../desktop/native-services-database-v3.ts';
import { createFramescaperNativeServicesNodePorts } from '../desktop/native-services-node-ports.ts';
import { FramescaperNativeRootRepository } from '../desktop/native-services-root-repository.ts';
import {
	FramescaperNativeWatchReconciler,
	FramescaperNativeWatchRepository,
} from '../desktop/native-services-watch-repository.ts';

const IDENTITY = { schemaFamily: 'framescaper', schemaVersion: 1 } as const;
const WORKSPACE = { ...IDENTITY, open: true, writable: true, binId: 'project-bin' as const };
const DIGEST = 'd'.repeat(64);

test('an unplugged watch folder leaves a healthy folder importing on the same sweeps', async (context) => {
	const scope = setup(context);
	const directory = await mkdtemp(join(tmpdir(), 'framescaper-watch-sweep-'));
	context.after(() => rm(directory, { recursive: true, force: true }));
	const disconnected = join(directory, 'removable');
	const available = join(directory, 'available');
	await mkdir(disconnected);
	await mkdir(available);
	await writeFile(join(available, 'camera.mov'), 'camera payload');
	let selected = disconnected;
	const ports = createFramescaperNativeServicesNodePorts({
		scratchRoot: directory, selectDirectory: async () => selected, now: () => 0,
	});
	for (const [index, path] of [disconnected, available].entries()) {
		selected = path;
		const root = await ports.selectRoot();
		assert.ok(root);
		scope.roots.authorize(root, scope.lease, 0);
		scope.addRule(String(index + 1).repeat(32), root.grantId);
	}
	await rename(disconnected, join(directory, 'unplugged'));
	const errors: unknown[] = [];
	const imported: string[] = [];
	const reconciler = new FramescaperNativeWatchReconciler({
		...scope.ports, scan: ports.watchScan, probe: ports.watchProbe,
		onEntryError: (error) => { errors.push(error); },
		importFile: async ({ entry }) => { imported.push(entry.name); return true; },
	});
	assert.equal((await reconciler.reconcile(0)).rules, 2);
	assert.equal((await reconciler.reconcile(2_000)).imports, 1);
	assert.deepEqual(imported, ['camera.mov']);
	assert.equal(errors.length, 2, 'each missing-root observation can be reported');
});

test('a disabled or revoked watch rule cannot offer bytes after its active probe returns', async (context) => {
	for (const revoke of [false, true]) {
		const scope = setup(context);
		const grantId = 'c'.repeat(32);
		const ruleId = 'f'.repeat(32);
		scope.roots.authorize({
			grantId, rootPath: '/authorized', volumeIdentity: 'volume', directoryIdentity: 'directory', authorizedAtMs: 0,
		}, scope.lease, 0);
		scope.addRule(ruleId, grantId);
		let entered!: () => void;
		const probeEntered = new Promise<void>((resolve) => { entered = resolve; });
		let release!: () => void;
		const releaseProbe = new Promise<void>((resolve) => { release = resolve; });
		let offers = 0;
		const reconciler = new FramescaperNativeWatchReconciler({
			...scope.ports,
			scan: async () => [{
				name: 'camera.mov', fileIdentity: 'camera', sizeBytes: 120,
				modifiedAtMs: 0, isDirectory: false, symbolicLink: false,
			}],
			probe: async () => {
				entered();
				await releaseProbe;
				return { succeeded: true, contentSha256: DIGEST };
			},
			importFile: async () => { offers += 1; return true; },
		});
		await reconciler.reconcile(0);
		const sweep = reconciler.reconcile(2_000);
		await probeEntered;
		if (revoke) scope.roots.revoke(grantId, 2_001, scope.lease);
		else scope.repository.setEnabled(ruleId, false, scope.lease, 2_001);
		release();
		assert.equal((await sweep).imports, 0);
		assert.equal(offers, 0);
		assert.equal(scope.repository.hasImported(ruleId, 'camera', DIGEST), false);
	}
});

test('a bulk watch sweep reads project state only for settled, readable, unrecorded files', async (context) => {
	const scope = setup(context);
	const grantId = 'c'.repeat(32);
	const ruleId = 'f'.repeat(32);
	scope.roots.authorize({
		grantId, rootPath: '/authorized', volumeIdentity: 'volume', directoryIdentity: 'directory', authorizedAtMs: 0,
	}, scope.lease, 0);
	scope.addRule(ruleId, grantId);
	scope.repository.recordImport(ruleId, 'camera-62', DIGEST, 0, scope.lease);
	const entries = Array.from({ length: 64 }, (_, index) => ({
		name: `camera-${index}.mov`, fileIdentity: `camera-${index}`, sizeBytes: 120,
		modifiedAtMs: 0, isDirectory: false, symbolicLink: false,
	}));
	let projectReads = 0;
	const offered: string[] = [];
	const reconciler = new FramescaperNativeWatchReconciler({
		...scope.ports, scan: async () => entries,
		probe: async (entry) => entry === entries[63]
			? { succeeded: false, contentSha256: null }
			: { succeeded: true, contentSha256: DIGEST },
		projectState: () => { projectReads += 1; return WORKSPACE; },
		importFile: async ({ entry }) => { offered.push(entry.name); return true; },
	});
	assert.equal((await reconciler.reconcile(0)).imports, 0);
	assert.equal(projectReads, 0);
	const second = await reconciler.reconcile(2_000);
	assert.equal(second.imports, 62);
	assert.equal(second.duplicates, 1);
	assert.equal(projectReads, 62);
	assert.deepEqual(offered, entries.slice(0, 62).map(({ name }) => name));
});

function setup(context: TestContext) {
	const database = new DatabaseSync(':memory:');
	context.after(() => { database.close(); });
	initializeFramescaperNativeServicesDatabase(database);
	initializeFramescaperNativeServicesDatabaseV3(database);
	const lease = acquireFramescaperNativeServicesWriterLease(database, {
		leaseId: 'watch-sweep', instanceId: 'watch', processId: 1, nowMs: 0,
	});
	const roots = new FramescaperNativeRootRepository(database);
	const repository = new FramescaperNativeWatchRepository(database);
	return {
		roots, repository, lease,
		ports: { roots, repository, lease: () => lease, projectState: () => WORKSPACE },
		addRule(ruleId: string, grantId: string) {
			return repository.create({
				...IDENTITY, ruleId, grantId, projectId: 'project-1', binId: 'project-bin',
				extensions: ['mov'], createdAtMs: 0,
			}, lease, 0);
		},
	};
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import test from 'node:test';

import { createAudacityXmlNode } from '../src/common/editor/audacity-binary-xml.js';
import { decodeAup4ProjectTree } from '../src/common/editor/aup4-conversion.js';
import { parseScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import { DesktopProjectWriteFences } from '../desktop/project-library-write-fence.ts';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from
	'../desktop/soundscaper-project-library-contract.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import { SoundscaperDesktopProjectLibraryMain } from
	'../desktop/soundscaper-project-library-main.ts';
import { registerSoundscaperDesktopProjectLibraryMainIpc } from
	'../desktop/soundscaper-project-library-main-ipc.ts';
import { createSoundscaperDesktopProjectLibraryMainPreloadBridge } from
	'../desktop/soundscaper-project-library-main-preload.ts';
import { assertSoundscaperDesktopFencedPublication, assertSoundscaperDesktopPublicationPreflight } from
	'../desktop/soundscaper-project-library-write-fence.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { importSoundscaperAudacityProject } from '../src/soundscaper/editor-audacity-project-import.ts';
import { snapshotSoundscaperDesktopProject } from '../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';

test('Soundscaper preload and main enforce exact and semantic fenced document checks', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-fence-ipc-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	let replaceAtCommit = false;
	let replacement: Promise<string> | null = null;
	let rival: ReturnType<SoundscaperDesktopProjectLibraryMain['openSession']> | null = null;
	const projectId = 'fenced-ipc-project';
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root,
		owner: { product: 'soundscaper', processId: 981, instanceId: 'fenced-ipc' },
		handshake,
		onLeaseLost: () => undefined,
		testControl: {
			leaseTtlMs: 30_000,
			renewIntervalMs: 5_000,
			checkpoint: (phase: 'prepared' | 'materialized' | 'committed' | 'complete') => {
				if (phase === 'materialized' && replaceAtCommit && rival) {
					replaceAtCommit = false;
					replacement = rival.claimProjectWriteFence(projectId);
				}
			},
		},
	});
	rival = main.openSession(handshake);
	const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();
	const rendererOwner = {};
	const event = {};
	const registration = registerSoundscaperDesktopProjectLibraryMainIpc({
		handle: (channel: string, handler: (event: unknown, request?: unknown) => unknown) => {
			handlers.set(channel, handler);
		},
		removeHandler: (channel: string) => { handlers.delete(channel); },
		ownerFor: () => rendererOwner,
		main,
	});
	const bridge = createSoundscaperDesktopProjectLibraryMainPreloadBridge({
		invoke: async (channel: string, request?: unknown) => {
			const handler = handlers.get(channel);
			if (!handler) throw new Error(`Missing desktop IPC handler: ${channel}`);
			return handler(event, request);
		},
	});
	try {
		await bridge.connect();
		const base = createSoundscaperProject({ id: projectId, title: 'Base', metadata: { comments: '音形.wav · '.repeat(16_384) } });
		await bridge.beginPublication({
			publicationId: '31'.repeat(24), expectedMetadataRevision: 0,
			expectedProject: null, project: base, bodies: [],
		});
		await bridge.finishPublication({ publicationId: '31'.repeat(24) });
		const document = JSON.stringify(base);
		const parse = JSON.parse;
		let persistedParses = 0;
		context.mock.method(JSON, 'parse', function(text: string, reviver?: Parameters<typeof JSON.parse>[1]) {
			if (text === document && new Error().stack?.includes('assertExpectedSoundscaperDocument')) persistedParses += 1;
			return parse(text, reviver) as unknown;
		});
		const oldFence = await bridge.claimProjectWriteFence(projectId);
		const currentFence = await bridge.claimProjectWriteFence(projectId);
		const next = { ...base, revision: 1, title: 'Next', updatedAt: new Date().toISOString() };
		assert.notEqual(oldFence, currentFence);
		assert.equal(await bridge.checkProjectWriteFence({
			projectId, writeFence: oldFence, expectedDocument: base,
		}), false);
		assert.equal(await bridge.checkProjectWriteFence({
			projectId, writeFence: currentFence, expectedDocument: base,
		}), true);
		assert.equal(persistedParses, 0, 'exact unchanged checks skip parsing the stored document');
		const reordered = Object.fromEntries(Object.entries(base).reverse());
		assert.notEqual(JSON.stringify(reordered), document);
		assert.equal(await bridge.checkProjectWriteFence({
			projectId, writeFence: currentFence, expectedDocument: reordered,
		}), true);
		assert.equal(persistedParses, 1, 'reordered keys use semantic comparison');
		await assert.rejects(() => beginFenced(bridge, '32'.repeat(24), base, next, oldFence), /write-fence/u);
		const stale = { ...base, title: 'Text' };
		assert.equal(Buffer.byteLength(JSON.stringify(stale)), Buffer.byteLength(document));
		await assert.rejects(() => beginFenced(bridge, '33'.repeat(24),
			stale, next, currentFence), /write-fence/u);
		assert.equal(persistedParses, 2);
		assert.equal((await bridge.readProjectBundle(projectId))?.document, document);
		replaceAtCommit = true;
		const revokedPublication = '34'.repeat(24);
		await beginFenced(bridge, revokedPublication, base, next, currentFence);
		await assert.rejects(() => bridge.finishPublication({ publicationId: revokedPublication }), /write-fence/u);
		assert.ok(replacement);
		const replacementFence = await replacement;
		assert.notEqual(replacementFence, currentFence);
		assert.equal((await bridge.readProjectBundle(projectId))?.document, document);
		await beginFenced(bridge, '35'.repeat(24), base, next, replacementFence);
		const committed = await bridge.finishPublication({ publicationId: '35'.repeat(24) });
		assert.equal(committed.document, JSON.stringify(next));
		assert.equal(persistedParses, 2, 'exact changed saves skip parsing in preflight and commit');
		const deleted = await bridge.deleteProject({
			projectId,
			expectedMetadataRevision: committed.metadataRevision,
			expectedProject: {
				projectRevision: committed.project.projectRevision,
				projectSha256: committed.project.sha256,
			},
		});
		assert.equal(deleted.deleted, true);
		assert.equal(await bridge.checkProjectWriteFence({
			projectId, writeFence: replacementFence, expectedDocument: next,
		}), false);

		await context.test('an imported Audacity project with a large opaque record can pass the close save check', async () => {
			const bytes = new Uint8Array(128 * 1024).fill(0xa5);
			const tree = createAudacityXmlNode('project', [], [{ kind: 'blob', name: 'vendor-state', value: bytes }]);
			const decoded = await decodeAup4ProjectTree(tree, async () => null);
			const project = importSoundscaperAudacityProject(decoded.project);
			const publicationId = '36'.repeat(24);
			const writeFence = await bridge.claimProjectWriteFence(project.id);
			const fenceCheck = { projectId: project.id, writeFence, expectedDocument: project };
			assert.equal(await bridge.checkProjectWriteFence(fenceCheck), false, 'a valid expected document can reach main');
			const snapshot = snapshotSoundscaperDesktopProject(SOUNDSCAPER_PROJECT_RUNTIME_PROFILE, project);
			await bridge.beginPublication({ publicationId, expectedMetadataRevision: deleted.metadataRevision,
				expectedProject: null, project: snapshot.project, bodies: [] });
			const saved = await bridge.finishPublication({ publicationId });
			assert.equal(saved.document, snapshot.document, 'renderer and main attest the same bytes');
			const reopened = await bridge.readProjectBundle(project.id);
			assert.ok(reopened);
			assert.deepEqual(parseScapeProjectDocument(reopened.document), project, 'opaque bytes survive save and reopen');
			assert.equal(await bridge.checkProjectWriteFence(fenceCheck), true);
			const reordered = Object.fromEntries(Object.entries(project).reverse());
			assert.equal(await bridge.checkProjectWriteFence({ ...fenceCheck, expectedDocument: reordered }), true);
			const staleProject = { ...project, title: 'Different title' };
			assert.equal(await bridge.checkProjectWriteFence({ ...fenceCheck, expectedDocument: staleProject }), false);
			const edited = { ...project, title: 'Edited Audacity project', revision: 1 };
			const saveId = '37'.repeat(24);
			await beginFenced(bridge, saveId, reordered, edited, writeFence);
			const updated = await bridge.finishPublication({ publicationId: saveId });
			assert.deepEqual(parseScapeProjectDocument(updated.document), edited);
			const copy = await bridge.duplicateProject({
				sourceProjectId: project.id, copyProjectId: 'audacity-binary-copy', title: 'Copy',
				timestamp: '2026-01-01T00:00:00.000Z', duplicateOperationId: '38'.repeat(24),
				expectedMetadataRevision: updated.metadataRevision,
				expectedSource: { projectRevision: updated.project.projectRevision, projectSha256: updated.project.sha256 },
			});
			assert.deepEqual((parseScapeProjectDocument(copy.document) as typeof project).opaqueExtensions, project.opaqueExtensions);
		});
	} finally {
		await registration.dispose();
		await rival.close();
		await main.close();
		await rm(root, { recursive: true, force: true });
	}
});

test('ordinary native Saves reuse their SQLite statements while checking live blockers and predecessors', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-save-preflight-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-save-preflight' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => { await rm(appDataPath, { recursive: true, force: true }); throw error; });
	context.after(async () => {
		try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	const statements = Object.getPrototypeOf(database.prepare('SELECT 1')) as StatementSync;
	const prepare = DatabaseSync.prototype.prepare;
	const get = statements.get;
	const reads = { preflight: 0, predecessor: 0 };
	const preparations = { preflight: 0, predecessor: 0 };
	const count = (counts: typeof reads, sql: string) => {
		if (sql.includes('END AS blocker')) counts.preflight++;
		if (sql.includes('SELECT document_json FROM project_revisions')) counts.predecessor++;
	};
	const preparation = context.mock.method(DatabaseSync.prototype, 'prepare', function(this: DatabaseSync, sql: string) {
		count(preparations, sql);
		return prepare.call(this, sql);
	});
	const reading = context.mock.method(statements, 'get', function(this: StatementSync, ...args: Parameters<typeof get>) {
		count(reads, this.sourceSQL);
		return get.call(this, ...args);
	});
	const base = createSoundscaperProject({ id: 'real-save-preflight', title: 'Revision 0' });
	const writeFence = await session.claimProjectWriteFence(base.id);
	let latest: Awaited<ReturnType<typeof session.finishPublication>> | undefined;
	let document = base;
	const save = async (revision: number) => {
		const next = { ...base, revision, title: `Revision ${String(revision)}` };
		const publicationId = revision.toString(16).padStart(48, 'a');
		await session.beginPublication({
			publicationId, expectedMetadataRevision: latest?.metadataRevision ?? 0, project: next, bodies: [],
			expectedProject: latest ? { projectRevision: latest.project.projectRevision, projectSha256: latest.project.sha256 } : null,
			...(latest ? { writeFence, expectedDocument: document } : {}),
		});
		latest = await session.finishPublication({ publicationId });
		document = next;
		assert.equal(latest.document, JSON.stringify(next));
	};
	try {
		for (let revision = 0; revision < 6; revision++) {
			await save(revision);
			assert.equal(await session.checkProjectWriteFence({ projectId: base.id, writeFence, expectedDocument: document }), true);
		}
	} finally {
		reading.mock.restore();
		preparation.mock.restore();
	}
	assert.deepEqual(await session.readProjectBundle(base.id), latest);
	const blockBody = database.prepare('UPDATE publication_journal SET state = ? WHERE project_id = ? AND project_revision = 5');
	const removeMetadata = database.prepare('DELETE FROM metadata_journal WHERE transaction_id = ?');
	const removeOccupied = database.prepare('DELETE FROM project_revisions WHERE project_id = ? AND project_revision = 6');
	const metadataId = 'preflight-control';
	try {
		database.prepare(`INSERT INTO project_revisions
			(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
			SELECT project_id, 6, project_sha256, entry_id, relative_file || '.occupied', byte_length, document_json, published_at_ms
			FROM project_revisions WHERE project_id = ? AND project_revision = 5`).run(base.id);
		database.prepare(`INSERT INTO metadata_journal
			(transaction_id, state, previous_revision, previous_json, previous_digest, next_revision, next_json, next_digest,
			lease_id, fencing_token, created_at_ms)
			SELECT ?, 'prepared', revision, json, digest, revision + 1, json, digest, lease_id, fencing_token, published_at_ms
			FROM library_metadata CROSS JOIN library_lease`).run(metadataId);
		assert.equal(blockBody.run('prepared', base.id).changes, 1);
		await assert.rejects(save(6), /publication recovery is required/u);
		blockBody.run('complete', base.id);
		await assert.rejects(save(6), /metadata recovery is required before body publication/u);
		removeMetadata.run(metadataId);
		await assert.rejects(save(6), /next project revision is occupied/u);
		assert.equal((await session.readProjectBundle(base.id))?.document, JSON.stringify(document));
	} finally {
		blockBody.run('complete', base.id);
		removeMetadata.run(metadataId);
		removeOccupied.run(base.id);
	}
	await save(6);
	assert.deepEqual(await session.readProjectBundle(base.id), latest);
	assert.deepEqual(reads, { preflight: 6, predecessor: 16 });
	assert.deepEqual(preparations, { preflight: 1, predecessor: 1 });
});

test('native write-fence statements follow a reopened SQLite connection', () => {
	using database = new DatabaseSync(':memory:');
	const project = createSoundscaperProject({ id: 'reopened-fence', title: 'The exact predecessor' });
	const serialized = JSON.stringify(project);
	const fences = new DesktopProjectWriteFences();
	const conditional = { fences, token: fences.claim(project.id), expectedDocument: { document: project, serialized } };
	const insert = () => database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, 0, ?, 'fenced-entry', 'fenced-entry/0.json', ?, ?, 0)`).run(
		project.id, 'a'.repeat(64), Buffer.byteLength(serialized), serialized,
	);
	const preflight = () => assertSoundscaperDesktopPublicationPreflight(database, project.id, 0);
	const predecessor = () => assertSoundscaperDesktopFencedPublication(database, project.id, conditional, 0);
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	insert();
	assert.throws(preflight, /revision is occupied/u);
	predecessor();
	database.close();
	database.open();
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	preflight();
	assert.throws(predecessor, /lost its expected document/u);
	insert();
	assert.throws(preflight, /revision is occupied/u);
	predecessor();
});

async function beginFenced(
	bridge: ReturnType<typeof createSoundscaperDesktopProjectLibraryMainPreloadBridge>,
	publicationId: string,
	expectedDocument: unknown,
	project: unknown,
	writeFence: string,
) {
	const current = await bridge.readProjectBundle(String((project as { id: unknown }).id));
	assert.ok(current);
	return bridge.beginPublication({
		publicationId,
		expectedMetadataRevision: current.metadataRevision,
		expectedProject: {
			projectRevision: current.project.projectRevision,
			projectSha256: current.project.sha256,
		},
		project,
		bodies: [],
		writeFence,
		expectedDocument,
	});
}

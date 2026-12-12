/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
} from '../desktop/soundscaper-project-library-contract.ts'
import {
	initializeSoundscaperDesktopProjectLibraryDatabase,
} from '../desktop/soundscaper-project-library-database.ts'
import { SoundscaperDesktopProjectLibraryMain } from
	'../desktop/soundscaper-project-library-main.ts'
import {
	SoundscaperNativePluginStateStore,
	type SoundscaperNativePluginStateBodyDescriptor,
} from '../desktop/soundscaper-native-plugin-state-store.ts'
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts'
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts'

test('native state referenced only by a named snapshot survives reclamation', (context) => {
	const database = new DatabaseSync(':memory:')
	context.after(() => { database.close() })
	initializeSoundscaperDesktopProjectLibraryDatabase(database)
	const store = new SoundscaperNativePluginStateStore(database)
	const retained = store.put(Uint8Array.of(7)), orphan = store.put(Uint8Array.of(8))
	let document = applySoundscaperProjectCommand(project('snapshots', 0, retained), {
		type: 'project/snapshot-create', id: 'snapshot', name: 'Before removing plug-in', createdAt: '2026-11-16T12:00:00.000Z',
	})
	document = applySoundscaperProjectCommand(document, { type: 'native-plugin-state/remove', instanceId: 'native-instance-1' })
	insertRevision(database, document)
	assert.equal(store.reclaimUnreferencedProjectStateBodies(), 1)
	assert.equal(store.has(retained.bodyId), true)
	assert.equal(store.has(orphan.bodyId), false)
})

test('native plug-in state reclamation preserves every retained project revision', (context) => {
	const database = new DatabaseSync(':memory:')
	context.after(() => { database.close() })
	initializeSoundscaperDesktopProjectLibraryDatabase(database)
	const store = new SoundscaperNativePluginStateStore(database)
	const historical = store.put(Uint8Array.from([1]))
	const current = store.put(Uint8Array.from([2]))
	const orphan = store.put(Uint8Array.from([3]))
	insertRevision(database, project('plugin-project', 0, historical))
	insertRevision(database, project('plugin-project', 1, current))

	assert.equal(store.reclaimUnreferencedProjectStateBodies(), 1)
	assert.equal(store.has(historical.bodyId), true,
		'a retained historical revision may still be needed for recovery')
	assert.equal(store.has(current.bodyId), true)
	assert.equal(store.has(orphan.bodyId), false)

	database.prepare(`
		DELETE FROM project_revisions WHERE project_id = ? AND project_revision = ?
	`).run('plugin-project', 0)
	assert.equal(store.reclaimUnreferencedProjectStateBodies(), 1)
	assert.equal(store.has(historical.bodyId), false,
		'a state body becomes collectible only after its last durable revision retires')
	assert.equal(store.has(current.bodyId), true)

	const failSafe = store.put(Uint8Array.from([5]))
	database.prepare(`
		UPDATE project_revisions SET document_json = '{' WHERE project_revision = 1
	`).run()
	assert.throws(() => store.reclaimUnreferencedProjectStateBodies(), /document is invalid/iu)
	assert.equal(store.has(failSafe.bodyId), true,
		'a malformed retained authority must fail closed before deleting any body')
})

test('saving an existing native plug-in state rejects changed persisted bytes', (context) => {
	const database = new DatabaseSync(':memory:')
	context.after(() => { database.close() })
	initializeSoundscaperDesktopProjectLibraryDatabase(database)
	const store = new SoundscaperNativePluginStateStore(database)
	const bytes = Uint8Array.from([1, 2, 3])
	const body = store.put(bytes)
	assert.deepEqual(store.put(bytes), body, 'unchanged content remains idempotent')

	database.prepare('UPDATE native_plugin_state_bodies SET bytes = ? WHERE body_id = ?')
		.run(Uint8Array.from([9, 8, 7]), body.bodyId)
	assert.throws(() => store.put(bytes), /collides with different persisted bytes/iu)
	assert.throws(() => store.read(body.bodyId), /failed its content digest/iu,
		'saving must not silently replace the damaged body')
})

test('reading plug-in state refuses bytes bound to a different content address', (context) => {
	const database = new DatabaseSync(':memory:')
	context.after(() => { database.close() })
	initializeSoundscaperDesktopProjectLibraryDatabase(database)
	const store = new SoundscaperNativePluginStateStore(database)
	const body = store.put(Uint8Array.of(7))
	const wrongId = `native-plugin-state:${'b'.repeat(64)}`
	database.exec('PRAGMA ignore_check_constraints = ON')
	database.prepare('UPDATE native_plugin_state_bodies SET body_id = ? WHERE body_id = ?').run(wrongId, body.bodyId)
	assert.throws(() => store.read(wrongId), /failed its content digest/iu)
})

test('an empty plug-in state store needs no project document reads for reclamation', (context) => {
	const database = new DatabaseSync(':memory:')
	context.after(() => { database.close() })
	initializeSoundscaperDesktopProjectLibraryDatabase(database)
	const store = new SoundscaperNativePluginStateStore(database)
	insertRevision(database, project('cold-start', 0, store.put(Uint8Array.of(7))))
	database.exec("DELETE FROM native_plugin_state_bodies; UPDATE project_revisions SET document_json = '{'")
	assert.equal(store.reclaimUnreferencedProjectStateBodies(), 0)
})

test('Soundscaper desktop startup reclaims state left outside durable projects', async (context) => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-native-state-gc-'))
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath)
	await mkdir(paths.libraryRoot, { recursive: true })
	const database = new DatabaseSync(paths.databasePath)
	initializeSoundscaperDesktopProjectLibraryDatabase(database)
	const body = new SoundscaperNativePluginStateStore(database).put(Uint8Array.from([4]))
	database.close()

	const main = SoundscaperDesktopProjectLibraryMain.start({
		appDataPath,
		owner: { product: 'soundscaper', processId: 1, instanceId: 'native-state-gc' },
		handshake: createSoundscaperDesktopProjectLibraryHandshake(),
		onLeaseLost: () => undefined,
		testControl: null,
	})
	context.after(async () => {
		try { await (await main).close() }
		finally { await rm(appDataPath, { recursive: true, force: true }) }
	})

	assert.equal((await main).readNativePluginState(body.bodyId), null)
})

test('desktop startup scans each retained project once when completed journals match', async context => {
	const fixture = await publishedPluginHistory(context, 6, '音形.wav · '.repeat(65_536))
	const reads = observeReclamationDocuments(context)
	const { main, session } = await fixture.open()
	assert.equal(reads.length, fixture.documents.length)
	for (const document of fixture.documents) assert.equal(reads.filter(read => read === document).length, 1)
	assert.ok(main.readNativePluginState(fixture.retained.bodyId))
	assert.ok(main.readNativePluginState(fixture.historical.bodyId))
	assert.equal(main.readNativePluginState(fixture.journalOnly.bodyId), null)
	assert.equal(main.readNativePluginState(fixture.orphan.bodyId), null)
	assert.equal((await session.readProjectBundle('plugin-history'))?.document, fixture.documents.at(-1))
})

test('desktop startup retains state from divergent and journal-only project revisions', async context => {
	const fixture = await publishedPluginHistory(context, 3)
	const original = fixture.documents[0]!
	const changed = original.replaceAll(fixture.retained.sha256, fixture.journalOnly.sha256)
	assert.notEqual(changed, original)
	assert.equal(Buffer.byteLength(changed), Buffer.byteLength(original))
	{
		using database = new DatabaseSync(fixture.paths.databasePath)
		assert.equal(database.prepare("UPDATE publication_journal SET project_json = ? WHERE project_revision = 0 AND state = 'complete'")
			.run(changed).changes, 1)
		assert.equal(database.prepare('DELETE FROM project_revisions WHERE project_revision = 1').run().changes, 1)
	}
	const { main, session } = await fixture.open()
	assert.ok(main.readNativePluginState(fixture.retained.bodyId))
	assert.ok(main.readNativePluginState(fixture.historical.bodyId))
	assert.ok(main.readNativePluginState(fixture.journalOnly.bodyId))
	assert.equal(main.readNativePluginState(fixture.orphan.bodyId), null)
	assert.equal((await session.readProjectBundle('plugin-history'))?.document, fixture.documents.at(-1))
})

test('pending and differently identified journal documents still pass through reclamation validation', async context => {
	const fixture = await publishedPluginHistory(context, 2)
	using database = new DatabaseSync(fixture.paths.databasePath)
	database.exec(`
		UPDATE publication_journal SET state = 'materialized', completed_at_ms = NULL WHERE project_revision = 0;
		UPDATE publication_journal SET project_relative_file = 'different-revision.json' WHERE project_revision = 1;
	`)
	const reads = observeReclamationDocuments(context)
	const store = new SoundscaperNativePluginStateStore(database)
	assert.equal(store.reclaimUnreferencedProjectStateBodies(), 2)
	assert.equal(reads.length, fixture.documents.length * 2)
	for (const document of fixture.documents) assert.equal(reads.filter(read => read === document).length, 2)
	assert.equal(store.has(fixture.orphan.bodyId), false)

	const failSafe = store.put(Uint8Array.of(5))
	database.exec("UPDATE publication_journal SET project_json = '{' WHERE project_revision = 1")
	assert.throws(() => store.reclaimUnreferencedProjectStateBodies(), /document is invalid/iu)
	assert.equal(database.isTransaction, false)
	assert.equal(store.has(failSafe.bodyId), true)
	assert.equal(store.has(fixture.retained.bodyId), true)
	assert.equal(store.has(fixture.historical.bodyId), true)
})

function observeReclamationDocuments(context: test.TestContext): string[] {
	const reads: string[] = []
	const parse = JSON.parse
	context.mock.method(JSON, 'parse', (document: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (new Error().stack?.includes('referencedProjectStateBodyIds')) reads.push(document)
		return parse(document, reviver) as unknown
	})
	return reads
}

async function publishedPluginHistory(context: test.TestContext, count: number, comments = '') {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-native-state-history-'))
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath)
	const handshake = createSoundscaperDesktopProjectLibraryHandshake()
	const owners: SoundscaperDesktopProjectLibraryMain[] = []
	context.after(async () => {
		try { for (const owner of owners) await owner.close() }
		finally { await rm(appDataPath, { recursive: true, force: true }) }
	})
	const open = async () => {
		const main = await SoundscaperDesktopProjectLibraryMain.start({
			appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: `native-state-history-${owners.length}` },
			onLeaseLost: () => undefined, testControl: null,
		})
		owners.push(main)
		return { main, session: main.openSession(handshake) }
	}
	const { main, session } = await open()
	const retained = main.persistNativePluginState(Uint8Array.of(1))
	const historical = main.persistNativePluginState(Uint8Array.of(2))
	const journalOnly = main.persistNativePluginState(Uint8Array.of(3))
	const orphan = main.persistNativePluginState(Uint8Array.of(4))
	const documents: string[] = []
	let expectedProject: { projectRevision: number; projectSha256: string } | null = null
	for (let revision = 0; revision < count; revision += 1) {
		const base = project('plugin-history', revision, revision === 1 ? historical : retained)
		const publicationId = revision.toString(16).padStart(48, 'a')
		await session.beginPublication({ publicationId, expectedMetadataRevision: revision, expectedProject,
			project: { ...base, metadata: { ...base.metadata, comments } }, bodies: [] })
		const saved = await session.finishPublication({ publicationId })
		documents.push(saved.document)
		expectedProject = { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 }
	}
	await main.close()
	return { paths, retained, historical, journalOnly, orphan, open, documents }
}

function project(
	id: string,
	revision: number,
	stateBody: Readonly<SoundscaperNativePluginStateBodyDescriptor>,
) {
	return createSoundscaperProject({
		id,
		revision,
		nativePluginStates: [{
			instanceId: 'native-instance-1',
			format: 'vst3',
			stablePluginId: 'org.example.plugin',
			binarySha256: 'a'.repeat(64),
			stateBody,
			enabled: true,
			bypassed: false,
			continuity: 'live',
			latencySamples: 0,
		}],
	})
}

function insertRevision(
	database: DatabaseSync,
	projectValue: ReturnType<typeof project>,
): void {
	const document = JSON.stringify(projectValue)
	database.prepare(`
		INSERT INTO project_revisions (
			project_id, project_revision, project_sha256, entry_id, relative_file,
			byte_length, document_json, published_at_ms
		) VALUES (?, ?, ?, ?, ?, ?, ?, 0)
	`).run(
		projectValue.id,
		projectValue.revision,
		String(projectValue.revision).padStart(64, '0'),
		`entry-${String(projectValue.revision)}`,
		`${String(projectValue.revision)}.json`,
		Buffer.byteLength(document),
		document,
	)
}

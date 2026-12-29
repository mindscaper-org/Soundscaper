/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createTestTempDirectory } from './helpers/soundscaper-test-temp-directory.ts';
import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
	DESKTOP_PROJECT_LIBRARY_DATABASE_VERSION,
} from '../desktop/soundscaper-project-library-contract.ts'
import {
	initializeSoundscaperDesktopProjectLibraryDatabase,
} from '../desktop/soundscaper-project-library-database.ts'
import { SoundscaperDesktopProjectLibraryMain } from
	'../desktop/soundscaper-project-library-main.ts'
import { SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS } from '../desktop/soundscaper-project-library-main-channels.ts'
import { registerSoundscaperDesktopProjectLibraryMainIpc } from '../desktop/soundscaper-project-library-main-ipc.ts'
import { SoundscaperDesktopProjectLibraryPublicationHost } from '../desktop/soundscaper-project-library-publication-host.ts'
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

test('desktop startup reuses validated plug-in states when only named snapshots retain their bytes', async context => {
	const appDataPath = await createTestTempDirectory(context, 'soundscaper-snapshot-state-history-')
	const handshake = createSoundscaperDesktopProjectLibraryHandshake()
	const open = () => SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'snapshot-state-history' },
		onLeaseLost: () => undefined, testControl: null,
	})
	let main = await open()
	try {
		const bytes = Uint8Array.of(0, 0x80, 0xff, 1)
		const retained = main.persistNativePluginState(bytes)
		const orphan = main.persistNativePluginState(Uint8Array.of(2))
		const source = main.openSession(handshake)
		let document = project('native-snapshot-history', 0, retained)
		for (let index = 0; index < 16; index += 1) {
			document = applySoundscaperProjectCommand(document, { type: 'project/snapshot-create', id: `take-${String(index)}`,
				name: `Saved Take ${String(index)}`, createdAt: '2026-12-01T10:00:00.000Z' })
		}
		document = applySoundscaperProjectCommand(document, { type: 'native-plugin-state/remove', instanceId: 'native-instance-1' })
		assert.deepEqual(document.nativePluginStates, [])
		const publicationId = 'c'.repeat(48)
		await source.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project: document, bodies: [] })
		const saved = await source.finishPublication({ publicationId })
		await main.close()

		const keys = Reflect.ownKeys
		let normalized = 0
		const observe = context.mock.method(Reflect, 'ownKeys', (value: object) => {
			if (Object.getOwnPropertyDescriptor(value, 'instanceId')?.value === 'native-instance-1'
				&& new Error().stack?.includes('normalizeSoundscaperNativePluginStates')) normalized++
			return keys(value)
		})
		main = await open().finally(() => observe.mock.restore())
		assert.equal(normalized, 16, 'each saved state needs its document validation once')
		assert.deepEqual(main.readNativePluginState(retained.bodyId)?.bytes, bytes)
		assert.equal(main.readNativePluginState(orphan.bodyId), null)
		assert.deepEqual(await main.openSession(handshake).readProjectBundle(document.id), saved)

		const unverified = main.persistNativePluginState(Uint8Array.of(3))
		await main.close()
		using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath)
		const invalid = saved.document.replace('"latencySamples":0', '"latencySamples":-1')
		assert.notEqual(invalid, saved.document)
		database.prepare('UPDATE project_revisions SET document_json = ? WHERE project_id = ?').run(invalid, document.id)
		main = await open()
		assert.deepEqual(main.readNativePluginState(unverified.bodyId)?.bytes, Uint8Array.of(3))
		const state = new SoundscaperNativePluginStateStore(database)
		assert.throws(() => state.reclaimUnreferencedProjectStateBodies(), /plug-in latency is outside its admitted bounds/u)
		assert.deepEqual(state.read(retained.bodyId)?.bytes, bytes)
		assert.equal(state.has(unverified.bodyId), true)
	} finally { await main.close() }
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

test('admitted native plug-in state writes refuse a replaced writer before its heartbeat', async context => {
	const { paths, handshake, open, elapse } = await nativeStateWriters(context)
	const first = await open('initial-state-owner')
	const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>()
	const registration = registerSoundscaperDesktopProjectLibraryMainIpc({
		main: first, ownerFor: (event: unknown) => event,
		handle: (channel: string, handler: (event: unknown, value?: unknown) => unknown) => { handlers.set(channel, handler) },
		removeHandler: (channel: string) => { handlers.delete(channel) },
	})
	try {
		const owner = {}
		const channels = SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS
		await handlers.get(channels.handshake)!(owner, handshake)
		const persist = handlers.get(channels.persistNativePluginState)!
		const read = handlers.get(channels.readNativePluginState)!
		const activeBytes = Uint8Array.of(1, 2, 3, 4)
		const active = persist(owner, activeBytes) as SoundscaperNativePluginStateBodyDescriptor
		assert.deepEqual(persist(owner, activeBytes), active)
		assert.deepEqual(read(owner, active.bodyId), { ...active, bytes: activeBytes })
		assert.throws(() => persist({}, activeBytes), /handshake/u)

		elapse()
		const second = await open('replacement-state-owner')
		assert.equal(second.snapshot().writer.tookOverStaleLease, true)
		assert.equal(second.snapshot().writer.fencingToken, first.snapshot().writer.fencingToken + 1)
		assert.equal(first.snapshot().fenced, false)
		const losingBytes = Uint8Array.of(9, 8, 7, 6)
		assert.throws(() => persist(owner, losingBytes), /writer lease no longer owns its fence/u)
		using database = new DatabaseSync(paths.databasePath)
		const losingSha256 = createHash('sha256').update(losingBytes).digest('hex')
		assert.equal(database.prepare('SELECT bytes FROM native_plugin_state_bodies WHERE sha256 = ?').get(losingSha256), undefined)
		const current = second.persistNativePluginState(losingBytes)
		assert.equal(current.sha256, losingSha256)
		assert.deepEqual(second.persistNativePluginState(losingBytes), current)
		assert.deepEqual(second.readNativePluginState(current.bodyId), { ...current, bytes: losingBytes })
	} finally {
		await registration.dispose()
	}
})

test('native plug-in state persistence rolls back an interrupted insert and refuses an expired writer', async context => {
	const { paths, open, elapse } = await nativeStateWriters(context)
	const main = await open('native-state-rollback')
	using database = new DatabaseSync(paths.databasePath)
	const stored = database.prepare('SELECT bytes FROM native_plugin_state_bodies WHERE sha256 = ?')
	const bytes = Uint8Array.of(5, 6, 7)
	const digest = createHash('sha256').update(bytes).digest('hex')
	database.exec(`CREATE TRIGGER refuse_native_state AFTER INSERT ON native_plugin_state_bodies
		BEGIN SELECT RAISE(FAIL, 'native state insert interrupted'); END;`)
	try {
		assert.throws(() => main.persistNativePluginState(bytes), /native state insert interrupted/u)
		assert.equal(stored.get(digest), undefined)
	} finally {
		database.exec('DROP TRIGGER refuse_native_state')
	}
	const persisted = main.persistNativePluginState(bytes)
	assert.deepEqual(stored.get(digest)?.bytes, bytes)
	assert.deepEqual(main.readNativePluginState(persisted.bodyId), { ...persisted, bytes })

	const refused = Uint8Array.of(10, 11)
	const refusedSha256 = createHash('sha256').update(refused).digest('hex')
	database.exec(`PRAGMA user_version = ${String(DESKTOP_PROJECT_LIBRARY_DATABASE_VERSION + 1)}`)
	try { assert.throws(() => main.persistNativePluginState(refused), /database identity is invalid/u) }
	finally { database.exec(`PRAGMA user_version = ${String(DESKTOP_PROJECT_LIBRARY_DATABASE_VERSION)}`) }
	assert.equal(stored.get(refusedSha256), undefined)

	elapse()
	assert.equal(main.snapshot().fenced, false)
	assert.throws(() => main.persistNativePluginState(refused), /writer lease no longer owns its fence/u)
	assert.equal(stored.get(refusedSha256), undefined)
	assert.deepEqual(main.readNativePluginState(persisted.bodyId), { ...persisted, bytes })
})

test('a replaced startup leaves native plug-in state owned by the new writer intact', async context => {
	const { open, elapse } = await nativeStateWriters(context)
	let notifyPaused!: () => void
	let releaseStartup!: () => void
	const paused = new Promise<void>(resolve => { notifyPaused = resolve })
	const resume = new Promise<void>(resolve => { releaseStartup = resolve })
	const reclaimStorage = SoundscaperDesktopProjectLibraryPublicationHost.prototype.reclaimStorage
	let holdFirst = true
	context.mock.method(SoundscaperDesktopProjectLibraryPublicationHost.prototype, 'reclaimStorage', async function (
		this: SoundscaperDesktopProjectLibraryPublicationHost,
	) {
		const result = await reclaimStorage.call(this)
		if (holdFirst) {
			holdFirst = false
			notifyPaused()
			await resume
		}
		return result
	})
	const replaced = open('replaced-startup')
	try {
		await Promise.race([paused, replaced])
		elapse()
		const current = await open('replacement-startup')
		assert.equal(current.snapshot().writer.tookOverStaleLease, true)
		const bytes = Uint8Array.of(9, 3, 5, 1)
		const receipt = current.persistNativePluginState(bytes)
		releaseStartup()
		await replaced.catch(() => undefined)
		assert.deepEqual(current.readNativePluginState(receipt.bodyId), { ...receipt, bytes })
		await assert.rejects(replaced, /writer lease no longer owns its fence/u)
	} finally {
		releaseStartup()
		await replaced.catch(() => undefined)
	}
})

async function nativeStateWriters(context: test.TestContext) {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-native-state-lease-'))
	const handshake = createSoundscaperDesktopProjectLibraryHandshake()
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath)
	const instances: SoundscaperDesktopProjectLibraryMain[] = []
	const leaseTtlMs = 30_000
	let now = Date.now()
	context.mock.method(Date, 'now', () => now)
	context.after(async () => {
		try { for (const main of instances.reverse()) await main.close() }
		finally { await rm(appDataPath, { recursive: true, force: true }) }
	})
	return {
		paths, handshake,
		elapse: () => { now += leaseTtlMs + 1 },
		async open(instanceId: string) {
			const main = await SoundscaperDesktopProjectLibraryMain.start({
				appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId },
				onLeaseLost: () => undefined, testControl: { leaseTtlMs, renewIntervalMs: 10_000, checkpoint: null },
			})
			instances.push(main)
			return main
		},
	}
}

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

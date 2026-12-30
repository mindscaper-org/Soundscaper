/* SPDX-License-Identifier: AGPL-3.0-only */
import { readSessionSnapshots } from '../src/common/editor/session-snapshots.ts';

import { createHash } from 'node:crypto'
import type { DatabaseSync, StatementSync } from 'node:sqlite'

import {
	validateSoundscaperDesktopCurrentProject,
} from './soundscaper-project-library-current-project.ts'
import { isSafeIntegerInRange } from '../src/common/foundation/safe-integer-range.ts';

export const SOUNDSCAPER_NATIVE_PLUGIN_STATE_BODY_MAXIMUM_BYTES = 16 * 1024 * 1024
// SQLite statement handles can retain their last bound BLOBs until finalized.
const MAXIMUM_CACHED_WRITE_BODY_BYTES = 256 * 1024
const INSERT_BODY = `
	INSERT OR IGNORE INTO native_plugin_state_bodies
	(body_id, sha256, byte_length, bytes, created_at_ms)
	VALUES (?, ?, ?, ?, ?)
`
const SELECT_EXACT_BODY = `
	SELECT 1 FROM native_plugin_state_bodies
	WHERE body_id = ? AND sha256 = ? AND byte_length = ? AND bytes = ?
`

export interface SoundscaperNativePluginStateBodyDescriptor {
	readonly kind: 'native-plugin-state'
	readonly bodyId: string
	readonly byteLength: number
	readonly sha256: string
}

export interface SoundscaperNativePluginStateBodyRecord extends
	SoundscaperNativePluginStateBodyDescriptor {
	readonly bytes: Uint8Array
}

/** Content-addressed opaque-state custody owned by desktop library V11. */
export class SoundscaperNativePluginStateStore {
	readonly #database: DatabaseSync
	#insertBody: StatementSync | undefined
	#selectExactBody: StatementSync | undefined
	#selectBody: StatementSync | undefined

	constructor(database: DatabaseSync) {
		this.#database = database
	}

	put(value: unknown, now: number = Date.now()): Readonly<SoundscaperNativePluginStateBodyDescriptor> {
		const bytes = ordinaryBytes(value)
		const sha256 = createHash('sha256').update(bytes).digest('hex')
		const descriptor = descriptorFor(sha256, bytes.byteLength)
		const cacheStatements = bytes.byteLength <= MAXIMUM_CACHED_WRITE_BODY_BYTES
		const insert = cacheStatements
			? (this.#insertBody ??= this.#database.prepare(INSERT_BODY))
			: this.#database.prepare(INSERT_BODY)
		if (insert.run(descriptor.bodyId, sha256, bytes.byteLength, bytes, timestamp(now)).changes === 1) return descriptor
		const selectExact = cacheStatements
			? (this.#selectExactBody ??= this.#database.prepare(SELECT_EXACT_BODY))
			: this.#database.prepare(SELECT_EXACT_BODY)
		if (selectExact.get(descriptor.bodyId, sha256, bytes.byteLength, bytes) === undefined) {
			throw new Error('The native plug-in state body collides with different persisted bytes.')
		}
		return descriptor
	}

	has(bodyId: unknown): boolean {
		const id = stateBodyId(bodyId)
		return this.#database.prepare(
			'SELECT 1 AS present FROM native_plugin_state_bodies WHERE body_id = ?',
		).get(id)?.present === 1
	}

	read(bodyId: unknown): Readonly<SoundscaperNativePluginStateBodyRecord> | null {
		const id = stateBodyId(bodyId)
		const row = this.#readBodyRow(id)
		if (!row) return null
		if (typeof row.sha256 !== 'string' || typeof row.byte_length !== 'number'
			|| !(row.bytes instanceof Uint8Array)) {
			throw new Error('The persisted native plug-in state body has an invalid row shape.')
		}
		const bytes = row.bytes
		const descriptor = descriptorFor(row.sha256, row.byte_length)
		if (descriptor.bodyId !== id || bytes.byteLength !== descriptor.byteLength
			|| createHash('sha256').update(bytes).digest('hex') !== descriptor.sha256) {
			throw new Error('The persisted native plug-in state body failed its content digest.')
		}
		return Object.freeze({ ...descriptor, bytes })
	}

	#readBodyRow(id: string) {
		const select = this.#selectBody ??= this.#database.prepare(`
			SELECT sha256, byte_length, bytes FROM native_plugin_state_bodies WHERE body_id = ?
		`)
		return select.get(id)
	}

	/** Reclaim bodies absent from every durable revision or publication journal. */
	reclaimUnreferencedProjectStateBodies(assertWriter?: () => void): number {
		if (this.#database.isTransaction) {
			throw new Error('Native plug-in state reclamation cannot nest a transaction.')
		}
		this.#database.exec('BEGIN IMMEDIATE')
		try {
			assertWriter?.()
			const bodies = this.#database.prepare(`
				SELECT body_id AS bodyId FROM native_plugin_state_bodies
			`).all() as { bodyId: unknown }[]
			if (bodies.length === 0) {
				this.#database.exec('COMMIT')
				return 0
			}
			const referenced = referencedProjectStateBodyIds(this.#database)
			const remove = this.#database.prepare(
				'DELETE FROM native_plugin_state_bodies WHERE body_id = ?',
			)
			let removed = 0
			for (const { bodyId } of bodies) {
				const id = stateBodyId(bodyId)
				if (!referenced.has(id)) removed += Number(remove.run(id).changes)
			}
			this.#database.exec('COMMIT')
			return removed
		} catch (error) {
			if (this.#database.isTransaction) this.#database.exec('ROLLBACK')
			throw error
		}
	}
}

function referencedProjectStateBodyIds(database: DatabaseSync): ReadonlySet<string> {
	const rows = database.prepare(`
		SELECT document_json AS document FROM project_revisions
		UNION ALL
		SELECT journal.project_json AS document FROM publication_journal AS journal
		WHERE journal.state <> 'complete' OR NOT EXISTS (
			SELECT 1 FROM project_revisions AS revision
			WHERE revision.project_id = journal.project_id
				AND revision.project_revision = journal.project_revision
				AND revision.entry_id = journal.entry_id
				AND revision.project_sha256 = journal.project_sha256
				AND revision.relative_file = journal.project_relative_file
				AND revision.byte_length = journal.project_byte_length
				AND revision.document_json = journal.project_json COLLATE BINARY
		)
	`).iterate()
	const referenced = new Set<string>()
	for (const row of rows) {
		if (typeof row.document !== 'string') {
			throw new TypeError('A retained Soundscaper project document is invalid.')
		}
		let parsed: unknown
		try {
			parsed = JSON.parse(row.document) as unknown
		} catch (error) {
			throw new TypeError('A retained Soundscaper project document is invalid.', { cause: error })
		}
		const project = validateSoundscaperDesktopCurrentProject(parsed)
		for (const state of project.nativePluginStates) referenced.add(state.stateBody.bodyId)
		// Document validation has already checked each named snapshot's native state records.
		for (const { state } of readSessionSnapshots(project)) {
			const states = state.nativePluginStates as typeof project.nativePluginStates
			for (const { stateBody } of states) referenced.add(stateBody.bodyId)
		}
	}
	return referenced
}

function ordinaryBytes(value: unknown): Uint8Array {
	if (!(value instanceof Uint8Array) || value.buffer instanceof SharedArrayBuffer
		|| value.byteLength > SOUNDSCAPER_NATIVE_PLUGIN_STATE_BODY_MAXIMUM_BYTES) {
		throw new RangeError('Native plug-in state must be an ordinary Uint8Array no greater than 16 MiB.')
	}
	return Uint8Array.from(value)
}

function descriptorFor(
	sha256Value: unknown,
	byteLengthValue: unknown,
): Readonly<SoundscaperNativePluginStateBodyDescriptor> {
	const sha256 = digest(sha256Value)
	if (!isSafeIntegerInRange(byteLengthValue, 0)
		|| Number(byteLengthValue) > SOUNDSCAPER_NATIVE_PLUGIN_STATE_BODY_MAXIMUM_BYTES) {
		throw new RangeError('A native plug-in state body has an invalid persisted byte length.')
	}
	return Object.freeze({
		kind: 'native-plugin-state' as const,
		bodyId: `native-plugin-state:${sha256}`,
		byteLength: Number(byteLengthValue),
		sha256,
	})
}

function stateBodyId(value: unknown): string {
	if (typeof value !== 'string' || !value.startsWith('native-plugin-state:')) {
		throw new TypeError('A native plug-in state body ID is required.')
	}
	const sha256 = digest(value.slice('native-plugin-state:'.length))
	return `native-plugin-state:${sha256}`
}

function digest(value: unknown): string {
	if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) {
		throw new TypeError('A native plug-in state body SHA-256 is invalid.')
	}
	return value
}

function timestamp(value: unknown): number {
	if (!isSafeIntegerInRange(value, 0)) {
		throw new RangeError('A native plug-in state timestamp must be a non-negative safe integer.')
	}
	return Number(value)
}

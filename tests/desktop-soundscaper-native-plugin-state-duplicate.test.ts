/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
} from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';

test('duplicate native state writes admit exact BLOBs without materializing persisted bodies', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-native-state-duplicate-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath,
		handshake: createSoundscaperDesktopProjectLibraryHandshake(),
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-state-duplicate' },
		onLeaseLost: () => undefined,
		testControl: null,
	});
	try {
		const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
		const stateWriteStatements = () => prepare.mock.calls.map(({ arguments: [sql] }) => String(sql));
		const insertState = /INSERT OR IGNORE INTO native_plugin_state_bodies/u;
		const compareState = /SELECT 1 FROM native_plugin_state_bodies\s+WHERE body_id = \? AND sha256 = \? AND byte_length = \? AND bytes = \?/u;
		const preparationCounts = () => ({
			insertions: stateWriteStatements().filter(sql => insertState.test(sql)).length,
			comparisons: stateWriteStatements().filter(sql => compareState.test(sql)).length,
		});
		const bytes = new Uint8Array(8 * 1024 * 1024).fill(93);
		bytes[0] = 45;
		bytes[bytes.length - 1] = 89;
		const sha256 = createHash('sha256').update(bytes).digest('hex');
		const receipt = main.persistNativePluginState(bytes);
		assert.deepEqual(receipt, {
			kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, sha256, byteLength: bytes.byteLength,
		});
		using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
		const stored = database.prepare('SELECT created_at_ms FROM native_plugin_state_bodies WHERE body_id = ?');
		const first = stored.get(receipt.bodyId);
		assert.equal(typeof first?.created_at_ms, 'number');

		const empty = new Uint8Array();
		const emptyReceipt = main.persistNativePluginState(empty);
		assert.equal(stateWriteStatements().some(sql => compareState.test(sql)), false, 'fresh bodies need no comparison query');
		const get: (this: StatementSync, ...parameters: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
		let bytesReturned = 0;
		const observe = context.mock.method(StatementSync.prototype, 'get', function (
			this: StatementSync, ...parameters: SQLInputValue[]
		) {
			const row = get.call(this, ...parameters);
			for (const field of Object.values(row ?? {})) {
				if (field instanceof Uint8Array) bytesReturned += field.byteLength;
			}
			return row;
		});
		try {
			for (let round = 0; round < 4; round++) assert.deepEqual(main.persistNativePluginState(bytes), receipt);
			assert.deepEqual(main.persistNativePluginState(empty), emptyReceipt);
		} finally { observe.mock.restore(); }
		assert.equal(bytesReturned, 0, 'idempotent persistence only needs a scalar comparison result from SQLite');
		assert.deepEqual(stored.get(receipt.bodyId), first);
		assert.deepEqual(main.readNativePluginState(emptyReceipt.bodyId), { ...emptyReceipt, bytes: empty });
		assert.deepEqual(main.readNativePluginState(receipt.bodyId), { ...receipt, bytes });

		const damaged = bytes.slice();
		damaged[damaged.length - 1] = 90;
		const update = database.prepare('UPDATE native_plugin_state_bodies SET bytes = ? WHERE body_id = ?');
		update.run(damaged, receipt.bodyId);
		assert.throws(() => main.persistNativePluginState(bytes), /collides with different persisted bytes/u);
		assert.deepEqual(stored.get(receipt.bodyId), first);
		assert.throws(() => main.readNativePluginState(receipt.bodyId), /failed its content digest/u);
		update.run(bytes, receipt.bodyId);
		assert.deepEqual(main.persistNativePluginState(bytes), receipt);
		const afterLargeBodies = preparationCounts();
		assert.deepEqual(afterLargeBodies, { insertions: 8, comparisons: 7 }, 'large SQLite bindings should stay short-lived');
		for (let index = 0; index < 16; index++) {
			const state = Uint8Array.of(index, 2, 3, 4);
			const captured = main.persistNativePluginState(state);
			assert.deepEqual(main.persistNativePluginState(state), captured);
			assert.deepEqual(main.readNativePluginState(captured.bodyId), { ...captured, bytes: state });
		}
		assert.deepEqual(preparationCounts(), afterLargeBodies, 'small captures reuse both live write statements');
	} finally { await main.close(); }
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import React, { act } from 'react';
import { photoFramescaperCollectionHandoffCopy } from '../src/common/i18n/lightscaper-photo-framescaper-handoff-copy.ts';
import LightscaperAppCurrentV1, { type LightscaperAppPropsCurrentV1 } from '../src/common/editor/ui/lightscaper/LightscaperAppCurrentV1.tsx';
import { normalizePhotoCatalogQueryV2 } from '../src/lightscaper/catalog/photo-query-types-v2.ts';
import { createPhotoLibrarySessionCurrentV1 } from '../src/lightscaper/photo-library-session-runtime-current-v1.ts';
import { settle, waitFor } from './helpers/async-test-control.ts';
import { InstrumentedKeyRange } from './helpers/instrumented-indexeddb-keys.ts';
import { currentAppLocks } from './helpers/lightscaper-current-app-fixture.tsx';
import { mediaRestoreFixture } from './helpers/lightscaper-media-restore-fixture.ts';
import { mountPhotoImportUi } from './helpers/photo-import-options-react-fixture.tsx';
import { reactProps } from './helpers/react-test-dom.ts';

const priorKeyRange = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange');
Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: InstrumentedKeyRange });
after(() => {
	if (priorKeyRange) Object.defineProperty(globalThis, 'IDBKeyRange', priorKeyRange);
	else Reflect.deleteProperty(globalThis, 'IDBKeyRange');
});

const scope = '[data-photo-collection-handoff-scope]', choices = '[data-photo-collection-handoff-saved]';
const next = '[data-photo-collection-handoff-next]', download = '[data-photo-collection-handoff-download]';

for (const locale of ['en', 'de']) test(`${locale}: Current collection handoff reloads a saved-filter cursor invalidated by a concurrent write`, async () => {
	const copy = photoFramescaperCollectionHandoffCopy(locale);
	const native = mediaRestoreFixture(), locks = currentAppLocks();
	const options = { name: 'Current library', indexedDB: native.factory, locks };
	const author = await createPhotoLibrarySessionCurrentV1(options);
	const sessions: (typeof author)[] = [], pickerNames: string[] = [];
	try {
		const saved = author.savedCollections, queryJson = JSON.stringify(normalizePhotoCatalogQueryV2());
		let context = (await saved.readSnapshot({ collectionId: null })).context;
		for (let index = 0; index < 65; index++) {
			const created = await saved.apply({ type: 'create', context, name: `Filter ${index}`, queryJson });
			context = created.context;
		}
		const firstPage = await saved.readPage();
		assert.equal(firstPage.items.length, 64);
		assert.ok(firstPage.cursor);
		assert.equal((await saved.readPage({ cursor: firstPage.cursor })).items.length, 1);
		const selection = firstPage.items[0]!;
		const createSession = async () => {
			const session = await createPhotoLibrarySessionCurrentV1(options);
			sessions.push(session);
			return session;
		};
		const loadBackupSaveRuntime: NonNullable<LightscaperAppPropsCurrentV1['loadBackupSaveRuntime']> = async () => ({
			maximumStreamingBytes: 536870912,
			prepareSave(request) {
				const fileName = request.suggestedName;
				assert.ok(typeof fileName === 'string');
				pickerNames.push(fileName);
				return { mode: 'cancelled', cancelled: true, fileName };
			},
			saveFile: async () => assert.fail('A cancelled destination cannot deliver an archive'),
		});
		const mounted = await mountPhotoImportUi(() => {
			Object.defineProperty(window, 'dispatchEvent', { configurable: true, value: () => true });
			return <LightscaperAppCurrentV1 locale={locale} createSession={createSession} loadBackupSaveRuntime={loadBackupSaveRuntime} />;
		});
		const flush = async (run: () => void = () => undefined) => { await act(async () => { run(); await settle(); }); };
		const seen = async (predicate: () => boolean, description: string) => {
			await waitFor(async () => { await flush(); return predicate(); }, description);
		};
		const choose = (selector: string, value: string) => mounted.event(selector, 'onChange', { currentTarget: { value } });
		const blocked = () => mounted.dom.one(download).hasAttribute('disabled');
		try {
			const menu = '[data-photo-framescaper-collection-handoff-menu]';
			await mounted.event(menu, 'onClick', { currentTarget: mounted.dom.one(menu) });
			await seen(() => mounted.dom.find(scope) !== null, 'collection handoff dialog');
			await choose(scope, 'saved-query');
			await seen(() => mounted.dom.find(choices) !== null, 'first persisted saved-filter page');
			assert.equal(mounted.dom.one(choices).querySelectorAll('option').length, 65);
			await choose(choices, selection.id);
			await seen(() => !blocked(), 'prepared saved-filter download');
			const oldDownload = reactProps(mounted.dom.one(download)).onClick;

			await saved.apply({ type: 'create', context, name: 'Filter in a second library session', queryJson });
			await assert.rejects(saved.readPage({ cursor: firstPage.cursor }), /changed|revision/iu);
			const currentFirst = await saved.readPage();
			assert.ok(currentFirst.cursor);
			const currentLast = await saved.readPage({ cursor: currentFirst.cursor });
			assert.equal(currentLast.items.length, 2);

			await mounted.event(next, 'onClick');
			await seen(() => mounted.dom.find('[role="alert"]') !== null, 'refusal after a real saved-filter revision change');
			assert.equal(mounted.dom.find(choices), null);
			assert.equal(mounted.dom.find(next), null);
			assert.equal(reactProps(mounted.dom.one(scope)).value, 'saved-query');
			assert.equal(blocked(), true);
			const dialog = mounted.dom.one('[role="dialog"]');
			const reload = dialog.querySelectorAll('button').find(button => button.textContent === copy.photoDefinitionReload);
			assert.ok(reload, 'The same dialog must offer Reload collections after the old cursor expires');
			assert.equal(reload.hasAttribute('disabled'), false);
			assert.equal(mounted.dom.one('[role="alert"]').textContent, copy.photoDefinitionFailed);
			await flush(() => { oldDownload?.({}); reactProps(reload).onClick?.({ currentTarget: reload }); });
			await seen(() => mounted.dom.find(choices) !== null, 'fresh first page after Reload collections');
			assert.equal(mounted.dom.one('[role="dialog"]'), dialog);
			assert.equal(mounted.dom.find('[role="alert"]'), null);
			assert.equal(reactProps(mounted.dom.one(choices)).value, '');
			assert.equal(blocked(), true);

			await mounted.event(next, 'onClick');
			await seen(() => mounted.dom.find(choices)?.querySelectorAll('option').length === 3, 'two filters on rebuilt continuation page');
			const chosen = currentLast.items[1]!;
			assert.equal(blocked(), true);
			assert.deepEqual(pickerNames, []);
			await choose(choices, chosen.id);
			await seen(() => !blocked(), 'the explicitly selected fresh filter');
			await mounted.event(download, 'onClick');
			await seen(() => mounted.dom.find('[data-photo-collection-handoff-receipt]') !== null, 'cancelled native destination');
			assert.deepEqual(pickerNames, [`${chosen.name}.fscape`]);
			assert.equal(mounted.dom.one('[data-photo-collection-handoff-receipt]').textContent, copy.cancelled);
		} finally { await mounted.dispose(); }
	} finally { await Promise.all(sessions.map(session => session.close())); await author.close(); }
});

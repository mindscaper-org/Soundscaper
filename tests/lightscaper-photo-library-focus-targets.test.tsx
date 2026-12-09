/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { after, type TestContext } from 'node:test';
import React, { act, StrictMode } from 'react';
import { bundledLightscaperEditorCopyForLocale } from '../src/common/i18n/lightscaper-editor-copy.ts';
import LightscaperAppCurrentV1 from '../src/common/editor/ui/lightscaper/LightscaperAppCurrentV1.tsx';
import type { CreatePhotoLibrarySessionCurrentV1 } from '../src/common/editor/photo-library-session-port-current-v1.ts';
import type { PhotoLibraryPageV1 } from '../src/common/editor/photo-library-session-port-v1.ts';
import { createPhotoLibrarySessionCurrentV1 } from '../src/lightscaper/photo-library-session-runtime-current-v1.ts';
import { settle, waitFor } from './helpers/async-test-control.ts';
import { InstrumentedKeyRange } from './helpers/instrumented-indexeddb-keys.ts';
import { currentAppLocks } from './helpers/lightscaper-current-app-fixture.tsx';
import { mediaRestoreFixture } from './helpers/lightscaper-media-restore-fixture.ts';
import { mountPhotoImportUi } from './helpers/photo-import-options-react-fixture.tsx';
import { ReactTestElement, reactProps } from './helpers/react-test-dom.ts';

const priorKeyRange = Object.getOwnPropertyDescriptor(globalThis, 'IDBKeyRange');
Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: InstrumentedKeyRange });
after(() => {
	if (priorKeyRange) Object.defineProperty(globalThis, 'IDBKeyRange', priorKeyRange);
	else Reflect.deleteProperty(globalThis, 'IDBKeyRange');
});

const copy = bundledLightscaperEditorCopyForLocale('en'), pageSize = 64;
const modifiers = { ctrlKey: false, metaKey: false, shiftKey: false };

test('Current Library keeps registered targets while moving focus on a full page', async t => {
	const stats = observeTargets(t), m = await mount();
	try {
		await m.show(0);
		const rows = m.rows();
		await m.clickRow(rows[0]!);
		assert.deepEqual(stats.buttons(), rows);
		stats.reset();
		for (let index = 0; index < 10; index++) {
			await m.press(rows[index]!, 'ArrowRight');
			assert.equal(m.dom.container.ownerDocument.activeElement, rows[index + 1]);
		}
		assert.deepEqual(m.rows(), rows);
		assert.equal(rows[0]!.getAttribute('aria-pressed'), 'false');
		assert.equal(rows[10]!.getAttribute('aria-pressed'), 'true');
		assert.deepEqual(stats.counts(), { attached: 0, detached: 0 });
	} finally { await m.dispose(); }
});

test('Current Library releases removed targets and focuses newly admitted rows after page and generation replacement', async t => {
	const stats = observeTargets(t), m = await mount();
	try {
		await m.show(0);
		const firstPage = m.rows();
		await m.clickRow(firstPage[0]!);

		await m.menu(copy.photoNextPage);
		await m.waitForPage(64);
		const secondPage = m.rows();
		assert.ok(firstPage.every(row => !row.isConnected));
		assert.deepEqual(stats.buttons(), secondPage);
		await m.clickRow(secondPage[0]!);
		await m.press(secondPage[0]!, 'ArrowRight');
		assert.equal(m.dom.container.ownerDocument.activeElement, secondPage[1]);

		const staleClick = reactProps(secondPage[2]!).onClick;
		await m.replace();
		assert.equal(m.rows().length, 0);
		assert.deepEqual(stats.buttons(), []);
		await m.show(64);
		const replacement = m.rows();
		assert.ok(secondPage.every(row => !row.isConnected));
		assert.deepEqual(stats.buttons(), replacement);
		await m.clickRow(replacement[0]!);
		await m.press(replacement[0]!, 'ArrowRight');
		await m.flush(() => { staleClick?.({ ...modifiers }); });
		assert.equal(m.dom.container.ownerDocument.activeElement, replacement[1]);
		assert.equal(replacement[1]!.getAttribute('aria-pressed'), 'true');
		assert.equal(replacement[2]!.getAttribute('aria-pressed'), 'false');

		await m.menu(copy.photoHideLibrary);
		assert.equal(m.rows().length, 0);
		assert.deepEqual(stats.buttons(), []);
		await m.show(64);
		assert.deepEqual(stats.buttons(), m.rows());
	} finally { await m.dispose(); }
	assert.deepEqual(stats.buttons(), []);
});

function page(start: number, cursor: string | null): PhotoLibraryPageV1 {
	return { catalogName: 'Library', totalCount: pageSize * 2, cursor,
		rows: Array.from({ length: pageSize }, (_, index) => {
			const id = String(start + index);
			return { id, fileName: `Photo ${id}.png`, width: 64, height: 64, rating: 0, flag: 'unflagged', colorLabel: 'none' };
		}) };
}

/** Count changes only in the actual focus map, whose entries store the photo button by its DOM ID. */
function observeTargets(t: TestContext) {
	const { set, get, delete: remove } = Map.prototype;
	let attached = 0, detached = 0, targets: Map<unknown, unknown> | undefined;
	t.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		const result = Reflect.apply(set, this, [id, value]) as Map<unknown, unknown>;
		if (value instanceof ReactTestElement && value.nodeName === 'BUTTON' && value.getAttribute('data-photo-id') === id) {
			targets = result; attached++;
		}
		return result;
	});
	t.mock.method(Map.prototype, 'delete', function (this: Map<unknown, unknown>, id: unknown) {
		if (this === targets && Reflect.apply(get, this, [id]) !== undefined) detached++;
		return Reflect.apply(remove, this, [id]) as boolean;
	});
	return { buttons: () => [...targets?.values() ?? []], counts: () => ({ attached, detached }),
		reset() { attached = 0; detached = 0; } };
}

async function mount() {
	const native = mediaRestoreFixture(), locks = currentAppLocks();
	const sessions: Awaited<ReturnType<CreatePhotoLibrarySessionCurrentV1>>[] = [];
	let pageReads = 0;
	const factory = (start: number): CreatePhotoLibrarySessionCurrentV1 => async () => {
		const session = await createPhotoLibrarySessionCurrentV1({ name: 'Library', indexedDB: native.factory, locks });
		sessions.push(session);
		const readPage: typeof session.readPage = async options => {
			options?.signal?.throwIfAborted();
			pageReads++;
			return start !== 0 || options?.cursor ? page(64, null) : page(0, 'next-page');
		};
		Object.defineProperty(session, 'readPage', { value: readPage });
		return session;
	};
	let createSession = factory(0);
	const mounted = await mountPhotoImportUi(() => {
		Object.defineProperty(window, 'dispatchEvent', { configurable: true, value: () => true });
		return <StrictMode><LightscaperAppCurrentV1 locale="en" createSession={createSession} /></StrictMode>;
	});
	const rows = () => mounted.dom.container.querySelectorAll('[data-photo-id]');
	const flush = async (run: () => void = () => undefined) => { await act(async () => { run(); await settle(); }); };
	const click = async (target: ReactTestElement) => {
		assert.equal(target.hasAttribute('disabled'), false);
		await flush(() => { reactProps(target).onClick?.({ currentTarget: target, ...modifiers }); });
	};
	const menu = async (name: string) => {
		const target = mounted.dom.container.querySelectorAll('button').find(button => button.textContent === name);
		assert.ok(target, name);
		assert.equal(target.hasAttribute('disabled'), false);
		const previousReads = pageReads;
		await act(async () => {
			reactProps(target).onClick?.({ currentTarget: target });
			if (name === copy.photoShowLibrary || name === copy.photoNextPage) {
				await waitFor(() => pageReads > previousReads, 'Library page acquisition');
			}
			await settle();
		});
	};
	const waitForPage = async (start: number) => {
		await waitFor(async () => {
			await flush();
			return rows().length === pageSize && rows()[0]?.getAttribute('data-photo-id') === String(start);
		}, 'visible Library page');
	};
	return { ...mounted, rows, flush, menu, clickRow: click, waitForPage,
		async show(start: number) { await menu(copy.photoShowLibrary); await waitForPage(start); },
		async press(row: ReactTestElement, key: string) {
			let prevented = false;
			await flush(() => { reactProps(row).onKeyDown?.({ ...modifiers, key, currentTarget: row, preventDefault() { prevented = true; } }); });
			assert.equal(prevented, true);
		},
		async replace() { createSession = factory(64); await mounted.render(); await flush(); },
		async dispose() {
			try { await mounted.dispose(); }
			finally { await Promise.all(sessions.map(session => session.close())); }
		},
	};
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import * as legacyMenu from '../src/common/editor/ui/workspace/legacy-video-menu-action.ts';
import { legacyVideoEditingName } from '../src/common/editor/wmv/legacy-video-format.ts';

test('a legacy video editing copy preserves a dot-prefixed source basename', () => {
	assert.equal(legacyVideoEditingName('.capture'), '.capture.webm');
	assert.equal(legacyVideoEditingName('.capture.mpg'), '.capture.webm');
	assert.equal(legacyVideoEditingName('capture.'), 'capture.webm');
});

test('closing the workspace aborts its file selection and detaches the project subscription', (context) => {
	const picker = installPicker(context);
	let unsubscribeCount = 0;
	const controller = {
		getSnapshot: () => ({ project: { id: 'legacy-picture' } }),
		subscribe: () => () => { unsubscribeCount++; },
	};
	legacyMenu.chooseWorkspaceLegacyVideo({
		controller,
		run() { assert.fail('A closed workspace must never launch an import.'); },
		importFiles() { assert.fail('A closed workspace must never import files.'); },
	}, true);
	legacyMenu.cancelWorkspaceLegacyVideo(controller);
	legacyMenu.cancelWorkspaceLegacyVideo(controller);
	picker.dispatchEvent(new Event('change'));
	assert.equal(picker.removeCount, 1);
	assert.equal(unsubscribeCount, 1);
});

test('a project activated while the picker subscribes leaves the old file dialog unopened', context => {
	const picker = installPicker(context);
	let project = 'original';
	let unsubscribed = 0;
	legacyMenu.chooseWorkspaceLegacyVideo({
		controller: {
			getSnapshot: () => ({ project: { id: project } }),
			subscribe(listener) {
				project = 'new';
				listener();
				return () => { unsubscribed++; };
			},
		},
		run() { assert.fail('A replaced project must never launch an import.'); },
		importFiles() { assert.fail('A replaced project must never import files.'); },
	}, false);
	assert.equal(picker.clickCount, 0);
	assert.equal(unsubscribed, 1);
});

function installPicker(context: TestContext) {
	const picker = new class extends EventTarget {
		dataset = {};
		removeCount = 0;
		clickCount = 0;
		click() { this.clickCount++; }
		remove() { this.removeCount++; }
	};
	const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
	Object.defineProperty(globalThis, 'document', { configurable: true, value: {
		createElement: () => picker, body: { append() {} },
	} });
	context.after(() => {
		if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
		else Reflect.deleteProperty(globalThis, 'document');
	});
	return picker;
}

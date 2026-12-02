/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { Page } from '@playwright/test';

import { createSoundscaperSoakWorkflowDriver } from '../scripts/lib/soundscaper-soak-workflows.mjs';

test('packaged autosave restarts with the saved project identity and media', async () => {
	let restarts = 0;
	const driver = createSoundscaperSoakWorkflowDriver({
		page: editorPage('project', '2'),
		target: 'desktop',
		outputDirectory: import.meta.dirname,
		restartRuntime: async (options: unknown) => {
			restarts += 1;
			assert.deepEqual(options, { abrupt: false });
			return editorPage('project', '2');
		},
	});

	await driver.execute('autosave-reload');
	assert.equal(restarts, 1);
});

test('packaged autosave rejects reopening with missing media', async () => {
	const driver = createSoundscaperSoakWorkflowDriver({
		page: editorPage('project', '2'),
		target: 'desktop',
		outputDirectory: import.meta.dirname,
		restartRuntime: async () => editorPage('project', '0'),
	});

	await assert.rejects(driver.execute('autosave-reload'), /clips 2 to 0/u);
});

function editorPage(projectId: string, clipCount: string): Page {
	const attributes: Record<string, string> = {
		'data-audio-editor-bound': 'true', 'data-editor-ready': 'true',
		'data-project-id': projectId, 'data-track-count': '1', 'data-clip-count': clipCount,
	};
	return {
		locator(selector: string) {
			assert.equal(selector, '[data-audio-editor]');
			return {
				async waitFor() {},
				async getAttribute(attribute: string) { return attributes[attribute] ?? null; },
				locator(child: string) {
					assert.ok(child === '[data-status]' || child === '[data-save-state]');
					return { async getAttribute() { return child === '[data-status]' ? 'success' : 'saved'; } };
				},
			};
		},
	} as unknown as Page;
}

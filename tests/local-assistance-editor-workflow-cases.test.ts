/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import test from 'node:test';
import catalog from '../config/local-model-catalog.json' with { type: 'json' };
import basicPitchSource from '../config/basic-pitch-model-source.json' with { type: 'json' };
import { ASSISTANCE_WORKFLOW_IDS } from '../src/common/editor/assistance/workflow.ts';
import { EDITOR_WORKFLOW_CASES } from './electron/local-assistance-models/editor-workflow-cases.ts';

test('packaged editor nightly covers every recipe with published models or the pinned publication candidate', () => {
	assert.deepEqual(Object.keys(EDITOR_WORKFLOW_CASES).sort(), [...ASSISTANCE_WORKFLOW_IDS].sort());
	const pending = Object.entries(EDITOR_WORKFLOW_CASES).filter(([, modelCase]) => (
		'pendingPublication' in modelCase && modelCase.pendingPublication
	));
	assert.deepEqual(pending.map(([workflowId, modelCase]) => [workflowId, modelCase.modelIds]), [
		['advanced:music-transcription', basicPitchSource.realTestCase.modelIds],
	]);
	assert.equal(basicPitchSource.catalogActivation, 'after-public-readback');
	const ids = new Set(catalog.entries.map(model => model.modelId));
	for (const [workflowId, modelCase] of Object.entries(EDITOR_WORKFLOW_CASES)) {
		assert.ok(modelCase.modelIds.length > 0, workflowId);
		for (const id of modelCase.modelIds) {
			// The Electron case explicitly waits for this candidate's verified publication.
			const pendingCandidate = workflowId === 'advanced:music-transcription'
				&& 'pendingPublication' in modelCase && modelCase.pendingPublication
				&& id === basicPitchSource.modelId;
			assert.ok(ids.has(id) || pendingCandidate, `${workflowId}: ${id} must be published`);
		}
	}
});

test('the packaged editor visual fixture retains its licensed, authenticated bytes', async () => {
	const bytes = await readFile(new URL('./electron/local-assistance-models/fixtures/editor-workflows.webm', import.meta.url));
	assert.equal(createHash('sha256').update(bytes).digest('hex'), 'bed8440f0e32c8cdfdc8fca6dc8c6433b8ef318c3e2740ec9c7593b5e6beb29e');
});

test('nightly exercises the Qwen editorial menus in the product that ships the model', () => {
	assert.equal(EDITOR_WORKFLOW_CASES['generate-editorial-text'].productId, 'framescaper');
	assert.equal(EDITOR_WORKFLOW_CASES['advanced:editorial-generation'].productId, 'framescaper');
});

test('nightly checks for the external video runtime only for the workflows that need it', () => {
	assert.deepEqual(Object.entries(EDITOR_WORKFLOW_CASES)
		.filter(([, modelCase]) => 'externalFfmpeg' in modelCase && modelCase.externalFfmpeg)
		.map(([workflowId]) => workflowId), ['index-video', 'make-highlights']);
});

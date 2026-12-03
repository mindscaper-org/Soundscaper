/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { validateLocalModelRealTestCases } from '../../scripts/lib/local-model-real-test-cases.mjs';
import { generateLocalModelTestDocuments } from '../../scripts/lib/local-model-test-docs.mjs';

const root = resolve(import.meta.dirname, '../..');
const catalog = JSON.parse(await readFile(resolve(root, 'config/local-model-catalog.json'), 'utf8'));
const manifest = JSON.parse(await readFile(resolve(root, 'config/local-model-real-test-cases.json'), 'utf8'));
const { tasks: candidateTasks } = JSON.parse(await readFile(resolve(root, 'config/milestone-7-model-catalog-tasks.json'), 'utf8'));

function readModelPage(modelId) {
	return readFile(new URL(`../src/content/docs/reference/local-models/${modelId}.md`, import.meta.url), 'utf8');
}

test('every model handbook page stays derived from its real test and catalog', async () => {
	const result = await generateLocalModelTestDocuments(root, { write: false });
	assert.equal(result.documentCount, new Set([
		...catalog.entries.map(({ modelId }) => modelId),
		...candidateTasks.map(({ catalogModelId }) => catalogModelId),
	]).size + 1);
	assert.deepEqual(result.stale, []);
});

test('model guides state their purpose, keep test details collapsed and link Windows prerequisites', async () => {
	const cases = validateLocalModelRealTestCases(manifest, catalog, { candidateTasks });
	for (const { modelId } of catalog.entries) {
		const documentation = cases.find(({ modelIds }) => modelIds.includes(modelId)).documentation;
		const page = await readModelPage(modelId);
		const purposeHeading = page.indexOf('{#purpose-and-use-case}');
		assert.notEqual(purposeHeading, -1);
		assert.ok(page.indexOf(documentation.summary, purposeHeading) > purposeHeading);
		assert.match(page, /<details id="what-the-packaged-test-checks">\n<summary>[^<]+<\/summary>/u);
		assert.doesNotMatch(page, /<details[^>]*\bopen\b/u);
		assert.doesNotMatch(page, /^Input: (?:undefined)?$/mu, `${modelId} needs a test fixture description.`);
		if (/\b(?:onnxruntime-node|sherpa-onnx-node)\b[^\n]*\bengine\b/u.test(page)) {
			assert.match(page, /learn\.microsoft\.com\/en-us\/cpp\/windows\/latest-supported-vc-redist/u, modelId);
		}
	}
});

test('published model guides retain pinned engine and license provenance', async () => {
	const [qwen, dereverb] = await Promise.all([readModelPage('qwen3-4b-q4-k-m'), readModelPage('dereverb-room')]);
	assert.match(qwen, /llama-cpp b10509/u);
	assert.match(dereverb, /GPL-3.0/u);
});

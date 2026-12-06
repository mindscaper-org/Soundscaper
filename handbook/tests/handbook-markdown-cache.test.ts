/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { unified } from '@astrojs/markdown-remark';
import { watchHandbookMarkdownSources } from '../src/markdown-cache.ts';

test('Markdown cache identity tracks renderer changes while preserving existing options', async (context) => {
	const directory = await mkdtemp(join(tmpdir(), 'scape-markdown-cache-'));
	context.after(async () => { await rm(directory, { recursive: true, force: true }); });
	const source = join(directory, 'rehype-cells.mjs');
	const options = () => {
		const processor = unified({ gfm: true });
		watchHandbookMarkdownSources(processor, [pathToFileURL(source)]);
		assert.equal(processor.options.gfm, true);
		return JSON.stringify(processor.options);
	};

	await writeFile(source, 'export default function cells() {}\n');
	const original = options();
	assert.equal(options(), original);
	await writeFile(source, 'export default function headers() {}\n');
	assert.notEqual(options(), original);
});

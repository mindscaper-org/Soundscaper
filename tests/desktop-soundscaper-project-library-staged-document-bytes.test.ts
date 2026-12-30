/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { fixtureSha256 } from './helpers/fixture-sha256.ts';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('ordinary native Save stages the exact planner-owned UTF-8 bytes', async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-stage-document-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-stage-document-bytes' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true });
		throw error;
	});
	try {
		const session = main.openSession(handshake);
		const project = createSoundscaperProject({
			id: 'staged-document-bytes', title: 'Mixed 音形 and 🎼',
			metadata: { comments: '音形.wav · 🎼 '.repeat(131_072) },
		});
		const document = JSON.stringify(project);
		const expected = Buffer.from(document, 'utf8');
		assert.ok(expected.byteLength > 2 * 1_024 * 1_024);
		const sha256 = fixtureSha256(expected);
		const publicationId = 'c'.repeat(48);
		const encode = TextEncoder.prototype.encode;
		const observation = { encodings: 0, byteLength: 0, stagingEncodings: 0 };
		const probe = context.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, input?: string) {
			const bytes = encode.call(this, input);
			if (input === document) {
				observation.encodings++;
				observation.byteLength += bytes.byteLength;
				if (new Error().stack?.includes('stageSoundscaperDesktopProjectLibraryPublication')) observation.stagingEncodings++;
			}
			return bytes;
		});
		const committed = await (async () => {
			await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
			return session.finishPublication({ publicationId });
		})().finally(() => { probe.mock.restore(); });
		assert.equal(committed.document, document);
		assert.equal(committed.project.byteLength, expected.byteLength);
		assert.equal(committed.project.sha256, sha256);
		const { projectsRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
		const path = join(projectsRoot, committed.project.metadataFile);
		assert.deepEqual(await readFile(path), expected);
		assert.deepEqual(await session.readProjectBundle(project.id), committed);
		const altered = Buffer.from(document.replace('Mixed', 'mixed'), 'utf8');
		assert.equal(altered.byteLength, expected.byteLength);
		assert.notDeepEqual(altered, expected);
		await writeFile(path, altered);
		await assert.rejects(session.readProjectBundle(project.id), /SHA-256 snapshot verification/u);
		await writeFile(path, expected);
		assert.deepEqual(await session.readProjectBundle(project.id), committed);
		assert.deepEqual(observation, { encodings: 3, byteLength: 3 * expected.byteLength, stagingEncodings: 0 });
	} finally {
		try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); }
	}
});

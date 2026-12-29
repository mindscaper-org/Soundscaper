/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { createTestTempDirectory } from './helpers/soundscaper-test-temp-directory.ts';
import {
	createSoundscaperProfessionalNativeSnapshotRoot,
} from '../scripts/lib/soundscaper-professional-native-build.mjs';

const ROOT = resolve(import.meta.dirname, '..');

test('the build planner creates a missing private snapshot parent but claims its leaf exclusively', async (context) => {
	const temporary = await createTestTempDirectory(context, 'soundscaper-pro-plan-');
	const snapshotRoot = join(temporary, '.native-build', 'linux-x64-source-snapshots');

	assert.equal(createSoundscaperProfessionalNativeSnapshotRoot(snapshotRoot), resolve(snapshotRoot));
	assert.deepEqual(await readdir(join(temporary, '.native-build')), ['linux-x64-source-snapshots']);
	assert.throws(
		() => createSoundscaperProfessionalNativeSnapshotRoot(snapshotRoot),
		/EEXIST|already exists/iu,
	);
	assert.match(await readFile(join(ROOT, '.gitignore'), 'utf8'), /^\.native-build\/$/mu);
});

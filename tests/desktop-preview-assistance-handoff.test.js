/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { extractJob, readWorkflow } from './helpers/workflow-jobs.js';

test('desktop preview packages verify published snapshots without building or uploading runtimes', async () => {
	const workflow = await readWorkflow('desktop-preview.yml');
	const packager = extractJob(workflow, 'package');
	assert.doesNotMatch(workflow, /prepare-assistance-runtime-handoff|publish-assistance-runtime-handoff|R2_MODELS_/u);
	assert.match(packager, /needs: \[quality, tests, professional-native-build(?:, milestone-5-native-audit-source)?\]/u);
	const packageSteps = packager.split(/^ {6}- name: /mu);
	for (const [name, contract] of [
		['Stage the published AI runtime snapshot', /node scripts\/stage-desktop-test-runtime-snapshot\.mjs/u],
		['Stage the offline renderer and runtimes', /SOUNDSCAPER_ASSISTANCE_RUNTIME_HANDOFF_ROOT: \$\{\{ github\.workspace \}\}\/\.native-build\/assistance-runtime-handoff/u],
		['Verify published optional AI runtimes', /node scripts\/publish-assistance-runtime-assets\.mjs --verify/u],
	]) {
		const step = packageSteps.find(candidate => candidate.startsWith(`${name}\n`));
		assert.ok(step, `missing package step: ${name}`);
		assert.match(step, contract);
		assert.doesNotMatch(step, /^ {8}if:/mu, `${name} must run on every package target`);
	}
	assert.doesNotMatch(packager, /R2_MODELS_|desktop:publish:assistance-runtimes/u);
});

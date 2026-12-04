/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { minimatch } from 'minimatch';
import { extractJob, readWorkflow } from './helpers/workflow-jobs.js';

const ROOT = resolve(import.meta.dirname, '..');

test('desktop packaging audits ten nightly product targets while tags select one release line', async () => {
	const [workflow, metadata] = await Promise.all([
		readFile(resolve(ROOT, '.github/workflows/desktop-preview.yml'), 'utf8'),
		readFile(resolve(ROOT, 'package.json'), 'utf8').then(JSON.parse),
	]);
	assert.equal(
		metadata.scripts['milestone5:package-audit-summary'],
		'node scripts/audit-milestone-5-packages.mjs',
	);
	assert.equal(
		metadata.scripts['milestone5:package-audit'],
		'node scripts/audit-milestone-5-package.mjs',
	);
	assert.equal(metadata.scripts['milestone5:handoff'], undefined);
	assert.equal(metadata.scripts['milestone5:handoff-matrix'], undefined);
	const packageStart = workflow.indexOf('\n  package:');
	const qualityStart = workflow.indexOf('\n  quality:');
	const testsStart = workflow.indexOf('\n  tests:');
	const aggregateStart = workflow.indexOf('\n  release-inventory:');
	// Bounded by whichever job comes next rather than by one named job, so a job
	// added after the aggregate cannot be read as part of it.
	const nextJob = aggregateStart + 1
		+ workflow.slice(aggregateStart + 1).search(/\n {2}[a-z][\w-]*:\n/u);
	assert.ok(qualityStart > 0 && testsStart > qualityStart && packageStart > testsStart
		&& aggregateStart > packageStart && nextJob > aggregateStart);
	const qualityJob = workflow.slice(qualityStart, testsStart);
	const packageJob = workflow.slice(packageStart, aggregateStart);
	const aggregateJob = workflow.slice(aggregateStart, nextJob);
	assert.match(aggregateJob, /name: Re-audit tagged packages/u);
	assert.match(packageJob, /name: Audit the desktop package/u);
	assert.match(qualityJob, /resolveProductReleaseTag[\s\S]*?release \? \[release\.productId\] : \['soundscaper', 'framescaper'\]/u);
	assert.match(qualityJob, /package-audit-arguments:[\s\S]*?package-audit-arguments=' \+ \(release \? '--product ' \+ release\.productId : ''\)/u);
	assert.match(packageJob, /strategy:\s+fail-fast: false\s+matrix:\s+product: \$\{\{ fromJSON\(needs\.quality\.outputs\.release-products\) \}\}[\s\S]*?platform: win\s+arch: x64[\s\S]*?platform: win\s+arch: arm64[\s\S]*?platform: mac\s+arch: arm64/u);
	assert.match(packageJob, /milestone-5-package-audit-\$\{\{ matrix\.product \}\}-\$\{\{ matrix\.target\.platform \}\}-\$\{\{ matrix\.target\.arch \}\}\.json/u);
	assert.match(aggregateJob, /needs: \[quality, package, package-linux, flatpak, milestone-5-native-audit-source\]/u);
	assert.match(aggregateJob, /Verify nightly installers against their target audit hashes\s+if: github\.ref_type != 'tag'/u);
	assert.match(aggregateJob, /ref: \$\{\{ github\.sha \}\}/u);
	assert.match(
		aggregateJob,
		/actions\/setup-node@[a-f\d]{40}[\s\S]*?run: npm install --global npm@12\.0\.1[\s\S]*?run: npm ci/u,
	);
	assert.match(aggregateJob, /ci-apt-install\.sh p7zip-full squashfs-tools msitools/u);
	assert.match(aggregateJob, /actions\/download-artifact@[a-f\d]{40}[\s\S]*?pattern: nightly-\$\{\{ needs\.quality\.outputs\.release-product-pattern \}\}-\*[\s\S]*?milestone-5-packages/u);
	assert.equal([...aggregateJob.matchAll(/pattern: nightly-/gu)].length, 1);
	assert.match(aggregateJob, /Re-audit tagged packages[^\n]*\n\s+if: github\.ref_type == 'tag'/u);
	assert.match(aggregateJob, /--input-directory[\s\S]*?--package-directory[\s\S]*?--require-pass/u);
	assert.match(packageJob, /--package-root "release\/milestone-5-package"\s+--require-pass/u);
	assert.match(packageJob, /--require-pass\s+\$\{\{ github\.ref_type != 'tag' && matrix\.product == 'framescaper' && '--nightly' \|\| '' \}\}/u);
	assert.doesNotMatch(aggregateJob, /--nightly/u);
	assert.match(packageJob, /path: release\/milestone-5-package\/\s+compression-level: 0/u);
	assert.match(aggregateJob, /node scripts\/audit-milestone-5-packages\.mjs[\s\S]*?--package-directory[\s\S]*?--output[\s\S]*?needs\.quality\.outputs\.package-audit-arguments/u);
	assert.match(aggregateJob, /SOUNDSCAPER_SOURCE_REVISION: \$\{\{ github\.sha \}\}/u);
	assert.match(aggregateJob, /name: desktop-package-audit-summary[\s\S]*?milestone-5-package-audit-summary\.json/u);
	assert.doesNotMatch(`${packageJob}\n${aggregateJob}`, /milestone5:handoff|evidenceAuthenticated|evidenceSha256/iu);
	assert.doesNotMatch(packageJob, /--require-ready/u);
});

test('a release inventory retry downloads only per-target audit receipts', async () => {
	const release = extractJob(await readWorkflow('desktop-preview.yml'), 'release-inventory');
	const receiptPattern = release.match(/\n\s+pattern: (desktop-package-audit-\S+)\n/u)?.[1];
	assert.ok(receiptPattern);
	for (const product of ['soundscaper', 'framescaper']) {
		for (const target of ['linux-arm64', 'linux-x64', 'mac-arm64', 'win-arm64', 'win-x64']) {
			assert.ok(minimatch(`desktop-package-audit-${product}-${target}`, receiptPattern));
		}
	}
	assert.equal(minimatch('desktop-package-audit-summary', receiptPattern), false);
	assert.equal(minimatch('desktop-package-audit-summary-2', receiptPattern), false);
	for (const name of ['desktop-package-audit-summary', 'release-build-evidence']) {
		const retrySuffix = "${{ github.run_attempt > 1 && format('-{0}', github.run_attempt) || '' }}";
		assert.ok(release.includes(`name: ${name}${retrySuffix}\n`));
	}
});

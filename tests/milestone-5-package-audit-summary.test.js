/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	MILESTONE_5_PACKAGE_AUDIT_IDENTITIES,
	milestone5PackageAuditDirectoryNames,
	readMilestone5PackageAuditDirectory,
	summarizeMilestone5PackageAudits,
} from '../scripts/lib/milestone-5-package-audit-summary.mjs';

const REVISION = 'a'.repeat(40);
const DIGEST = 'b'.repeat(64);
const APPLICATION_VERSIONS = Object.freeze({
	soundscaper: '2.0.0-rc.3', framescaper: '3.0.0-beta.2',
});

test('the package-audit summary covers every product target without release semantics', () => {
	const summary = summarizeMilestone5PackageAudits(
		MILESTONE_5_PACKAGE_AUDIT_IDENTITIES.map(audit),
	);

	assert.equal(summary.schemaVersion, 2);
	assert.equal(summary.kind, 'milestone-5-package-audit-summary');
	assert.deepEqual(summary.applicationVersions, APPLICATION_VERSIONS);
	assert.equal(Object.hasOwn(summary, 'applicationVersion'), false);
	assert.equal(summary.auditCount, 10);
	assert.equal(summary.packageFilesRevalidated, false);
	assert.equal(summary.passed, false);
	assert.equal(summary.status, 'unverified');
	assert.equal(summary.packageCount, 10);
	assert.equal(Object.hasOwn(summary, 'matrix'), false);
	assert.equal(Object.hasOwn(summary, 'evidenceAuthenticated'), false);
	assert.equal(Object.hasOwn(summary, 'evidenceSha256'), false);
	assert.doesNotMatch(JSON.stringify(summary), /qualification|admission|readiness/iu);
});

test('the package-audit summary rejects duplicate identities and malformed results', () => {
	const duplicate = MILESTONE_5_PACKAGE_AUDIT_IDENTITIES.map(audit);
	duplicate[1] = structuredClone(duplicate[0]);
	assert.throws(() => summarizeMilestone5PackageAudits(duplicate), /unique/iu);

	const malformed = MILESTONE_5_PACKAGE_AUDIT_IDENTITIES.map(audit);
	malformed[0].status = 'failed';
	assert.throws(() => summarizeMilestone5PackageAudits(malformed), /result state/iu);

	const inconsistentProductVersion = MILESTONE_5_PACKAGE_AUDIT_IDENTITIES.map(audit);
	inconsistentProductVersion[1].package.applicationVersion = '1.0.0-rc.4';
	assert.throws(
		() => summarizeMilestone5PackageAudits(inconsistentProductVersion),
		/product versions/iu,
	);

	const inconsistentRevision = MILESTONE_5_PACKAGE_AUDIT_IDENTITIES.map(audit);
	inconsistentRevision[1].sourceRevision = 'c'.repeat(40);
	inconsistentRevision[1].observedHeadRevision = 'c'.repeat(40);
	inconsistentRevision[1].sourceRevisionBinding.sourceRevision = 'c'.repeat(40);
	inconsistentRevision[1].package.sourceRevision = 'c'.repeat(40);
	assert.throws(
		() => summarizeMilestone5PackageAudits(inconsistentRevision),
		/source revision/iu,
	);
});

test('package re-auditing accepts the exact local or downloaded artifact directory inventory', () => {
	const localNames = MILESTONE_5_PACKAGE_AUDIT_IDENTITIES.map(
		({ productId, targetId }) => `${productId}-${targetId}`,
	);
	const artifactNames = localNames.map((name) => `nightly-${name}`);

	assert.deepEqual(milestone5PackageAuditDirectoryNames(localNames), localNames);
	assert.deepEqual(milestone5PackageAuditDirectoryNames(artifactNames), artifactNames);
	assert.throws(
		() => milestone5PackageAuditDirectoryNames([
			...artifactNames.slice(0, -1),
			localNames.at(-1),
		]),
		/missing or unexpected/iu,
	);
});

test('serialized package audits must be canonical, complete, and direct', async (context) => {
	const directory = await mkdtemp(join(tmpdir(), 'soundscaper-m5-package-audits-'));
	context.after(() => rm(directory, { recursive: true, force: true }));
	for (const identity of MILESTONE_5_PACKAGE_AUDIT_IDENTITIES) {
		await writeFile(
			join(directory, `milestone-5-package-audit-${identity.productId}-${identity.targetId}.json`),
			`${JSON.stringify(audit(identity), null, '\t')}\n`,
		);
	}
	const audited = await readMilestone5PackageAuditDirectory(directory);
	assert.equal(audited.status, 'unverified');
	assert.equal(audited.fileDescriptors.length, 10);

	await mkdir(join(directory, 'foreign'));
	await assert.rejects(
		readMilestone5PackageAuditDirectory(directory),
		/missing or unexpected entries/iu,
	);
});

test('installer transfer requires exact bytes and release mode rejects nightly receipts', async (context) => {
	const directory = await mkdtemp(join(tmpdir(), 'soundscaper-m5-package-transfer-'));
	context.after(() => rm(directory, { recursive: true, force: true }));
	const receipts = join(directory, 'receipts');
	const packages = join(directory, 'packages');
	await mkdir(receipts);
	const bytes = Buffer.from('package bytes');
	const productIds = ['framescaper'];
	const identities = MILESTONE_5_PACKAGE_AUDIT_IDENTITIES.filter(({ productId }) => productIds.includes(productId));
	for (const identity of identities) {
		const name = `${identity.productId}-${identity.targetId}`;
		const row = audit(identity);
		await mkdir(join(packages, `nightly-${name}`), { recursive: true });
		for (const descriptor of [row.package.runtimeManifest, ...row.package.packages]) {
			descriptor.byteLength = bytes.byteLength;
			descriptor.sha256 = createHash('sha256').update(bytes).digest('hex');
			await writeFile(join(packages, `nightly-${name}`, descriptor.name), bytes);
		}
		row.package.totalPackageBytes = bytes.byteLength;
		await writeFile(join(receipts, `milestone-5-package-audit-${name}.json`), `${JSON.stringify(row, null, '\t')}\n`);
	}
	const verify = (sourceRevision = REVISION) => readMilestone5PackageAuditDirectory(receipts, productIds, {
		packageDirectory: packages, sourceRevision,
	});
	const summary = await verify();
	assert.equal(summary.passed, true);
	assert.equal(summary.packageDigestsVerified, true);
	assert.equal(summary.packageFilesRevalidated, false);
	await assert.rejects(verify('c'.repeat(40)), /passing audit receipts from this revision/u);
	const changedName = `${identities[0].productId}-${identities[0].targetId}`;
	const verifyRelease = () => spawnSync(process.execPath, [
		'scripts/audit-milestone-5-packages.mjs', '--input-directory', receipts,
		'--package-directory', packages, '--product', 'framescaper', '--require-release-audit', '--require-pass',
	], { cwd: new URL('../', import.meta.url), encoding: 'utf8', env: { ...process.env, SOUNDSCAPER_SOURCE_REVISION: REVISION } });
	const accepted = verifyRelease();
	assert.ifError(accepted.error);
	assert.equal(accepted.status, 0, accepted.stderr);
	assert.equal(JSON.parse(accepted.stdout).packageDigestsVerified, true);

	const receiptPath = join(receipts, `milestone-5-package-audit-${changedName}.json`);
	const nightlyReceipt = JSON.parse(await readFile(receiptPath, 'utf8'));
	nightlyReceipt.assessmentScope.channel = 'nightly';
	await writeFile(receiptPath, `${JSON.stringify(nightlyReceipt, null, '\t')}\n`);
	assert.equal((await verify()).passed, true);
	const rejected = verifyRelease();
	assert.ifError(rejected.error);
	assert.equal(rejected.status, 1);
	assert.match(rejected.stderr, /requires release-mode audit receipts/u);

	await writeFile(join(packages, `nightly-${changedName}`, `${changedName}.zip`), Buffer.alloc(bytes.length));
	await assert.rejects(verify(), /bytes differ from the audit/u);
});

function audit(identity) {
	const packageName = `${identity.productId}-${identity.targetId}.zip`;
	return {
		schemaVersion: 3,
		kind: 'milestone-5-package-audit',
		assessmentScope: { kind: 'package', ...identity },
		sourceRevision: REVISION,
		observedHeadRevision: REVISION,
		sourceRevisionBinding: {
			status: 'verified-clean-head',
			sourceRevision: REVISION,
		},
		repositoryInputsVerified: true,
		sourceInputsVerified: true,
		passed: true,
		status: 'passed',
		checks: { sources: [], payloads: [], package: null },
		failures: [],
		package: {
			status: 'installed-application-closure-audited',
			productId: identity.productId,
			targetId: identity.targetId,
			applicationVersion: APPLICATION_VERSIONS[identity.productId],
			sourceRevision: REVISION,
			runtimeManifest: {
				name: `runtime-manifest-${identity.productId}-${identity.targetId}.json`,
				byteLength: 100,
				sha256: DIGEST,
			},
			packages: [{
				label: 'archive',
				name: packageName,
				byteLength: 1_000,
				sha256: DIGEST,
				content: null,
			}],
			packageCount: 1,
			totalPackageBytes: 1_000,
		},
	};
}

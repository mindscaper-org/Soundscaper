#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { reportCoverageSummary } from './lib/coverage-gate-runner.mjs';
import {
	coverageMeasurementsFromAnalysis,
	describeCoverageFloorChange,
	tightenCoverageGates,
} from './lib/coverage-gate-tightening.mjs';
import {
	COVERAGE_GATE_CONFIGURATION_URL,
	analyzeCoverageSummary,
	formatCoverageScopes,
} from './lib/coverage-gates.mjs';
import { requireCoverageProfiles } from './lib/quality-coverage-profiles.ts';
import { readModuleExecutionPlan } from './lib/check-module-repository.ts';

/**
 * Raise the committed coverage floors to the coverage the shards just recorded.
 *
 * This is the counterpart of `npm run coverage:check`: the same merged report
 * over the same shard profiles, read to claim coverage a scope has gained
 * rather than to fail the build for coverage it has lost.
 *
 * @param {readonly string[]} argv
 */
function main(argv) {
	if (argv.length > 1) throw new RangeError(`Unknown coverage tighten arguments: ${argv.slice(1).join(' ')}`);
	const repositoryRoot = resolve(import.meta.dirname, '..');
	const shardDirectory = argv[0] ?? 'coverage/shards';
	const plan = process.env.SCAPE_MODULE_PLAN ? readModuleExecutionPlan(repositoryRoot, process.env.SCAPE_MODULE_PLAN) : null;
	if (plan?.mode === 'focused') throw new Error('Tightening repository coverage floors requires a complete Quality run.');
	requireCoverageProfiles(resolve(repositoryRoot, shardDirectory), plan);

	const summary = reportCoverageSummary(repositoryRoot, shardDirectory);
	const analysis = analyzeCoverageSummary(summary, repositoryRoot);
	process.stdout.write(formatCoverageScopes(analysis.scopes));
	const unclassified = analysis.failures.filter((failure) => failure.startsWith('Coverage reported unclassified'));
	if (unclassified.length > 0) throw new Error(unclassified.join('\n'));

	const configurationPath = fileURLToPath(COVERAGE_GATE_CONFIGURATION_URL);
	const configuration = JSON.parse(readFileSync(configurationPath, 'utf8'));
	const { configuration: tightened, changes } = tightenCoverageGates(
		configuration,
		coverageMeasurementsFromAnalysis(analysis),
	);
	if (changes.length === 0) {
		console.log(`No coverage floor has room to tighten against ${shardDirectory}.`);
		return;
	}
	writeFileSync(configurationPath, `${JSON.stringify(tightened, null, '\t')}\n`);
	console.log(`Tightened ${changes.length} coverage floor(s) against ${shardDirectory}:`);
	for (const change of changes) console.log(`  ${describeCoverageFloorChange(change)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2));
}

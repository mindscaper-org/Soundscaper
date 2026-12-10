/* SPDX-License-Identifier: AGPL-3.0-only */

import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readModuleExecutionPlan } from './lib/check-module-repository.ts';
import { requireCoverageProfiles } from './lib/quality-coverage-profiles.ts';
import { scoreQualityCoverage } from './lib/quality-score-coverage.ts';
import { qualityExecution } from './lib/quality-execution.ts';
import { readQualitySelection } from './quality-workflow-handoff.ts';

const root = resolve(import.meta.dirname, '..');
const plans = resolve(root, '.wrangler/quality-plans');
const coveragePlan = readModuleExecutionPlan(root, join(plans, 'coverage.json'));
const selection = readQualitySelection(join(plans, 'selection.json'), coveragePlan.revision);
if (!selection.combined) throw new Error('Quality did not select combined coverage.');

const directory = mkdtempSync(join(tmpdir(), 'scape-quality-union-'));
try {
	const sources = ['shared', ...selection.products];
	for (const scope of sources) {
		const plan = readModuleExecutionPlan(root, join(plans, `${scope}.json`));
		if (plan.qualitySharedChecks !== undefined || plan.qualityPartition !== (scope === 'shared' ? 'shared' : 'product')
			|| (scope !== 'shared' && plan.modules[0] !== scope)) {
			throw new Error(`Unexpected coverage plan for ${scope}.`);
		}
		if (!qualityExecution(plan).profiles.length) continue;
		const input = resolve(root, 'coverage/distributed', scope);
		requireCoverageProfiles(input, plan, true);
		for (const file of readdirSync(input).filter(name => name.endsWith('.json'))) {
			copyFileSync(join(input, file), join(directory, `${scope}-${file}`));
		}
	}
	mkdirSync(resolve(root, 'coverage'), { recursive: true });
	process.exitCode = scoreQualityCoverage(root, directory, coveragePlan) ? 0 : 1;
} finally {
	rmSync(directory, { recursive: true, force: true });
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { appendFileSync } from 'node:fs';
import { readModuleExecutionPlan, type RepositoryModulePlan } from './lib/check-module-repository.ts';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { qualityExecution } from './lib/quality-execution.ts';

export function writeQualityJobOutputs(plan: RepositoryModulePlan, output: string, summary?: string): void {
	const run = qualityExecution(plan);
	const values = { ...run, products: run.sites.join(','), browserCount: run.browser.length, firefoxCount: run.firefox.length };
	for (const [key, value] of Object.entries(values)) {
		appendFileSync(output, `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
	}
	if (summary) appendFileSync(summary,
		`Quality selected **${plan.mode}** checks for \`${plan.revision}\` (base \`${plan.comparisonRevision ?? 'full run'}\`).\n\n`
		+ `Products: ${run.sites.join(', ') || 'none'}. Node test files: ${plan.nodeTests.length}. Browser specs: ${plan.browserTests.length}.\n`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
	const [file] = process.argv.slice(2);
	const { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, SCAPE_QUALITY_SCOPE: scope } = process.env;
	if (!file || !output || !scope) throw new Error('Quality needs a scope, module plan and output file.');
	const plan = readModuleExecutionPlan(process.cwd(), file);
	const admitted = scope === 'shared' ? plan.qualityPartition === 'shared'
		: (plan.productGate || plan.qualityPartition === 'product') && plan.modules.length === 1 && plan.modules[0] === scope;
	if (!admitted) {
		throw new Error(`The module plan does not qualify ${scope}.`);
	}
	writeQualityJobOutputs(plan, output, summary);
}

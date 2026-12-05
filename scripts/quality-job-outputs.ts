/* SPDX-License-Identifier: AGPL-3.0-only */

import { appendFileSync } from 'node:fs';
import type { RepositoryModulePlan } from './lib/check-module-repository.ts';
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

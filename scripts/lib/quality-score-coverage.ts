/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runCoverageGate } from './coverage-gate-runner.mjs';
import { runModuleCoverageGate } from './check-module-coverage.ts';
import { parseModulePolicy } from './module-policy.ts';
import type { ModuleTestPlan } from './module-test-plan.ts';

export function scoreQualityCoverage(root: string, directory: string, plan?: ModuleTestPlan | null): boolean {
	const policy = parseModulePolicy(JSON.parse(readFileSync(resolve(root, 'config/module-policy.json'), 'utf8')));
	if (plan?.mode === 'focused') {
		for (const id of plan.modules) {
			if (!plan.productGate && !policy.modules.find(module => module.id === id)?.independent) {
				throw new Error(`Module ${id} requires the complete coverage union.`);
			}
		}
		return plan.modules.length === 0 || runModuleCoverageGate(root, directory, plan.modules, policy);
	}
	if (!runCoverageGate(root, directory)) return false;
	const independent = policy.modules.filter(module => module.independent).map(module => module.id);
	return independent.length === 0 || runModuleCoverageGate(root, directory, independent, policy);
}

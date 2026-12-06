/* SPDX-License-Identifier: AGPL-3.0-only */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ModuleTestPlan } from './module-test-plan.ts';
import { NODE_TEST_SHARD_IDS } from './node-test-shards.mjs';
import { qualityExecution } from './quality-execution.ts';

/** Admit exactly the CI evidence the current plan scheduled, including Chromium. */
export function requireCoverageProfiles(directory: string, plan?: ModuleTestPlan | null, includeDesktopFixture = false): void {
	const run = plan ? qualityExecution(plan) : null;
	const expected = run?.profiles ?? NODE_TEST_SHARD_IDS.map(id => `${id}.json`);
	if (includeDesktopFixture && run?.node.length) expected.push('desktop-runtime-fixture.json');
	const entries = existsSync(directory) ? readdirSync(directory) : [];
	const missing = expected.filter(name => {
		if (!entries.includes(name)) return true;
		const profile = statSync(join(directory, name));
		return !profile.isFile() || profile.size === 0;
	});
	if (missing.length) throw new Error(`${directory} is missing usable coverage for: ${missing.map(name => plan ? name : name.slice(0, -5)).join(', ')}.`);
	if (plan) {
		const extra = entries.filter(name => name.endsWith('.json') && !expected.includes(name));
		if (extra.length) throw new Error(`Unexpected coverage profiles outside the Quality plan: ${extra.join(', ')}.`);
	}
}

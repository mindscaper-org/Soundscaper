#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * @param {Record<string, {result?: string}>} results
 * @param {Pick<ReturnType<typeof import('./lib/quality-execution.ts').qualityExecution>, 'node'|'browser'|'firefox'|'native'|'gpu'>} [run]
 * @param {boolean} [sharedChecksRunHere]
 */
export function assertModuleCIResults(results, run, sharedChecksRunHere = true) {
	if (!results || typeof results !== 'object' || Array.isArray(results) || Object.keys(results).length === 0) {
		throw new Error('The Quality aggregate requires explicit prerequisite results.');
	}
	for (const id of ['build', 'tests', 'native-platform-compile', 'browser', 'firefox', 'browser-lightscaper-gpu', 'lint', 'typecheck', 'audits']) {
		const planned = !run || ({
			tests: run.node.length > 0, browser: run.browser.length > 0, firefox: run.firefox.length > 0,
			'native-platform-compile': run.native, 'browser-lightscaper-gpu': run.gpu,
			lint: sharedChecksRunHere, typecheck: sharedChecksRunHere, audits: sharedChecksRunHere,
		}[id] ?? true);
		const expected = planned ? 'success' : 'skipped';
		if (results[id]?.result !== expected) throw new Error(`Quality job ${id} expected ${expected}, received ${results[id]?.result ?? 'missing'}.`);
	}
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
	const { readModuleExecutionPlan } = await import('./lib/check-module-repository.ts');
	const { qualityExecution } = await import('./lib/quality-execution.ts');
	const run = qualityExecution(readModuleExecutionPlan(process.cwd(), process.env.SCAPE_MODULE_PLAN));
	assertModuleCIResults(JSON.parse(process.env.SCAPE_QUALITY_RESULTS ?? 'null'), run,
		process.env.SCAPE_QUALITY_REPOSITORY_SCOPE === 'true'
		|| process.env.SCAPE_QUALITY_SCOPE === undefined || process.env.SCAPE_QUALITY_SCOPE === 'shared');
}

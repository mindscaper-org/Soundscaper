/* SPDX-License-Identifier: AGPL-3.0-only */

import { qualityExecution } from '../../scripts/lib/quality-execution.ts';

// Evaluate just the matrix expressions emitted by the Build job. This lets
// budget and partition assertions inspect the largest possible workflow.
export function fullQualityMatrices(workflow: string): string {
	const run = qualityExecution({ mode: 'full', modules: [], products: [], nodeTests: [], browserTests: [], reasons: [] });
	for (const axis of ['node', 'browser', 'firefox'] as const) {
		workflow = workflow.replaceAll('${{ fromJSON(needs.build.outputs.' + axis + ') }}', '[' + run[axis].join(', ') + ']');
		workflow = workflow.replaceAll('${{ needs.build.outputs.' + axis + 'Count }}', String(run[axis].length));
	}
	return workflow.replaceAll('${{ fromJSON(needs.build.outputs.browserProjects) }}', '[' + run.browserProjects.join(', ') + ']')
		.replaceAll("${{ fromJSON(needs.build.outputs.browserParallel || '1') }}", String(run.browserParallel));
}

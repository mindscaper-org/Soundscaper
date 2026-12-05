/* SPDX-License-Identifier: AGPL-3.0-only */

import { fullQualityMatrices } from './helpers/full-quality-matrices.ts';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { NODE_TEST_SHARD_IDS } from '../scripts/lib/node-test-shards.mjs';
import { expandNpmScript, extractJob, npmScriptsRunBy, readWorkflow } from './helpers/workflow-jobs.js';

// Both workflows run the static gate and Node suite. Quality also scores the
// combined Node/Chromium coverage; desktop distribution only tests Electron.
// Both workflows split static checks across independent jobs. Desktop preview
// forwards the build's release scope through its aggregate quality job.
const WORKFLOWS = new Map([
	['quality.yml', { staticJobs: ['build', 'lint', 'typecheck', 'audits'], buildJob: 'build', historyJobs: ['audits'], coverageGate: true }],
	['desktop-preview.yml', { staticJobs: ['build', 'lint', 'typecheck', 'audits'], buildJob: 'build', historyJobs: ['build', 'audits'], coverageGate: false }],
]);

// `test:coverage` runs the whole Node suite and reports fresh local evidence.
// CI splits Node by owner and scores the union with its Chromium shards.
const SHARDED_EQUIVALENT = new Map([['test:coverage', ['test:shard', 'coverage:check']]]);

test('quality only cancels superseded pull-request runs', async () => {
	const workflow = await readWorkflow('quality.yml');
	const header = workflow.slice(0, workflow.indexOf('\njobs:\n'));

	assert.match(
		header,
		/^ {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/mu,
		'running main and manually dispatched work must not be interrupted by a newer invocation',
	);
});

test('desktop preview never cancels scheduled, tagged, or manual distribution runs', async () => {
	const workflow = await readWorkflow('desktop-preview.yml');
	const header = workflow.slice(0, workflow.indexOf('\njobs:\n'));
	assert.match(header, /^ {2}group: desktop-preview-and-nightly-\$\{\{ github\.run_id \}\}$/mu);
	assert.match(header, /^ {2}cancel-in-progress: false$/mu);
	assert.doesNotMatch(header, /workflow_run:/u);
});

test('push and manual test artifact packaging cannot be cancelled by another run', async () => {
	const workflow = await readWorkflow('desktop-nightly-tests.yml');
	const header = workflow.slice(0, workflow.indexOf('\njobs:\n'));

	assert.match(
		header,
		/^ {2}group: desktop-test-artifacts-\$\{\{ github\.run_id \}\}$/mu,
		'test artifact runs need unique groups',
	);
	assert.match(header, /^ {2}cancel-in-progress: false$/mu);
	assert.doesNotMatch(header, /workflow_run:/u);
});

test('npm run typecheck still covers every project in the tree', async () => {
	const { scripts } = await readPackageJson();
	const checked = new Set();
	const pending = ['typecheck'];
	for (const name of pending) {
		for (const match of scripts[name].matchAll(/tsc -p (\S+)/gu)) checked.add(match[1]);
		for (const match of scripts[name].matchAll(/npm run ([\w:-]+)/gu)) {
			if (!pending.includes(match[1])) pending.push(match[1]);
		}
	}

	const projects = [];
	for (const directory of ['', 'config/typescript/']) {
		const entries = await readdir(new URL(`../${directory}`, import.meta.url));
		projects.push(...entries.filter((entry) => /^tsconfig(?:\..+)?\.json$/u.test(entry) && entry !== 'tsconfig.base.json')
			.map((entry) => `${directory}${entry}`));
	}

	// The editor-facing test project is checked through two bounded CLI projects.
	const completeTests = 'config/typescript/tsconfig.tests.json';
	assert.deepEqual([...checked].sort(), projects.filter(project => project !== completeTests).sort(),
		'splitting typecheck across jobs may not quietly drop a project from the gate');
	const parse = (project) => {
		const path = fileURLToPath(new URL(`../${project}`, import.meta.url));
		const config = ts.getParsedCommandLineOfConfigFile(path, {}, {
			...ts.sys, onUnRecoverableConfigFileDiagnostic: (diagnostic) => assert.fail(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
		});
		assert.ok(config, project);
		assert.deepEqual(config.errors, [], project);
		return config;
	};
	const testShards = ['audio', 'remaining'].map(name => parse(`config/typescript/tsconfig.tests.${name}.json`));
	assert.deepEqual(
		[...new Set(testShards.flatMap(shard => shard.fileNames))].sort(),
		parse(completeTests).fileNames.sort(),
		'the two bounded projects must cover every file in the complete test project',
	);
});

test('quality runs every lint shard and typecheck project without per-shard runners', async () => {
	const lint = extractJob(await readWorkflow('quality.yml'), 'lint');
	const typecheck = extractJob(await readWorkflow('quality.yml'), 'typecheck');

	assert.match(lint, /^\s+run: npm run lint$/mu, 'the unfiltered lint command covers every shard');
	assert.match(typecheck, /^\s+run: npm run typecheck$/mu, 'the full typecheck command covers every project');
	assert.doesNotMatch(lint, /^\s+matrix:/mu);
	assert.doesNotMatch(typecheck, /^\s+matrix:/mu);
});

test('quality starts browser and Node checks after build and keeps static checks in the final gate', async () => {
	const workflow = await readWorkflow('quality.yml');
	const { staticJobs } = WORKFLOWS.get('quality.yml');
	const gate = `needs: [${staticJobs.join(', ')}]`;

	for (const jobName of staticJobs) {
		assert.doesNotMatch(extractJob(workflow, jobName), /^\s+needs:/mu,
			`${jobName} may not wait on another static check, or the gate is serial again`);
	}
	assert.ok(extractJob(workflow, 'native-platform-compile').includes(gate),
		'native compiles retain their complete static prerequisite');
	for (const jobName of ['tests', 'browser', 'firefox']) {
		assert.match(extractJob(workflow, jobName), /^\s+needs: build$/mu,
			`${jobName} must start once the verified build is ready`);
	}
	const coverage = extractJob(workflow, 'coverage');
	for (const jobName of ['tests', 'native-platform-compile', 'browser', 'lint', 'typecheck', 'audits']) {
		assert.match(coverage, new RegExp(`^\\s+needs: \\[[^\\]\\n]*\\b${jobName}\\b[^\\]\\n]*\\]$`, 'mu'),
			`coverage must wait for ${jobName} before reporting the union`);
	}
	const deploy = extractJob(workflow, 'deploy');
	assert.match(deploy, /^\s+needs: coverage$/mu, 'deployment must wait for the aggregate of every planned check');
});

test('quality gives both architecture ratchets the same event base revision', async () => {
	const audits = extractJob(await readWorkflow('quality.yml'), 'audits');
	const baseExpression = "${{ github.event_name == 'pull_request' && github.event.pull_request.base.sha || github.event_name == 'push' && github.ref_type == 'branch' && github.event.before || github.sha }}";
	for (const variable of ['CONTROLLER_DOMAIN_BASE_REVISION', 'MAINTAINABILITY_BASE_REVISION']) {
		assert.ok(
			audits.includes(`${variable}: ${baseExpression}`),
			`${variable} must select the pull-request or push base used by the architecture gate`,
		);
	}
});

for (const [workflowName, { staticJobs, buildJob, historyJobs, coverageGate }] of WORKFLOWS) {
	const gateJobs = [...staticJobs, 'tests', ...(coverageGate ? ['coverage'] : [])];

	test(`${workflowName} runs the static gate and Node suite across its gate jobs`, async () => {
		const { scripts } = await readPackageJson();
		const workflow = await readWorkflow(workflowName);
		const invoked = new Set(gateJobs.flatMap((jobName) => [...npmScriptsRunBy(extractJob(workflow, jobName))]));
		const performed = new Set([...invoked].flatMap((name) => expandNpmScript(scripts, name)));

		for (const step of expandNpmScript(scripts, 'check')) {
			const substitutes = !coverageGate && step === 'test:coverage'
				? ['test']
				: SHARDED_EQUIVALENT.get(step);
			if (substitutes === undefined) {
				assert.ok(performed.has(step), `${workflowName} never runs ${step}, which npm run check does`);
				continue;
			}
			for (const substitute of substitutes) {
				assert.ok(invoked.has(substitute), `${workflowName} must run ${substitute} to stand in for ${step}`);
			}
		}
	});

	test(`${workflowName} balances module suites across Node execution slots with coverage collected only for its union gate`, async () => {
		const workflow = await readWorkflow(workflowName);
		const tests = extractJob(fullQualityMatrices(workflow), 'tests');

		for (const shard of coverageGate ? NODE_TEST_SHARD_IDS.slice(0, 5) : NODE_TEST_SHARD_IDS) {
			assert.ok(tests.includes(shard), `the test matrix must name the ${shard} shard`);
		}
		if (coverageGate) {
			assert.match(tests, /npm run coverage:compact -- coverage\/shards\//u,
				'a shard has to hand its coverage on, or the merged threshold check is measuring less than the suite');
			assert.match(extractJob(workflow, 'coverage'), /^\s+needs: (?:tests|\[[^\]\n]*\btests\b[^\]\n]*\])$/mu,
				'the thresholds may only be checked once every shard has reported');
		} else {
			assert.match(tests, /npm run test -- --module-shard=/u);
			assert.doesNotMatch(tests, /coverage:|test:shard/u);
		}
	});

	test(`${workflowName} checks out the history the gate reads`, async () => {
		const workflow = await readWorkflow(workflowName);
		for (const jobName of [...historyJobs, 'tests']) {
			assert.deepEqual(
				[...extractJob(workflow, jobName).matchAll(/^\s+fetch-depth:\s*(\d+)\s*$/gmu)].map((match) => match[1]),
				['0'],
				`${workflowName} ${jobName} must fetch history because npm run audit:ci and `
					+ 'tests/milestone-5-package-audit.test.js read revision-bound Git inputs',
			);
		}
	});

	test(`${workflowName} publishes prepared website bytes only for browser consumers`, async () => {
		const workflow = await readWorkflow(workflowName);
		assert.doesNotMatch(workflow, /name: verified-site-build\n/u, 'the unprepared site artifact has no CI consumer');
		const publishers = gateJobs.filter((jobName) => extractJob(workflow, jobName).includes('name: verified-soundscaper-browser-site-build'));
		assert.deepEqual(publishers, coverageGate ? [buildJob] : [],
			'only workflows with browser consumers should upload the website build');
	});
}

async function readPackageJson() {
	return JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { PRODUCT_IDS } from '../src/common/product-identities.js';

const coordinator = '.github/workflows/quality.yml';
const revisionPattern = /^[a-f0-9]{40}$/u;
const integer = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

interface Artifact {
	readonly id: number;
	readonly name: string;
	readonly expired: boolean;
	readonly workflow_run: { id: number; repository_id: number; head_sha: string; head_repository_id: number } | null;
}

interface WorkflowRun {
	readonly id: number;
	readonly path: string;
	readonly event: string;
	readonly head_branch: string;
	readonly status: string;
	readonly conclusion: string | null;
	readonly html_url: string;
}

export interface QualitySelection {
	readonly schemaVersion: 1;
	readonly revision: string;
	readonly products: readonly string[];
	readonly combined: boolean;
	readonly equivalentPr: number | null;
}

export function readQualitySelection(file: string, revision: string): QualitySelection {
	const selection = JSON.parse(readFileSync(file, 'utf8')) as QualitySelection;
	if (selection.schemaVersion !== 1 || selection.revision !== revision || !revisionPattern.test(revision)
		|| !Array.isArray(selection.products) || new Set(selection.products).size !== selection.products.length
		|| selection.products.some(id => !PRODUCT_IDS.includes(id)) || typeof selection.combined !== 'boolean'
		|| (selection.equivalentPr !== null && (!integer(selection.equivalentPr) || selection.combined || selection.products.length > 0))) {
		throw new Error('Quality selection does not match the requested revision or scopes.');
	}
	return selection;
}

interface HandoffContext {
	readonly repository: string;
	readonly repositoryId: number;
	readonly headRepositoryId: number;
	readonly head: string;
	readonly revision: string;
	readonly event: string;
	readonly refName: string;
}

function github<T>(context: HandoffContext, path: string, args: readonly string[] = []): T {
	return JSON.parse(execFileSync('gh', ['api', '--method', 'GET', `repos/${context.repository}/actions/${path}`, ...args],
		{ encoding: 'utf8', timeout: 15_000, maxBuffer: 8 * 1024 ** 2 })) as T;
}

export function admissibleQualityArtifact(artifact: Artifact, context: HandoffContext, name: string, runId?: number): boolean {
	return artifact.name === name && !artifact.expired && integer(artifact.id) && artifact.workflow_run !== null
		&& integer(artifact.workflow_run.id) && artifact.workflow_run.repository_id === context.repositoryId
		&& artifact.workflow_run.head_repository_id === context.headRepositoryId && artifact.workflow_run.head_sha === context.head
		&& (runId === undefined || artifact.workflow_run.id === runId);
}

function artifactRun(context: HandoffContext, name: string, workflow: string, admit: (run: WorkflowRun) => boolean, runId?: number) {
	const { artifacts } = github<{ artifacts: Artifact[] }>(context, 'artifacts', ['-f', `name=${name}`, '-F', 'per_page=20']);
	for (const artifact of artifacts.filter(row => admissibleQualityArtifact(row, context, name, runId)).sort((a, b) => b.id - a.id)) {
		const run = github<WorkflowRun>(context, `runs/${artifact.workflow_run!.id}`);
		if (run.id === artifact.workflow_run!.id && run.path === workflow && admit(run)) return { artifact, run };
	}
	return undefined;
}

async function waitFor<T>(description: string, milliseconds: number, read: () => T | undefined, interval = 15_000): Promise<T> {
	const deadline = Date.now() + milliseconds;
	while (Date.now() < deadline) {
		try {
			const result = read();
			if (result !== undefined) return result;
		} catch (error) {
			if (!(error instanceof Error) || !('status' in error)) throw error;
			process.stderr.write(`GitHub was unavailable while waiting for ${description}.\n`);
		}
		await delay(interval);
	}
	throw new Error(`Timed out waiting for ${description}.`);
}

function coordinatorArtifact(context: HandoffContext, runId?: number) {
	return artifactRun(context, `quality-input-plans-${context.revision}`, coordinator, run => runId === undefined
		? run.event === context.event && (context.event === 'pull_request' || run.head_branch === context.refName)
		: run.event === 'workflow_dispatch' || run.event === 'schedule'
			|| (run.event === 'push' && run.head_branch === 'next' && context.refName === 'next'), runId);
}

async function waitForProducts(context: HandoffContext, artifactId: number, products: readonly string[]) {
	const pending = new Set(products);
	const runs = new Map<string, WorkflowRun>();
	const received = new Map<string, number>();
	const expectsDispatch = context.event === 'schedule' || (context.event === 'push' && context.refName === 'next');
	const launchDeadline = Date.now() + 15 * 60_000;
	await waitFor('the selected product workflows', 330 * 60_000, () => {
		for (const product of pending) {
			const runId = received.get(product);
			const run = runId === undefined
				? artifactRun(context, `quality-scope-${artifactId}-${product}`, `.github/workflows/quality-${product}.yml`,
					candidate => candidate.event === (expectsDispatch ? 'workflow_dispatch' : context.event))?.run
				: github<WorkflowRun>(context, `runs/${runId}`);
			if (run) received.set(product, run.id);
			if (run?.status === 'completed') {
				runs.set(product, run);
				pending.delete(product);
				process.stdout.write(`${product}: ${run.conclusion ?? 'unknown'} ${run.html_url}\n`);
			} else if (!received.has(product) && Date.now() >= launchDeadline) {
				pending.delete(product);
				process.stderr.write(`${product} did not acknowledge the current Quality plan.\n`);
			}
		}
		return pending.size === 0 ? true : undefined;
	}, 60_000);
	return runs;
}

function writeOutputs(values: Readonly<Record<string, string | number>>): void {
	if (!process.env.GITHUB_OUTPUT) throw new Error('Missing GitHub Actions output file.');
	appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(''));
}

async function main(command: string | undefined): Promise<void> {
	const env = process.env;
	const context: HandoffContext = { repository: env.GITHUB_REPOSITORY ?? '', repositoryId: Number(env.GITHUB_REPOSITORY_ID),
		headRepositoryId: Number(env.SCAPE_QUALITY_HEAD_REPOSITORY || env.GITHUB_REPOSITORY_ID), head: env.SCAPE_QUALITY_HEAD || env.GITHUB_SHA || '',
		revision: env.GITHUB_SHA ?? '', event: env.GITHUB_EVENT_NAME ?? '', refName: env.GITHUB_REF_NAME ?? '' };
	if (!context.repository || !integer(context.repositoryId) || !integer(context.headRepositoryId)
		|| !revisionPattern.test(context.revision) || !revisionPattern.test(context.head)) throw new Error('Missing Quality workflow identity.');
	if (command === 'find-plan') {
		const runId = env.SCAPE_QUALITY_PLAN_RUN ? Number(env.SCAPE_QUALITY_PLAN_RUN) : undefined;
		if (runId !== undefined && (!integer(runId) || env.SCAPE_QUALITY_DISPATCH_REVISION !== context.revision)) {
			throw new Error('The dispatched product workflow did not check out its requested revision.');
		}
		const found = await waitFor('the revision-bound Quality plan', 35 * 60_000, () => coordinatorArtifact(context, runId));
		writeOutputs({ artifact: found.artifact.id, run: found.run.id });
	} else if (command === 'admit-scope') {
		const selection = readQualitySelection('.wrangler/quality-plans/selection.json', context.revision);
		const product = env.SCAPE_QUALITY_PRODUCT;
		if (!product || !PRODUCT_IDS.includes(product)) throw new Error('Unknown product workflow.');
		writeOutputs({ selected: String(selection.products.includes(product)), combined: String(selection.combined) });
	} else if (command === 'wait-products') {
		const artifactId = Number(env.SCAPE_QUALITY_PLAN_ARTIFACT);
		const products = JSON.parse(env.SCAPE_QUALITY_PRODUCTS ?? 'null') as string[] | null;
		if (!integer(artifactId) || !Array.isArray(products) || new Set(products).size !== products.length
			|| products.some(id => !PRODUCT_IDS.includes(id))) throw new Error('Missing planned Quality workflows.');
		const runs = await waitForProducts(context, artifactId, products);
		const passed = products.filter(product => runs.get(product)?.conclusion === 'success');
		writeOutputs({ passed: JSON.stringify(passed), ...Object.fromEntries(passed.map(id => [id, runs.get(id)!.id])) });
		if (passed.length !== products.length) throw new Error(`Quality failed or was cancelled for ${products.filter(id => !passed.includes(id)).join(', ')}.`);
	} else if (command === 'wait-release') {
		const result = await waitFor('Quality coverage for the release tag', 330 * 60_000, () => {
			const found = coordinatorArtifact(context);
			return found?.run.status === 'completed' ? found.run : undefined;
		}, 60_000);
		if (result.conclusion !== 'success') throw new Error(`Quality for this tag ${result.conclusion ?? 'failed'}: ${result.html_url}.`);
	} else throw new Error('Unknown Quality workflow handoff command.');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main(process.argv[2]);

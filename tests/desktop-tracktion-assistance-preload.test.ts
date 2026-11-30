/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';

test('the sandboxed Tracktion editor exposes the authenticated assistance jobs without an audio engine bridge', async () => {
	const result = await build({ entryPoints: ['desktop/tracktion-assistance-sandbox-preload.ts'],
		bundle: true, write: false, format: 'cjs', platform: 'node', external: ['electron'], logLevel: 'silent' });
	const entry = result.outputFiles[0];
	assert.ok(entry);
	const calls: Array<[string, unknown]> = [];
	const exposed = new Map<string, unknown>();
	const jobId = 'a'.repeat(40);
	vm.runInNewContext(entry.text, {
		process: { isMainFrame: true },
		require(name: string) {
			assert.equal(name, 'electron');
			return {
				contextBridge: { exposeInMainWorld: (name: string, api: unknown) => exposed.set(name, api) },
				ipcRenderer: { async invoke(channel: string, value?: unknown) {
					calls.push([channel, value]);
					return { contractVersion: 1, jobId };
				} },
			};
		},
	});
	assert.deepEqual([...exposed.keys()], ['soundscaperTracktionModels']);
	const api = exposed.get('soundscaperTracktionModels') as { localAssistance: {
		createJob(): Promise<{ jobId: string }>;
		run(value: unknown): Promise<unknown>;
		workflow: { createJob(): Promise<{ jobId: string }> };
	} };
	assert.equal((await api.localAssistance.createJob()).jobId, jobId);
	assert.equal((await api.localAssistance.workflow.createJob()).jobId, jobId);
	await assert.rejects(api.localAssistance.run({ jobId, path: '/tmp/out.wav' }), /operation request/u);
	assert.deepEqual(calls, [
		['soundscaper:v1:assistance:operation:create', undefined],
		['soundscaper:v1:assistance:workflow:create', undefined],
	]);
});

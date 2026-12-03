/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import catalog from '../config/local-model-catalog.json' with { type: 'json' };
import { createTextToSpeechPort } from '../src/common/editor/ui/dialogs/text-to-speech-port-runtime.ts';

const jobId = 'a'.repeat(40);
const request = { text: 'First line\nSecond line', language: 'a', voiceId: 'af_heart', speed: 1 };
const entry = catalog.entries.find(({ modelId }) => modelId === 'kokoro-82m-v1.0')!;
const model = { modelId: entry.modelId, version: entry.version, task: entry.task,
	artifactSha256s: entry.artifacts.map(({ sha256 }) => sha256) };

test('cancelling while speech models are loading never opens a native job', async () => {
	const controller = new AbortController();
	const { port, calls } = fixture({ models: async () => { controller.abort(); return [model]; } });
	await assert.rejects(port.generate(request, controller.signal), { name: 'AbortError' });
	assert.deepEqual(calls, []);
});

test('cancelling in-flight speech text staging does not reserve a WAV output', async () => {
	const controller = new AbortController();
	const { port, calls } = fixture({ stage: () => { controller.abort(); } });
	await assert.rejects(port.generate(request, controller.signal), { name: 'AbortError' });
	assert.deepEqual(calls, ['create', 'stage', 'cancel', 'release']);
});

test('speech scripts with Windows line endings reach normal text staging', async () => {
	const refused = new Error('test stops after text admission');
	const { port, calls } = fixture({ stage: () => { throw refused; } });
	await assert.rejects(port.generate({ ...request, text: request.text.replaceAll('\n', '\r\n') },
		new AbortController().signal), (error) => error === refused);
	assert.deepEqual(calls, ['create', 'stage', 'release']);
});

test('speech cleanup preserves the original failure when its job release also fails', async () => {
	const stage = new Error('could not stage script');
	const release = new Error('could not release job');
	const { port } = fixture({ stage: () => { throw stage; }, release });
	await assert.rejects(port.generate(request, new AbortController().signal), (error) => {
		assert.ok(error instanceof AggregateError);
		assert.equal(error.cause, stage);
		assert.deepEqual(error.errors, [stage, release]);
		return true;
	});
});

function fixture(options: Readonly<{
	models?: () => Promise<readonly typeof model[]>;
	stage?: () => void;
	release?: Error;
}>) {
	const calls: string[] = [];
	const port = createTextToSpeechPort({ localAssistance: {
		models: options.models ?? (async () => [model]),
		createJob: async () => { calls.push('create'); return { contractVersion: 1, jobId }; },
		stageInput: async ({ role, mediaType, bytes, sha256 }: Readonly<{
			role: string; mediaType: string; bytes: Blob; sha256: string;
		}>) => {
			calls.push('stage');
			options.stage?.();
			return { claimVersion: 1, claimId: 'b'.repeat(40), jobId, role, mediaType, byteLength: bytes.size, sha256 };
		},
		reserveOutput: async (value: object) => {
			calls.push('reserve');
			return { ...value, claimVersion: 1, claimId: 'c'.repeat(40) };
		},
		run: async () => { throw new Error('Unexpected speech run'); },
		cancel: async () => { calls.push('cancel'); return { contractVersion: 1, jobId, outcome: 'not-active' }; },
		readOutput: async () => { throw new Error('Unexpected speech output'); },
		release: async () => { calls.push('release'); if (options.release) throw options.release; return true; },
		onProgress: () => () => undefined,
	} }, { loadInitial: async () => null, accept: async () => undefined });
	assert.ok(port);
	return { port, calls };
}

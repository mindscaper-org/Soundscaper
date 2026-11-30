/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createTracktionPlaybackWorkers } from '../src/soundscaper/tracktion-playback-workers.ts';
import { readParallelStackStatus } from '../src/common/editor/engine/parallel-stack-preferences.ts';
import type { TracktionProjectCommand } from '../src/soundscaper/tracktion-project-contract.ts';

test('Tracktion configures a stopped Edit once per worker preference and reports the peer’s effective worker count', async () => {
	const engine = {};
	const commands: TracktionProjectCommand[] = [];
	let preferences = { enabled: true, workerLimit: 4 as const, pipelineFrames: 1536 as const };
	const workers = createTracktionPlaybackWorkers(engine, async (command) => {
		commands.push(command);
		return { workerCount: Math.min(command.workers, 2) };
	}, () => preferences);
	const signal = new AbortController().signal;
	await workers.prepare('first', signal);
	workers.started(48_000);
	assert.deepEqual(readParallelStackStatus(engine), { state: 'active', workerCount: 2, sampleRate: 48_000 });
	workers.stopped();
	await workers.prepare('first', signal);
	assert.deepEqual(readParallelStackStatus(engine), { state: 'ready' });
	await workers.prepare('second', signal);
	preferences = { ...preferences, enabled: false };
	await workers.prepare('second', signal);
	workers.started(48_000);
	assert.deepEqual(readParallelStackStatus(engine), { state: 'off' });
	assert.deepEqual(commands, [
		{ kind: 'setPlaybackWorkers', sessionId: 'first', workers: 4 },
		{ kind: 'setPlaybackWorkers', sessionId: 'second', workers: 4 },
		{ kind: 'setPlaybackWorkers', sessionId: 'second', workers: 0 },
	]);
});

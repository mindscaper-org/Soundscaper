/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createTracktionWebBridge } from '../src/soundscaper/tracktion-web-bridge.ts';
import { browserFixture } from './helpers/tracktion-web-dialog-fixture.ts';

test('preparing the browser engine starts one worker and stages media only when needed', async (context) => {
	browserFixture(context);
	const requests: string[] = [];
	let starts = 0;
	let stopped = false;
	const worker = Object.assign(new EventTarget(), {
		postMessage({ id, request }: { id: number; request: { kind: string } }) {
			requests.push(request.kind);
			worker.dispatchEvent(new MessageEvent('message', { data: { id, value: { sampleRate: 48_000 } } }));
		},
		terminate() { stopped = true; },
	});
	const bridge = createTracktionWebBridge(() => { starts++; return worker as unknown as Worker; });
	bridge.warmEngine();
	bridge.warmEngine();
	assert.equal(starts, 1);
	assert.deepEqual(requests, []);
	const opened = await bridge.request({ kind: 'create', sampleRate: 48_000 });
	assert.equal(opened?.project.sampleRate, 48_000);
	assert.deepEqual(requests, ['create']);
	assert.equal(starts, 1);
	await bridge.dispose();
	assert.equal(stopped, true);
});

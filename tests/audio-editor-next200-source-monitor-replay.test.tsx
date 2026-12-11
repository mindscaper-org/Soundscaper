/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import SourceMonitorPanel from '../src/common/editor/ui/workspace/SourceMonitorPanel.jsx';
import { stoppedSourceMonitorTelemetry } from './helpers/source-monitor-telemetry-fixture.ts';
import { createSourceMonitorService } from '../src/common/editor/controller/clip-video/internal/source-monitor-service.ts';
import { deferred } from './helpers/async-test-control.ts';
import { installReactTestDom, reactProps } from './helpers/react-test-dom.ts';

Reflect.set(globalThis, 'React', React);

for (const frames of [1, 22]) test(`natural source end preserves the native replay boundary for ${frames} frames`, async () => {
	const f = await fixture(frames);
	try {
		await act(async () => { reactProps(f.play()).onClick(); });
		Reflect.set(f.video, 'currentTime', frames / 25); Reflect.set(f.video, 'ended', true);
		await act(async () => { reactProps(f.video).onEnded(); });
		assert.equal(f.monitor.view().positionFrame, frames - 1);
		assert.equal(Reflect.get(f.video, 'currentTime'), frames / 25, 'natural end must retain the native replay boundary');
		assert.equal(reactProps(f.play())['aria-pressed'], false);
		if (frames > 1) {
			await act(async () => { f.monitor.seek(5); });
			assert.equal(Reflect.get(f.video, 'currentTime'), f.monitor.view().mediaSeconds, 'manual seek away from end still positions its frame');
		}
	} finally { await f.close(); }
});

test('a decoder end flag during a paused seek does not suppress the last picture', async () => {
	const f = await fixture(4, 2_000);
	try {
		await act(async () => { f.monitor.seek(2); });
		Reflect.set(f.video, 'ended', true);
		await act(async () => { f.monitor.seek(3); });
		assert.equal(Reflect.get(f.video, 'currentTime'), f.monitor.view().mediaSeconds);
		assert.notEqual(Reflect.get(f.video, 'currentTime'), .002);
		await act(async () => { f.monitor.step(-1); });
		assert.equal(Reflect.get(f.video, 'currentTime'), f.monitor.view().mediaSeconds);
	} finally { await f.close(); }
});

test('an interrupted Play rejection leaves the newer Source Monitor playback running', async () => {
	const f = await fixture(22);
	try {
		const first = deferred<void>();
		let playCount = 0;
		let pauseCount = 0;
		Reflect.set(f.video, 'play', () => ++playCount === 1 ? first.promise : Promise.resolve());
		Reflect.set(f.video, 'pause', () => { pauseCount++; });
		await act(async () => { reactProps(f.play()).onClick(); });
		await act(async () => { reactProps(f.play()).onClick(); });
		await act(async () => { reactProps(f.play()).onClick(); });
		await act(async () => { first.reject(new DOMException('Interrupted by pause', 'AbortError')); });
		assert.equal(playCount, 2);
		assert.equal(pauseCount, 1);
		assert.equal(reactProps(f.play())['aria-pressed'], true);
	} finally { await f.close(); }
});

async function fixture(frames: number, frameRate = 25) {
	const dom = installReactTestDom();
	const global = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const previous = global.IS_REACT_ACT_ENVIRONMENT; global.IS_REACT_ACT_ENVIRONMENT = true;
	const { createRoot } = await import('react-dom/client');
	const root = createRoot(dom.container as unknown as Element);
	let render = (): void => undefined;
	const monitor = createSourceMonitorService({ lifetime: { assertActive() {} },
		getProject: () => ({ id: 'source-replay', sources: [{ id: 'camera', kind: 'video', name: 'Camera',
			sourceFrameCount: frames, frameRate: { num: frameRate, den: 1 } }] }),
		publishProjectState: () => { render(); },
	});
	monitor.openSource('camera');
	render = () => root.render(<SourceMonitorPanel
		controller={{ ...stoppedSourceMonitorTelemetry, actions: { video: { sourceMonitor: monitor, getSourceVisualData: () => ({ mediaUrl: 'source.mp4' }) } } }}
		snapshot={{ readOnly: false }} copy={{}} blocked={false} run={(operation: () => unknown) => operation()} />);
	await act(async () => { render(); });
	const video = dom.one('video');
	Reflect.set(video, 'play', () => Promise.resolve()); Reflect.set(video, 'pause', () => undefined);
	return { video, monitor, play: () => dom.one('[data-source-monitor-action="play"]'),
		async close() { await act(async () => { root.unmount(); }); dom.restore(); global.IS_REACT_ACT_ENVIRONMENT = previous; } };
}

/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as tick } from 'node:timers/promises';
import React, { act, useLayoutEffect } from 'react';
import { useMotionCanvasGeometry } from '../src/common/editor/ui/motionscaper/use-motion-canvas-geometry.ts';
import { prepareMotionMedia } from '../src/common/editor/motion-media-import.ts';
import { motionVector } from '../src/common/editor/motion-property.ts';
import type { MotionAssetReader } from '../src/common/editor/motion-render-resources.ts';
import { createMotionLayer, createMotionscaperProject } from '../src/motionscaper/editor-project.ts';
import { motionscaperCanvasScene } from '../src/motionscaper/editor-canvas-transform.ts';
import { deferred } from './helpers/async-test-control.ts';
import { installReactTestDom } from './helpers/react-test-dom.ts';
import { motionWavFixture } from './helpers/motion-media-fixture.ts';

type Request = Parameters<typeof useMotionCanvasGeometry>[0];
type Geometry = ReturnType<typeof useMotionCanvasGeometry>;
const waveform = new Blob([motionWavFixture(2, 48000 * 10)], { type: 'audio/wav' });

async function fixture() {
	const { asset } = await prepareMotionMedia(waveform, { id: 'sound', name: 'Audio.wav' });
	const initial = createMotionscaperProject({ id: 'canvas-audio', compositionId: 'main', title: 'Geometry audio', width: 100, height: 100 });
	const layer = createMotionLayer({ id: 'owner', name: 'Owner', durationFrames: 300, content: { kind: 'null' } });
	const position = {
		...motionVector([0, 0, 0]), expression: { source: '[audioAmplitude("sound", time, 0.02), 0, 0]', enabled: true, references: [] },
	};
	const composition = { ...initial.compositions[0]!, layers: [{ ...layer, transform: { ...layer.transform, position } }] };
	const project = { ...initial, assets: [asset], compositions: [composition, { ...composition, id: 'second', name: 'Second' }] };
	return {
		asset,
		request: (num: number, compositionId = 'main'): Request => ({ project, compositionId, frame: { num, den: 1 } }),
	};
}

async function mountGeometry() {
	const dom = installReactTestDom();
	const actFlag = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
	Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
	const { createRoot } = await import('react-dom/client');
	const root = createRoot(dom.container as unknown as Element);
	let latest: Geometry | null = null;
	function Subject({ request, store }: Readonly<{ request: Request; store: MotionAssetReader }>) {
		const model = useMotionCanvasGeometry(request, store);
		useLayoutEffect(() => { latest = model; }, [model]);
		return null;
	}
	const render = (request: Request, store: MotionAssetReader) => act(async () => root.render(React.createElement(Subject, { request, store })));
	return {
		render,
		snapshot: () => latest,
		async settle() {
			const deadline = performance.now() + 5000;
			while (!latest?.scene && !latest?.error && performance.now() < deadline) await act(async () => { await tick(2); });
			assert.ok(latest?.scene || latest?.error, 'The geometry query never settled.');
			return latest;
		},
		async close() {
			await act(async () => root.unmount());
			if (actFlag) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actFlag);
			else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
			dom.restore();
		},
	};
}

test('audio-driven Canvas keeps one verified source through frame and composition seeks', async () => {
	const { asset, request } = await fixture();
	const geometry = await mountGeometry();
	let reads = 0;
	const store: MotionAssetReader = { readAsset: value => {
		assert.equal(value.sha256, asset.sha256);
		reads++;
		return Promise.resolve(waveform);
	} };
	try {
		const queries = [request(0), request(1), request(2, 'second'), request(3), request(1)];
		const anchors: number[] = [];
		for (const query of queries) {
			await geometry.render(query, store);
			const result = await geometry.settle();
			assert.equal(result.error, null);
			assert.ok(result.scene && result.preparedAudio);
			assert.deepEqual(result.scene, motionscaperCanvasScene({ ...query, expression: { preparedAudio: result.preparedAudio } }));
			anchors.push(result.scene.layers[0]!.anchor[0]);
		}
		assert.deepEqual(anchors, [0.19730719704279115, 0.2921128992053611, 0.2840449727228668, 0.28444993146266456, 0.2921128992053611]);
		assert.equal(reads, 1);
	} finally { await geometry.close(); }
});

test('audio-driven Canvas cancels a held seek and publishes only the current frame and authority', { timeout: 10000 }, async () => {
	const { request } = await fixture();
	const geometry = await mountGeometry();
	const held = deferred<Blob | null>();
	const started = deferred<void>();
	let reads = 0;
	const store: MotionAssetReader = { readAsset: () => {
		if (++reads !== 1) return Promise.resolve(waveform);
		started.resolve(undefined);
		return held.promise;
	} };
	try {
		await geometry.render(request(1), store);
		await started.promise;
		const latest = request(3);
		await geometry.render(latest, store);
		const first = await geometry.settle();
		assert.equal(first.scene?.layers[0]?.anchor[0], 0.28444993146266456);
		await act(async () => held.resolve(null));
		assert.equal(geometry.snapshot(), first);

		const replacement: MotionAssetReader = { readAsset: () => Promise.reject(new Error('Replacement audio unavailable.')) };
		await geometry.render(latest, replacement);
		assert.deepEqual(await geometry.settle(), { scene: null, error: 'Replacement audio unavailable.' });
		await geometry.render(latest, store);
		assert.deepEqual((await geometry.settle()).scene, first.scene);
		assert.equal(reads, 3, 'Reactivating an asset reader acquires fresh authority.');

		const nextProject = { ...latest.project, title: 'A different project at the same numeric revision' };
		await geometry.render({ ...latest, project: nextProject }, store);
		assert.notEqual((await geometry.settle()).scene?.revisionDigest, first.scene?.revisionDigest);
		assert.equal(reads, 4);
	} finally { held.resolve(null); await geometry.close(); }
});

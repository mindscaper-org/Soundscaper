/* SPDX-License-Identifier: AGPL-3.0-only */
import test from 'node:test';
import assert from 'node:assert/strict';
import CanvasKitInit from 'canvaskit-wasm';
import { createMotionscaperProject, createMotionLayer } from '../src/motionscaper/editor-project.ts';
import { createMotionscaperRevision } from '../src/common/editor/motion-project-revision.ts';
import { createMotionCompositionOffer } from '../src/common/editor/motion-link-protocol.ts';
import { createCanvasKitMotionRasterizer } from '../src/common/editor/motion-canvaskit-rasterizer.ts';
import { motionColor, motionVector } from '../src/common/editor/motion-property.ts';
import { createFramescaperCompositionSource } from '../src/framescaper/editor-composition-link-source.ts';
import { createFramescaperSuccessorRuntime } from '../src/framescaper/editor-project-successor-runtime.ts';
import { createFramescaperCompositionFrameSource } from '../src/framescaper/editor-composition-link-frame-source.ts';
import { createMotionTrackingResult, createMotionTrackingSettings } from '../src/common/editor/motion-tracking-contract.ts';
import { createMotionTrackingBinding } from '../src/common/editor/motion-tracking-authority.ts';
import { applyMotionscaperCommands } from '../src/motionscaper/editor-project-commands.ts';
import { createMotionscaperTrackingCommands } from '../src/motionscaper/editor-tracking-commands.ts';
import { trackingProject } from './helpers/motionscaper-tracking-fixture.ts';

const kit = await CanvasKitInit();
function fixture() {
	const motion = createMotionscaperProject({ id: 'motion', title: 'Scene', compositionId: 'main', width: 4, height: 2, durationFrames: 3, frameRate: { num: 30000, den: 1001 } });
	const layer = createMotionLayer({ id: 'card', name: 'Card', durationFrames: 3, content: { kind: 'solid', color: motionColor([1, 0, 0, 0.5]), size: motionVector([2, 2]) } });
	const animated = { ...layer, transform: { ...layer.transform, position: { ...motionVector([0, 0, 0]), expression: { enabled: true, source: '[time * 60, 0, 0]', references: [] } } } };
	const offer = createMotionCompositionOffer('main', createMotionscaperRevision({ ...motion, compositions: [{ ...motion.compositions[0], layers: [animated] }] }));
	const linked = createFramescaperCompositionSource({ sourceId: 'linked', offer, sampleRate: 48000 });
	const project = { ...createFramescaperSuccessorRuntime({ line: 'successor' }).createProject({ sources: [linked.source] }), compositionLinks: [linked.link] };
	const rasterizer = createCanvasKitMotionRasterizer(kit, { assets: [], fallbackFonts: [], async loadAsset() { throw new Error('Encoded asset access is forbidden for this retained solid.'); } });
	return { project, linked, rasterizer };
}
test('successor frame routing uses retained composition ordinals for forward, reverse and arbitrary seeks without encoded media', async () => {
	const { project, rasterizer } = fixture(); let leases = 0, releases = 0;
	const source = createFramescaperCompositionFrameSource({ project, purpose: 'final', acquire: async () => { leases++; return { rasterizer, async release() { releases++; } }; } });
	const signal = new AbortController().signal;
	try {
		assert.equal(source.ownsSource('linked'), true); assert.equal(source.ownsSource('ordinary'), false); assert.equal(await source.capture({ sourceId: 'ordinary' }, signal), null);
		const last = await source.capture({ sourceId: 'linked', presentationDescriptor: { drawableSourceFrame: 2 } }, signal); assert.ok(last);
		const first = await source.capture({ sourceId: 'linked', presentationDescriptor: { drawableSourceFrame: 0 } }, signal); assert.ok(first);
		assert.notDeepEqual(last.pixels, first.pixels); assert.deepEqual([...first.pixels.slice(0, 4)], [255, 0, 0, 128]);
		const saved = last.pixels.slice(); last.pixels.fill(0);
		assert.deepEqual((await source.resolve({ sourceId: 'linked', sourceFrame: 2, width: 4, height: 2, signal })).pixels, saved);
		assert.equal(leases, 2); assert.equal(releases, 2);
		await assert.rejects(source.resolve({ sourceId: 'linked', sourceFrame: 3, width: 4, height: 2, signal }), /frame|duration/iu);
		await assert.rejects(source.capture({ sourceId: 'linked', presentationDescriptor: { drawableSourceFrame: -1 } }, signal), /frame/iu);
	} finally { await source.dispose(); }
});
test('successor source cache evicts within its budget and failed renders remain retryable without replacing pinned revision', async () => {
	const { project, rasterizer } = fixture(); let fail = true, leases = 0, releases = 0;
	const source = createFramescaperCompositionFrameSource({ project, purpose: 'preview', maximumCacheBytes: 32, acquire: async (offer) => {
		assert.equal(offer.revision.digest, project.compositionLinks[0]!.acceptedDigest); leases++;
		return { rasterizer: fail ? { ...rasterizer, async rasterize() { throw new Error('Planned scene failure'); } } : rasterizer, async release() { releases++; } };
	} }); const signal = new AbortController().signal;
	try {
		await assert.rejects(source.resolve({ sourceId: 'linked', sourceFrame: 0, width: 4, height: 2, signal }), /Planned scene failure/u); fail = false;
		await source.resolve({ sourceId: 'linked', sourceFrame: 0, width: 4, height: 2, signal });
		await source.resolve({ sourceId: 'linked', sourceFrame: 1, width: 4, height: 2, signal });
		await source.resolve({ sourceId: 'linked', sourceFrame: 0, width: 4, height: 2, signal });
		assert.equal(leases, 4); assert.equal(releases, 4); assert.equal(source.snapshot().cacheBytes, 32);
	} finally { await source.dispose(); }
});
test('resizing a cached linked frame preserves nearest RGBA pixels without allocating a byte view per output pixel', async (context) => {
	const { project, rasterizer } = fixture();
	const source = createFramescaperCompositionFrameSource({ project, purpose: 'preview',
		acquire: async () => ({ rasterizer, async release() {} }),
	});
	const request = { sourceId: 'linked', sourceFrame: 0, signal: new AbortController().signal };
	try {
		const original = await source.resolve({ ...request, width: 4, height: 2 });
		const expected = new Uint8Array(3 * 1 * 4);
		for (const [index, column] of [0, 1, 2].entries()) {
			expected.set(original.pixels.slice(column * 4, column * 4 + 4), index * 4);
		}
		const subarray = context.mock.method(Uint8Array.prototype, 'subarray');
		const resized = await source.resolve({ ...request, width: 3, height: 1 });
		assert.deepEqual(resized.pixels, expected);
		assert.equal(subarray.mock.callCount(), 0);
	} finally { await source.dispose(); }
});
test('a completed linked-frame request frees capacity before handing back its pixels', async () => {
	const { project, rasterizer } = fixture();
	const source = createFramescaperCompositionFrameSource({ project, purpose: 'preview',
		acquire: async () => ({ rasterizer, async release() {} }),
	});
	const request = { sourceId: 'linked', sourceFrame: 0, width: 4, height: 2, signal: new AbortController().signal };
	const queued = Array.from({ length: 8 }, () => source.resolve(request));
	try {
		await assert.rejects(source.resolve(request), /queue is full/u);
		const first = await queued[0]!;
		const replacement = await source.resolve(request);
		assert.deepEqual(replacement.pixels, first.pixels);
		assert.equal((await Promise.all(queued)).length, 8);
	} finally { await Promise.allSettled(queued); await source.dispose(); }
});
test('an uncached linked frame needs no intermediate copy of its owned display carrier', async (context) => {
	const { project, rasterizer } = fixture();
	const source = createFramescaperCompositionFrameSource({ project, purpose: 'preview',
		acquire: async () => ({ rasterizer, async release() {} }),
	});
	const from = context.mock.method(Uint8Array, 'from');
	const request = { sourceId: 'linked', sourceFrame: 0, width: 4, height: 2, signal: new AbortController().signal };
	try {
		const first = await source.resolve(request);
		assert.deepEqual([...first.pixels.slice(0, 4)], [255, 0, 0, 128]);
		const expected = first.pixels.slice();
		first.pixels.fill(0);
		assert.deepEqual((await source.resolve(request)).pixels, expected);
		const intermediateCopies = from.mock.calls.filter(({ arguments: [input] }) => input instanceof Uint8ClampedArray && input.length === 32);
		assert.equal(intermediateCopies.length, 0);
	} finally { await source.dispose(); }
});
test('a stale tracking application in a different saved link does not prevent rendering the selected link', async () => {
	const { project, rasterizer } = fixture();
	const original = trackingProject();
	const settings = createMotionTrackingSettings({ mode: 'point', firstFrame: 0, frameCount: 2, points: [[20, 20]] });
	const result = createMotionTrackingResult({ id: 'tracker', binding: createMotionTrackingBinding(original, 'comp', 'source', settings), settings,
		samples: [0, 1].map(frame => ({ frame, status: 'tracked', points: [[20 + frame, 20]], confidence: 1, error: 0 })),
	});
	const tracked = applyMotionscaperCommands(original, createMotionscaperTrackingCommands(original, { type: 'accept', compositionId: 'comp', result }));
	const applied = applyMotionscaperCommands(tracked, createMotionscaperTrackingCommands(tracked, {
		type: 'apply-point', compositionId: 'comp', analysisId: 'tracker', targetLayerId: 'overlay', replaceAnimation: false,
	}));
	const layer = applied.compositions[0]!.layers.find(candidate => candidate.id === 'overlay')!;
	const stale = applyMotionscaperCommands(applied, [{ type: 'layer/replace', compositionId: 'comp',
		layer: { ...layer, transform: { ...layer.transform, position: motionVector([12, 0, 0]) } },
	}]);
	const broken = createFramescaperCompositionSource({ sourceId: 'second-link', sampleRate: 48000,
		offer: createMotionCompositionOffer('comp', createMotionscaperRevision(stale)),
	});
	const mixed = { ...createFramescaperSuccessorRuntime({ line: 'successor' }).createProject({ sources: [...project.sources, broken.source] }),
		compositionLinks: [...project.compositionLinks, broken.link],
	};
	const acquired: string[] = [];
	const source = createFramescaperCompositionFrameSource({ project: mixed, purpose: 'preview', acquire: async (offer) => {
		acquired.push(offer.revision.projectId);
		return { rasterizer, async release() {} };
	} });
	const request = { sourceFrame: 0, width: 4, height: 2, signal: new AbortController().signal };
	try {
		assert.deepEqual([...(await source.resolve({ ...request, sourceId: 'linked' })).pixels.slice(0, 4)], [255, 0, 0, 128]);
		await assert.rejects(source.resolve({ ...request, sourceId: 'second-link' }), /reapply|detach/u);
		assert.deepEqual(acquired, ['motion']);
	} finally { await source.dispose(); }
});
test('successor source cancellation and disposal release the active closure before refusing later captures', async () => {
	const { project, rasterizer } = fixture(); let started!: () => void, finish!: () => void, releases = 0;
	const ready = new Promise<void>(resolve => { started = resolve; }); const wait = new Promise<void>(resolve => { finish = resolve; });
	const source = createFramescaperCompositionFrameSource({ project, purpose: 'final', acquire: async () => { started(); await wait; return { rasterizer, async release() { releases++; } }; } });
	const pending = source.resolve({ sourceId: 'linked', sourceFrame: 0, width: 4, height: 2, signal: new AbortController().signal });
	const rejected = assert.rejects(pending, { name: 'AbortError' }); await ready; const close = source.dispose(); finish(); await rejected; await close;
	assert.equal(releases, 1); assert.equal(source.snapshot().cacheBytes, 0);
	await assert.rejects(source.capture({ sourceId: 'linked', presentationDescriptor: { drawableSourceFrame: 0 } }, new AbortController().signal), /closed|disposed/u);
});

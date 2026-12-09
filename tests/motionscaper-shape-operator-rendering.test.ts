/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import Init from 'canvaskit-wasm';
import type { CanvasKit, Path, PathBuilder } from 'canvaskit-wasm';
import { createCanvasKitMotionRasterizer } from '../src/common/editor/motion-canvaskit-rasterizer.ts';
import { renderMotionCompositionFrame } from '../src/common/editor/motion-composition-renderer.ts';
import { createMotionShapeOperator } from '../src/common/editor/motion-authoring-operators.ts';
import { createMotionLayer, createMotionscaperProject } from '../src/motionscaper/editor-project.ts';
import { compileMotionscaperProject } from '../src/motionscaper/editor-project-evaluation.ts';
import { motionColor, motionScalar, motionVector } from '../src/common/editor/motion-property.ts';
import { motionRectanglePath } from '../src/common/editor/motion-shape-primitives.ts';
import { motionLocalSourceBounds } from '../src/common/editor/motion-local-raster.ts';
import type { MotionShapeOperator } from '../src/common/editor/motion-authoring-operators.ts';
import type { MotionShape } from '../src/common/editor/motion-composition.ts';

const kit = await Init(); const project = createMotionscaperProject({ id: 'shapes', title: 'Shapes', compositionId: 'main', width: 64, height: 32 });
const raster = createCanvasKitMotionRasterizer(kit, { assets: [], fallbackFonts: [], async loadAsset() { throw new Error('No assets.'); } });
const rect = (id: string, x: number = 0): MotionShape => ({ id, path: motionRectanglePath({ x, y: 4, width: 8, height: 8 }), fill: motionColor([1, 0, 0, 1]), stroke: null });
const frame = (operators: readonly MotionShapeOperator[], shapes: readonly MotionShape[] = [rect('one')], masked: boolean = false) => {
	const base = createMotionLayer({ id: 'layer', name: 'Shapes', durationFrames: 300, content: { kind: 'shapes', shapes, operators } });
	const layer = masked ? { ...base, masks: [{ id: 'mask', path: motionRectanglePath({ x: -40, y: 0, width: 40, height: 32 }), opacity: motionScalar(1), feather: motionVector([0, 0]), expansion: motionScalar(0), inverted: false, operation: 'add' as const }], transform: { ...base.transform, position: motionVector([32, 0, 0]) } } : base;
	return compileMotionscaperProject({ ...project, compositions: [{ ...project.compositions[0], layers: [layer] }] }).evaluate({ compositionId: 'main', time: 0 });
};
const alpha = (surface: Awaited<ReturnType<typeof renderMotionCompositionFrame>>, x: number, y: number = 8) => surface.pixels[(y * 64 + x) * 4 + 3]!;
const repeat = createMotionShapeOperator({ id: 'repeat', kind: 'repeater' });

test('repeater copies preserve authored transforms, fractional opacity and negative local origins through masks', async () => {
	const own = { ...repeat, copies: motionScalar(2.5), transform: { ...repeat.transform, position: motionVector([12, 0]) } };
	const evaluated = frame([own]); const rendered = await renderMotionCompositionFrame(evaluated, { rasterizer: raster });
	assert.equal(alpha(rendered, 4), 1); assert.equal(alpha(rendered, 16), 1); assert.equal(alpha(rendered, 28), 0.5); assert.equal(alpha(rendered, 40), 0);
	assert.deepEqual(new Set(rendered.consumedOperationIds), new Set(evaluated.requiredOperationIds));
	const negative = await renderMotionCompositionFrame(frame([{ ...repeat, copies: motionScalar(2), offset: motionScalar(1), transform: { ...repeat.transform, position: motionVector([-12, 0]) } }], undefined, true), { rasterizer: raster });
	assert.equal(alpha(negative, 12), 1); assert.equal(alpha(negative, 24), 1); assert.equal(alpha(negative, 36), 0);
});

test('repeating many shapes reuses native geometry and matches individually positioned paths', async () => {
	const shapes = Array.from({ length: 32 }, (_, index) => rect(`shape-${index}`, index % 8));
	const copies = { ...repeat, copies: motionScalar(16), transform: { ...repeat.transform, position: motionVector([2, 0]) } };
	const expanded = Array.from({ length: 16 }, (_, instance) => shapes.map((shape, index) => rect(`${shape.id}-${instance}`, index % 8 + instance * 2))).flat();
	let nativeCopies = 0;
	const native = { ...kit, PathBuilder: new Proxy(kit.PathBuilder, { construct(target, args) {
		const builder = Reflect.construct(target, args) as PathBuilder;
		const detach = builder.detachAndDelete.bind(builder);
		builder.detachAndDelete = () => {
			const path = detach(); const copy = path.copy.bind(path);
			path.copy = () => { nativeCopies++; return copy(); };
			return path;
		};
		return builder;
	} }) };
	const instrumented = createCanvasKitMotionRasterizer(native, { assets: [], fallbackFonts: [], async loadAsset() { throw new Error('No assets.'); } });
	const authored = await renderMotionCompositionFrame(frame([], expanded), { rasterizer: raster });
	const repeated = await renderMotionCompositionFrame(frame([copies], shapes), { rasterizer: instrumented });
	assert.deepEqual(repeated.pixels, authored.pixels);
	assert.equal(nativeCopies, 0);
});

test('unused open path endpoint handles cannot expand the local raster or hide visible strokes', async () => {
	const stroke = { width: motionScalar(2), color: motionColor([1, 0, 0, 1]), lineCap: 'butt' as const, lineJoin: 'round' as const };
	const zero = [0, 0] as const;
	const path = rect('stroke').path;
	const points = [{ point: [4, 8] as const, inTangent: zero, outTangent: zero }, { point: [20, 8] as const, inTangent: zero, outTangent: zero }];
	const plain: MotionShape = { id: 'plain', fill: null, stroke, path: { ...path, value: { closed: false, vertices: points } } };
	const kept: MotionShape = { ...plain, path: { ...plain.path, value: { closed: false, vertices: [
		{ ...points[0]!, inTangent: [-100000, -100000] }, { ...points[1]!, outTangent: [100000, 100000] },
	] } } };
	const operators = [[], [createMotionShapeOperator({ id: 'trim', kind: 'trim-paths' })]];
	for (const steps of operators) {
		const expected = frame(steps, [plain]); const actual = frame(steps, [kept]);
		assert.deepEqual(motionLocalSourceBounds(actual.layers[0]!.state, new Map()), motionLocalSourceBounds(expected.layers[0]!.state, new Map()));
		const before = await renderMotionCompositionFrame(expected, { rasterizer: raster });
		const after = await renderMotionCompositionFrame(actual, { rasterizer: raster });
		assert.equal(alpha(after, 10), 1);
		assert.deepEqual(after.pixels, before.pixels);
	}
});

test('shapes without paint cannot expand output bounds but remain Boolean geometry', async () => {
	const distant: MotionShape = { ...rect('distant'), fill: null, path: motionRectanglePath({ x: 10000, y: 10000, width: 8, height: 8 }) };
	const nearby: MotionShape = { ...rect('operand', 4), fill: null };
	const painted = rect('painted');
	for (const steps of [[], [repeat]]) {
		const expected = await renderMotionCompositionFrame(frame(steps, [painted]), { rasterizer: raster });
		const rendered = await renderMotionCompositionFrame(frame(steps, [painted, distant]), { rasterizer: raster });
		assert.deepEqual(rendered.pixels, expected.pixels);
	}
	const subtract = { ...createMotionShapeOperator({ id: 'subtract', kind: 'boolean' }), mode: 'subtract' as const };
	const cut = await renderMotionCompositionFrame(frame([subtract], [painted, nearby]), { rasterizer: raster });
	assert.equal(alpha(cut, 2), 1);
	assert.equal(alpha(cut, 6), 0);
	const union = createMotionShapeOperator({ id: 'union', kind: 'boolean' });
	const united = await renderMotionCompositionFrame(frame([union], [painted, nearby]), { rasterizer: raster });
	assert.equal(alpha(united, 10), 1);
});

test('ordered boolean operators combine geometry while inheriting the first current shape appearance', async () => {
	const second = { ...rect('two', 4), fill: motionColor([0, 1, 0, 1]) };
	for (const [mode, expected] of Object.entries({ union: [1, 1, 1], subtract: [1, 0, 0], intersect: [0, 1, 0], xor: [1, 0, 1] })) {
		const operator = { ...createMotionShapeOperator({ id: 'boolean', kind: 'boolean' }), mode: mode as 'union' | 'subtract' | 'intersect' | 'xor' };
		const surface = await renderMotionCompositionFrame(frame([operator], [rect('one'), second]), { rasterizer: raster });
		assert.deepEqual([alpha(surface, 2), alpha(surface, 6), alpha(surface, 10)], expected); assert.equal(surface.pixels[(8 * 64 + 6) * 4 + 1], 0);
	}
});

test('trim paths retain perimeter arclength and simultaneous order across the current shape list', async () => {
	const path = motionRectanglePath({ x: 2, y: 4, width: 8, height: 8 });
	const stroke: MotionShape = { id: 'stroke', path, fill: null, stroke: { width: motionScalar(2), color: motionColor([1, 1, 1, 1]), lineCap: 'butt', lineJoin: 'miter' } };
	const trim = { ...createMotionShapeOperator({ id: 'trim', kind: 'trim-paths' }), end: motionScalar(0.25) };
	const first = await renderMotionCompositionFrame(frame([trim], [stroke]), { rasterizer: raster });
	assert.equal(alpha(first, 6, 4), 1); assert.equal(alpha(first, 10, 8), 0); assert.equal(alpha(first, 6, 12), 0);
	const other = { ...stroke, id: 'other', path: motionRectanglePath({ x: 18, y: 4, width: 8, height: 8 }) };
	const simultaneous = await renderMotionCompositionFrame(frame([{ ...trim, mode: 'simultaneous', end: motionScalar(0.5) }], [stroke, other]), { rasterizer: raster });
	assert.equal(alpha(simultaneous, 6, 4), 1); assert.equal(alpha(simultaneous, 22, 4), 0);
});

test('repeater opacity isolates the complete fill and stroke appearance and moves gradient coordinates', async () => {
	const shape: MotionShape = { ...rect('gradient'), fill: { kind: 'linear-gradient', start: motionVector([0, 0]), end: motionVector([8, 0]), stops: [{ id: 'red', offset: motionScalar(0), color: motionColor([1, 0, 0, 1]) }, { id: 'blue', offset: motionScalar(1), color: motionColor([0, 0, 1, 1]) }] },
		stroke: { width: motionScalar(4), color: motionColor([0, 1, 0, 1]), lineCap: 'round', lineJoin: 'round' } };
	const surface = await renderMotionCompositionFrame(frame([{ ...repeat, copies: motionScalar(2), startOpacity: motionScalar(0.5), endOpacity: motionScalar(0.5), transform: { ...repeat.transform, position: motionVector([16, 0]) } }], [shape]), { rasterizer: raster });
	assert.equal(alpha(surface, 1), 0.5); assert.equal(alpha(surface, 17), 0.5);
	assert.deepEqual(Array.from(surface.pixels.slice((8 * 64 + 4) * 4, (8 * 64 + 4) * 4 + 4)), Array.from(surface.pixels.slice((8 * 64 + 20) * 4, (8 * 64 + 20) * 4 + 4)));
});

test('cubic trims use curved arclength, wrapped offsets and the authored operator order', async () => {
	const curve: MotionShape = { id: 'curve', fill: null, stroke: { width: motionScalar(2), color: motionColor([1, 1, 1, 1]), lineCap: 'butt', lineJoin: 'round' }, path: { kind: 'path', value: { closed: false, vertices: [{ point: [4, 20], inTangent: [0, 0], outTangent: [0, -16] }, { point: [28, 20], inTangent: [0, -16], outTangent: [0, 0] }] }, keyframes: [], segments: [], expression: null } };
	const trim = { ...createMotionShapeOperator({ id: 'curve-trim', kind: 'trim-paths' }), end: motionScalar(0.5) };
	const half = await renderMotionCompositionFrame(frame([trim], [curve]), { rasterizer: raster });
	assert.ok(alpha(half, 8, 11) > 0.5); assert.equal(alpha(half, 24, 11), 0);
	const wrapped = await renderMotionCompositionFrame(frame([{ ...trim, offset: motionScalar(0.75) }], [curve]), { rasterizer: raster });
	assert.ok(alpha(wrapped, 4, 16) > 0.5); assert.ok(alpha(wrapped, 27, 16) > 0.5); assert.equal(alpha(wrapped, 16, 8), 0);
	const stroke = { ...curve, path: motionRectanglePath({ x: 2, y: 4, width: 8, height: 8 }) };
	const copies = { ...repeat, copies: motionScalar(2), transform: { ...repeat.transform, position: motionVector([16, 0]) } };
	const simultaneous = { ...trim, mode: 'simultaneous' as const };
	const after = await renderMotionCompositionFrame(frame([copies, simultaneous], [stroke]), { rasterizer: raster });
	const before = await renderMotionCompositionFrame(frame([simultaneous, copies], [stroke]), { rasterizer: raster });
	assert.equal(alpha(after, 22, 4), 0); assert.equal(alpha(before, 22, 4), 1); assert.equal(alpha(after, 6, 12), 1); assert.equal(alpha(before, 6, 12), 0);
	const subtract = { ...createMotionShapeOperator({ id: 'cut', kind: 'boolean' }), mode: 'subtract' as const };
	const repeatAfter = await renderMotionCompositionFrame(frame([subtract, copies], [rect('first'), rect('cut', 4)]), { rasterizer: raster });
	const repeatBefore = await renderMotionCompositionFrame(frame([copies, subtract], [rect('first'), rect('cut', 4)]), { rasterizer: raster });
	assert.equal(alpha(repeatAfter, 18), 1); assert.equal(alpha(repeatBefore, 18), 0);
});

test('operator expansion, invalid scale powers and working bytes refuse before target allocation', async () => {
	let allocations = 0; const compositor = { begin() { allocations++; throw new Error('Must not allocate.'); } };
	await assert.rejects(renderMotionCompositionFrame(frame([{ ...repeat, copies: motionScalar(1025) }]), { rasterizer: raster, compositor }), /copies|range|budget/u);
	await assert.rejects(renderMotionCompositionFrame(frame([{ ...repeat, copies: motionScalar(100) }, { ...repeat, id: 'again', copies: motionScalar(100) }]), { rasterizer: raster, compositor }), /shape.*budget/u);
	await assert.rejects(renderMotionCompositionFrame(frame([{ ...repeat, offset: motionScalar(0.5), transform: { ...repeat.transform, scale: motionVector([-1, 1]) } }]), { rasterizer: raster, compositor }), /scale|fraction/u);
	await assert.rejects(renderMotionCompositionFrame(frame([{ ...repeat, copies: motionScalar(2), transform: { ...repeat.transform, scale: motionVector([0, 1]) } }, createMotionShapeOperator({ id: 'trim', kind: 'trim-paths' })]), { rasterizer: raster, compositor }), /nonsingular|nonzero/u);
	await assert.rejects(renderMotionCompositionFrame(frame([repeat]), { rasterizer: raster, compositor, maximumWorkingBytes: 64 }), /budget/u);
	assert.equal(allocations, 0);
});

test('native operator paths are released after successful rendering and a failed boolean stage', async () => {
	for (const failure of [false, true]) {
		const paths = new Set<Path>();
		const track = (path: Path): Path => {
			if (paths.has(path)) return path; paths.add(path);
			const copy = path.copy.bind(path); const trim = path.makeTrimmed.bind(path);
			path.copy = () => track(copy());
			path.makeTrimmed = (...args) => { const result = trim(...args); return result ? track(result) : null; };
			return path;
		};
		const native = { ...kit,
			PathBuilder: new Proxy(kit.PathBuilder, { construct(target, args) { const builder = Reflect.construct(target, args) as PathBuilder; const detach = builder.detach.bind(builder); builder.detach = () => track(detach()); return builder; } }),
			Path: new Proxy(kit.Path, { get(target, key, receiver) { if (key !== 'MakeFromOp') return Reflect.get(target, key, receiver) as unknown; return (...args: Parameters<CanvasKit['Path']['MakeFromOp']>) => { const result = failure ? null : kit.Path.MakeFromOp(...args); return result ? track(result) : null; }; } }),
		};
		const backend = createCanvasKitMotionRasterizer(native, { assets: [], fallbackFonts: [], async loadAsset() { throw new Error('No assets.'); } });
		const request = renderMotionCompositionFrame(frame([{ ...repeat, copies: motionScalar(2), transform: { ...repeat.transform, position: motionVector([16, 0]) } }, { ...createMotionShapeOperator({ id: 'trim', kind: 'trim-paths' }), end: motionScalar(0.75) }, createMotionShapeOperator({ id: 'union', kind: 'boolean' })]), { rasterizer: backend });
		if (failure) await assert.rejects(request, /could not be combined/u); else await request;
		assert.ok(paths.size >= 10); assert.ok([...paths].every((path) => path.isDeleted()));
	}
});

test('subtractive bounds exclude disjoint operands while transparent repeater copies retain later operator geometry', async () => {
	const subtract = { ...createMotionShapeOperator({ id: 'cut', kind: 'boolean' }), mode: 'subtract' as const };
	const distant = { ...rect('distant'), path: motionRectanglePath({ x: 10000, y: 10000, width: 8, height: 8 }) };
	const original = await renderMotionCompositionFrame(frame([]), { rasterizer: raster });
	const difference = await renderMotionCompositionFrame(frame([subtract], [rect('one'), distant]), { rasterizer: raster });
	assert.deepEqual(difference.pixels, original.pixels);

	const copies = { ...repeat, copies: motionScalar(2), endOpacity: motionScalar(0), transform: { ...repeat.transform, position: motionVector([10000, 10000]) } };
	const visible = await renderMotionCompositionFrame(frame([copies]), { rasterizer: raster });
	assert.deepEqual(visible.pixels, original.pixels);
	const overlapping = { ...copies, transform: { ...copies.transform, position: motionVector([4, 0]) } };
	const cut = await renderMotionCompositionFrame(frame([overlapping, subtract]), { rasterizer: raster });
	assert.equal(alpha(cut, 2), 1); assert.equal(alpha(cut, 6), 0);
});

test('zero trim clears generated bounds and wrapped closed trim preserves a stroked join', async () => {
	const copies = { ...repeat, copies: motionScalar(2), transform: { ...repeat.transform, position: motionVector([10000, 10000]) } };
	const trim = { ...createMotionShapeOperator({ id: 'trim', kind: 'trim-paths' }), start: motionScalar(0.25), end: motionScalar(0.25) };
	const emptyFrame = frame([copies, trim]);
	const empty = await renderMotionCompositionFrame(emptyFrame, { rasterizer: raster });
	assert.ok(empty.pixels.every((value) => value === 0));
	assert.deepEqual(new Set(empty.consumedOperationIds), new Set(emptyFrame.requiredOperationIds));

	const rectangle = rect('stroke', 6);
	const path = rectangle.path;
	const stroke = { ...rectangle, fill: null, stroke: { width: motionScalar(4), color: motionColor([1, 1, 1, 1]), lineCap: 'butt' as const, lineJoin: 'miter' as const } };
	const shifted = { ...stroke, path: { ...path, value: { ...path.value, vertices: [path.value.vertices.at(-1)!, ...path.value.vertices.slice(0, -1)] } } };
	const half = { ...trim, start: motionScalar(0), end: motionScalar(0.5) };
	const wrapped = await renderMotionCompositionFrame(frame([{ ...half, offset: motionScalar(0.75) }], [stroke]), { rasterizer: raster });
	const reference = await renderMotionCompositionFrame(frame([half], [shifted]), { rasterizer: raster });
	assert.deepEqual(wrapped.pixels, reference.pixels);
});

test('open Boolean admission uses emitted native point counts', async () => {
	const shapes = Array.from({ length: 55 }, (_, index): MotionShape => {
		const x = index % 8 * 8, y = Math.floor(index / 8) * 4;
		const shape = rect(`open-${index}`);
		const vertices = ([[x, y], [x + 5, y], [x + 2, y + 4]] as const).map(point => ({ point, inTangent: [0, 0] as const, outTangent: [0, 0] as const }));
		return { ...shape, path: { ...shape.path, value: { closed: false, vertices } } };
	});
	const plain = await renderMotionCompositionFrame(frame([], shapes), { rasterizer: raster });
	const union = await renderMotionCompositionFrame(frame([createMotionShapeOperator({ id: 'union', kind: 'boolean' })], shapes), { rasterizer: raster });
	for (let index = 0; index < 55; index++) {
		const x = index % 8 * 8 + 2, y = Math.floor(index / 8) * 4 + 1;
		assert.equal(alpha(union, x, y), 1);
		assert.equal(alpha(union, x, y), alpha(plain, x, y));
	}
});

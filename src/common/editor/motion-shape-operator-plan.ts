/* SPDX-License-Identifier: AGPL-3.0-only */
import type { MotionShapeOperator } from './motion-authoring-operators.ts';
import type { MotionLayer } from './motion-composition.ts';
import type { EvaluatedMotionState } from './motion-property-evaluation.ts';
import { motionSurfaceLength } from './motion-surface.ts';
import type { MotionLocalSourceBounds } from './motion-local-raster.ts';

export type MotionEvaluatedShapeOperator = EvaluatedMotionState<MotionShapeOperator>;
export type MotionShapeMatrix = readonly [number, number, number, number, number, number];
type Bounds = readonly [number, number, number, number];
type Repeater = Extract<MotionEvaluatedShapeOperator, { kind: 'repeater' }>;
export const MOTION_SHAPE_IDENTITY: MotionShapeMatrix = [1, 0, 0, 1, 0, 0];
export function multiplyMotionShapeMatrices(l: MotionShapeMatrix, r: MotionShapeMatrix): MotionShapeMatrix {
	return [l[0] * r[0] + l[2] * r[1], l[1] * r[0] + l[3] * r[1], l[0] * r[2] + l[2] * r[3], l[1] * r[2] + l[3] * r[3], l[0] * r[4] + l[2] * r[5] + l[4], l[1] * r[4] + l[3] * r[5] + l[5]];
}
export function inverseMotionShapeMatrix(m: MotionShapeMatrix): MotionShapeMatrix {
	const [a, b, c, d, x, y] = m; const det = a * d - b * c;
	if (!Number.isFinite(det) || Math.abs(det) < 1e-12) throw new RangeError('Motion trim/boolean requires a nonsingular repeater scale.');
	const inverse: MotionShapeMatrix = [d / det, -b / det, -c / det, a / det, (c * y - d * x) / det, (b * x - a * y) / det];
	if (inverse.some((value) => !Number.isFinite(value))) throw new RangeError('Motion shape inverse exceeds its rendering range.');
	return inverse;
}
export function assertMotionRepeaterScalePowers(scale: Repeater['transform']['scale'], offset: number, copies: number): void {
	if (copies <= 0) return;
	const first = offset, last = Math.ceil(copies) - 1 + offset;
	if (scale.some(axis => !Number.isFinite(axis ** first) || !Number.isFinite(axis ** last))) throw new RangeError('Copy scale and Offset produce an undefined scale power. Use positive scales or choose an offset with finite scale powers.');
}
export function motionRepeaterMatrix(operator: Repeater, index: number): MotionShapeMatrix {
	const amount = index + operator.offset; const [ax, ay] = operator.transform.anchor;
	const angle = operator.transform.rotation * amount * Math.PI / 180; const c = Math.cos(angle); const s = Math.sin(angle);
	const sx = operator.transform.scale[0] ** amount; const sy = operator.transform.scale[1] ** amount;
	const a = c * sx; const b = s * sx; const k = -s * sy; const d = c * sy;
	const matrix: MotionShapeMatrix = [a, b, k, d, operator.transform.position[0] * amount + (1 - a) * ax - k * ay, operator.transform.position[1] * amount - b * ax + (1 - d) * ay];
	if (matrix.some((v) => !Number.isFinite(v))) throw new RangeError('Motion repeater scale has an undefined fractional or negative power; use positive scales or an integer offset.');
	return matrix;
}
export function motionRepeaterOpacity(operator: Repeater, index: number): number {
	const progress = operator.copies <= 1 ? 0 : Math.min(1, index / (operator.copies - 1));
	return (operator.startOpacity + (operator.endOpacity - operator.startOpacity) * progress) * Math.min(1, operator.copies - index);
}
export function assertMotionShapeOperator(operator: MotionEvaluatedShapeOperator): void {
	if (operator.kind === 'boolean') return;
	const scalars = operator.kind === 'trim-paths' ? [operator.start, operator.end] : [operator.startOpacity, operator.endOpacity];
	if (scalars.some((v) => !Number.isFinite(v) || v < 0 || v > 1)) throw new RangeError(`Motion ${operator.kind} fractions must be in the unit range.`);
	if (!Number.isFinite(operator.offset) || Math.abs(operator.offset) > 32768) throw new RangeError('Motion shape operator offset exceeds its rendering range.');
	if (operator.kind === 'repeater') {
		if (!Number.isFinite(operator.copies) || operator.copies < 0 || operator.copies > 1024) throw new RangeError('Motion repeater copies exceed the 0–1024 rendering range.');
		if ([...operator.transform.anchor, ...operator.transform.position, ...operator.transform.scale, operator.transform.rotation].some((v) => !Number.isFinite(v) || Math.abs(v) > 32768)) throw new RangeError('Motion repeater transform exceeds its rendering range.');
	}
}

/** Trim and booleans cannot expand the control hull; repeaters transform its conservative stroke envelope. */
export function planMotionShapeOperators(state: EvaluatedMotionState<Extract<MotionLayer, { kind: 'shapes' }>>): Readonly<{ bounds: MotionLocalSourceBounds; workingBytes: number }> {
	if (state.shapes.length > 4096 || state.shapes.reduce((sum, shape) => sum + 1 + shape.path.vertices.length * 3, 0) > 1_000_000) throw new RangeError('Motion authored shape geometry exceeds its shape/point budget.');
	let entries = state.shapes.map((shape) => {
		const points = shape.path.vertices.flatMap((v) => [[...v.point], [v.point[0] + v.inTangent[0], v.point[1] + v.inTangent[1]], [v.point[0] + v.outTangent[0], v.point[1] + v.outTangent[1]]]);
		const padding = (shape.stroke?.width ?? 0) * 2;
		if (!Number.isFinite(padding) || padding < 0 || padding > 65536) throw new RangeError('Motion shape stroke exceeds the rendering range.');
		const emittedPoints = 1 + (shape.path.vertices.length - (shape.path.closed ? 0 : 1)) * 3;
		return { bounds: [Math.min(...points.map((p) => p[0]!)) - padding, Math.min(...points.map((p) => p[1]!)) - padding, Math.max(...points.map((p) => p[0]!)) + padding, Math.max(...points.map((p) => p[1]!)) + padding] as Bounds,
			points: emittedPoints, padding, matrix: MOTION_SHAPE_IDENTITY, opacity: 1 };
	});
	let peak = entries.reduce((sum, e) => sum + e.points, 0); let booleanScratch = 0; let hasBoolean = false;
	for (const operator of state.operators ?? []) {
		if (!operator.enabled) continue; assertMotionShapeOperator(operator);
		if (operator.kind === 'repeater') {
			const copies = Math.ceil(operator.copies);
			if (entries.length * copies > 4096) throw new RangeError('Motion generated shape count exceeds its 4096-shape budget.');
			entries = Array.from({ length: copies }, (_, index) => {
				const m = motionRepeaterMatrix(operator, index), opacity = motionRepeaterOpacity(operator, index);
				const stretch = Math.hypot(m[0], m[1], m[2], m[3]);
				return entries.map(entry => ({ ...entry, opacity: entry.opacity * opacity, padding: entry.padding * stretch,
					bounds: transformed(entry.bounds, m), matrix: multiplyMotionShapeMatrices(m, entry.matrix) }));
			}).flat();
		} else if (operator.kind === 'boolean' && entries.length > 1) {
			inverseMotionShapeMatrix(entries[0]!.matrix);
			if (!hasBoolean && entries.reduce((sum, e) => sum + e.points, 0) > 512) throw new RangeError('Motion boolean input exceeds its 512-point intersection budget; simplify the shapes.');
			const first = entries[0]!, padding = first.padding;
			const hulls = entries.map(entry => entry.bounds);
			const box = operator.mode === 'subtract' ? first.bounds : operator.mode === 'intersect' ? intersection(hulls) : union(hulls);
			entries = box[0] > box[2] || box[1] > box[3] ? [] : [{ ...first,
				bounds: [box[0] - padding, box[1] - padding, box[2] + padding, box[3] + padding], points: 32768 }];
			booleanScratch = 512 * 512 * 64; hasBoolean = true;
		} else if (operator.kind === 'trim-paths') {
			const extent = Math.abs(operator.end - operator.start);
			if (extent === 0) entries = [];
			else {
				for (const entry of entries) inverseMotionShapeMatrix(entry.matrix);
				if (extent !== 1) entries = entries.map(entry => ({ ...entry, points: entry.points * 2 + 6 }));
			}
		}
		const points = entries.reduce((sum, e) => sum + e.points, 0); peak = Math.max(peak, points);
		if (points > 1_000_000) throw new RangeError('Motion generated shape geometry exceeds its point budget.');
	}
	entries = entries.filter(entry => entry.opacity !== 0);
	if (!entries.length) return { bounds: { width: 1, height: 1, origin: [0, 0], empty: true }, workingBytes: peak * 256 + booleanScratch };
	const [left, top, right, bottom] = union(entries.map((e) => e.bounds)); const x = Math.floor(left); const y = Math.floor(top);
	const width = Math.max(1, Math.ceil(right) - x); const height = Math.max(1, Math.ceil(bottom) - y); motionSurfaceLength(width, height);
	const opacityLayer = state.operators?.some((operator) => operator.enabled && operator.kind === 'repeater') ? width * height * 16 : 0;
	return { bounds: { width, height, origin: [x, y], empty: false }, workingBytes: peak * 256 + booleanScratch + opacityLayer };
}
function union(entries: readonly Bounds[]): Bounds { return [Math.min(...entries.map((b) => b[0])), Math.min(...entries.map((b) => b[1])), Math.max(...entries.map((b) => b[2])), Math.max(...entries.map((b) => b[3]))]; }
function intersection(entries: readonly Bounds[]): Bounds {
	return [Math.max(...entries.map(b => b[0])), Math.max(...entries.map(b => b[1])), Math.min(...entries.map(b => b[2])), Math.min(...entries.map(b => b[3]))];
}
function transformed([left, top, right, bottom]: Bounds, [a, b, c, d, x, y]: MotionShapeMatrix): Bounds {
	const x1 = a * left + c * top + x, y1 = b * left + d * top + y;
	const x2 = a * left + c * bottom + x, y2 = b * left + d * bottom + y;
	const x3 = a * right + c * top + x, y3 = b * right + d * top + y;
	const x4 = a * right + c * bottom + x, y4 = b * right + d * bottom + y;
	return [Math.min(x1, x2, x3, x4), Math.min(y1, y2, y3, y4), Math.max(x1, x2, x3, x4), Math.max(y1, y2, y3, y4)];
}

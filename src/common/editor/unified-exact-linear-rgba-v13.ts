/* SPDX-License-Identifier: AGPL-3.0-only */

/** Linear Rec.709/D65 premultiplied working buffers for exact V13 picture composition. */

import type { VideoColorOutputSpaceV1 } from './video-color-management-v27.ts';
import { createManagedSdrLinearByteEncoderV1 } from './video-color-byte-encoding.ts';
import { compositeLinearPremultipliedRgbaSpanV1, type LinearRgbaBlendModeV1 } from './imaging/linear-rgba-composite-v1.ts';
import {
	videoPreviewRenderGeometry,
	type VideoPreviewRenderGeometry,
} from './video-preview-render-description.ts';
import type { UnifiedExactLinearSourceFrame } from './unified-exact-linear-source-frame.ts';
import type { UnifiedExactRenderRgbaFrameV13 } from './unified-exact-render-finishing-consumers-v13.ts';
import { compositeNormalLinearPixels, encodeNormalLinearPixelsOverBackground } from './unified-exact-linear-normal-composition.ts';
import { encodeLinearOutputPixels } from './unified-exact-linear-output-pixels.ts';

export interface UnifiedExactLinearPremultipliedFrameV13 {
	readonly width: number;
	readonly height: number;
	readonly pixels: Float64Array<ArrayBuffer>;
}

export type UnifiedExactLinearBlendModeV13 = LinearRgbaBlendModeV1;

export interface UnifiedExactLinearCompositionEntryV13 {
	readonly frame: UnifiedExactLinearPremultipliedFrameV13;
	readonly blendMode: UnifiedExactLinearBlendModeV13;
}

export function createUnifiedExactLinearPremultipliedFrameV13(
	widthValue: number,
	heightValue: number,
	background: readonly [number, number, number, number] = [0, 0, 0, 0],
): UnifiedExactLinearPremultipliedFrameV13 {
	const width = dimension(widthValue, 'linear frame width');
	const height = dimension(heightValue, 'linear frame height');
	const rgba = tuple(background, 'linear frame background');
	const pixels = new Float64Array(width * height * 4);
	const [red, green, blue, alpha] = rgba;
	if (alpha !== 0) {
		const premultipliedRed = red * alpha;
		const premultipliedGreen = green * alpha;
		const premultipliedBlue = blue * alpha;
		for (let offset = 0; offset < pixels.length; offset += 4) {
			pixels[offset] = premultipliedRed;
			pixels[offset + 1] = premultipliedGreen;
			pixels[offset + 2] = premultipliedBlue;
			pixels[offset + 3] = alpha;
		}
	}
	return Object.freeze({ width, height, pixels });
}

/** Place one straight-alpha linear source with deterministic affine bilinear sampling. */
export function placeUnifiedExactLinearRgbaFrameV13(request: Readonly<{
	readonly frame: UnifiedExactRenderRgbaFrameV13 | UnifiedExactLinearSourceFrame;
	readonly displayWidth: number;
	readonly displayHeight: number;
	readonly outputWidth: number;
	readonly outputHeight: number;
	readonly renderDescription: unknown;
	readonly intervalProgress?: number;
	readonly opacity?: number;
	readonly mask?: Uint8Array<ArrayBuffer>;
}>): UnifiedExactLinearPremultipliedFrameV13 {
	const source = rgbaFrame(request?.frame, 'linear placed source');
	const displayWidth = dimension(request?.displayWidth, 'linear source display width');
	const displayHeight = dimension(request?.displayHeight, 'linear source display height');
	const outputWidth = dimension(request?.outputWidth, 'linear output width');
	const outputHeight = dimension(request?.outputHeight, 'linear output height');
	const geometry = videoPreviewRenderGeometry(request?.renderDescription, {
		canvasWidth: outputWidth, canvasHeight: outputHeight,
		intervalProgress: unit(request?.intervalProgress ?? 0, 'linear interval progress'),
		sourceDisplayWidth: displayWidth, sourceDisplayHeight: displayHeight,
	});
	const opacity = geometry.opacity * unit(request?.opacity ?? 1, 'linear presentation opacity');
	const mask = request?.mask;
	if (mask !== undefined && (!(mask instanceof Uint8Array)
		|| mask.byteLength !== outputWidth * outputHeight)) {
		throw new RangeError('A linear placement mask must match the output geometry.');
	}
	const output = createUnifiedExactLinearPremultipliedFrameV13(outputWidth, outputHeight);
	place(source, output, geometry, displayWidth, displayHeight, opacity, mask);
	return output;
}

/** Add premultiplied transition entries; their canonical weights are already in alpha. */
export function addUnifiedExactLinearDissolveV13(
	targetValue: UnifiedExactLinearPremultipliedFrameV13,
	sourceValue: UnifiedExactLinearPremultipliedFrameV13,
): void {
	const target = premultipliedFrame(targetValue, 'linear dissolve target');
	const source = premultipliedFrame(sourceValue, 'linear dissolve source');
	assertSameGeometry(target, source, 'linear dissolve');
	for (let offset = 0; offset < target.pixels.length; offset += 4) {
		for (let channel = 0; channel < 4; channel += 1) {
			target.pixels[offset + channel] = clamp(
				target.pixels[offset + channel]! + source.pixels[offset + channel]!,
			);
		}
	}
}

/** Accumulate canonical transition weights only within one shared blend authority. */
export function addUnifiedExactLinearDissolveEntryV13(
	entries: UnifiedExactLinearCompositionEntryV13[],
	frame: UnifiedExactLinearPremultipliedFrameV13,
	blendMode: UnifiedExactLinearBlendModeV13,
): void {
	const current = entries.find((entry) => entry.blendMode === blendMode);
	if (current) addUnifiedExactLinearDissolveV13(current.frame, frame);
	else entries.push(Object.freeze({ frame, blendMode }));
}

/** Retain an independently composited source in its authored sequence order. */
export function addUnifiedExactLinearCompositionEntryV13(
	entries: UnifiedExactLinearCompositionEntryV13[],
	frame: UnifiedExactLinearPremultipliedFrameV13,
	blendMode: UnifiedExactLinearBlendModeV13,
): void {
	entries.push(Object.freeze({ frame, blendMode }));
}

/** Flatten one track for an authored adjustment-layer operation. */
export function flattenUnifiedExactLinearCompositionV13(
	width: number,
	height: number,
	entries: readonly UnifiedExactLinearCompositionEntryV13[],
): UnifiedExactLinearPremultipliedFrameV13 {
	const output = createUnifiedExactLinearPremultipliedFrameV13(width, height);
	for (const { frame, blendMode } of entries) {
		compositeUnifiedExactLinearFrameV13(output, frame, blendMode);
	}
	return output;
}

/** Blend a complete premultiplied layer into its backdrop in the linear working space. */
export function compositeUnifiedExactLinearFrameV13(
	targetValue: UnifiedExactLinearPremultipliedFrameV13,
	sourceValue: UnifiedExactLinearPremultipliedFrameV13,
	blendMode: UnifiedExactLinearBlendModeV13,
): void {
	const target = premultipliedFrame(targetValue, 'linear composite target');
	const source = premultipliedFrame(sourceValue, 'linear composite source');
	assertSameGeometry(target, source, 'linear composite');
	if (blendMode === 'normal' && hasOrdinaryFrameFields(target) && hasOrdinaryFrameFields(source)) {
		compositeNormalLinearPixels(target.pixels, source.pixels);
		return;
	}
	if (hasOrdinaryFrameFields(target) && hasOrdinaryFrameFields(source)) {
		compositeLinearPremultipliedRgbaSpanV1(target.pixels, source.pixels, blendMode);
		return;
	}
	for (let offset = 0; offset < target.pixels.length; offset += 4) {
		const targetAlpha = clamp(target.pixels[offset + 3]!);
		const sourceAlpha = clamp(source.pixels[offset + 3]!);
		const outputAlpha = sourceAlpha + targetAlpha * (1 - sourceAlpha);
		for (let channel = 0; channel < 3; channel += 1) {
			const backdrop = targetAlpha > 1e-12 ? target.pixels[offset + channel]! / targetAlpha : 0;
			const foreground = sourceAlpha > 1e-12 ? source.pixels[offset + channel]! / sourceAlpha : 0;
			const blended = blend(backdrop, foreground, blendMode);
			target.pixels[offset + channel] = clamp(
				(1 - sourceAlpha) * target.pixels[offset + channel]!
				+ sourceAlpha * ((1 - targetAlpha) * foreground + targetAlpha * blended),
			);
		}
		target.pixels[offset + 3] = outputAlpha;
	}
}

/** An adjustment replaces a weighted part of its target; it is not another picture layer. */
export function applyUnifiedExactLinearAdjustmentV13(
	targetValue: UnifiedExactLinearPremultipliedFrameV13,
	adjustedValue: UnifiedExactLinearPremultipliedFrameV13,
	blendMode: UnifiedExactLinearBlendModeV13,
	opacityValue: number,
	mask?: Uint8Array<ArrayBuffer>,
): void {
	const target = premultipliedFrame(targetValue, 'linear adjustment target');
	const adjusted = premultipliedFrame(adjustedValue, 'linear adjustment result');
	assertSameGeometry(target, adjusted, 'linear adjustment');
	const opacity = unit(opacityValue, 'linear adjustment opacity');
	if (mask !== undefined && (!(mask instanceof Uint8Array) || mask.length !== target.width * target.height)) {
		throw new RangeError('A linear adjustment mask must match the target geometry.');
	}
	for (let offset = 0; offset < target.pixels.length; offset += 4) {
		const weight = opacity * (mask === undefined ? 1 : mask[offset / 4]! / 255);
		const beforeAlpha = clamp(target.pixels[offset + 3]!);
		const afterAlpha = clamp(adjusted.pixels[offset + 3]!);
		for (let channel = 0; channel < 3; channel++) {
			const before = beforeAlpha > 1e-12 ? target.pixels[offset + channel]! / beforeAlpha : 0;
			const after = afterAlpha > 1e-12 ? adjusted.pixels[offset + channel]! / afterAlpha : 0;
			// The adjusted and original pixels describe the same coverage. Blend only their colour.
			const colour = blend(before, after, blendMode);
			target.pixels[offset + channel] = clamp(target.pixels[offset + channel]! * (1 - weight)
				+ colour * afterAlpha * weight);
		}
		target.pixels[offset + 3] = beforeAlpha * (1 - weight) + afterAlpha * weight;
	}
}

/** Return straight linear eight-bit pixels for another exact finishing stage. */
export function straightUnifiedExactLinearFrameV13(
	value: UnifiedExactLinearPremultipliedFrameV13,
): UnifiedExactRenderRgbaFrameV13 {
	const frame = premultipliedFrame(value, 'linear straight frame');
	const pixels = new Uint8Array(frame.pixels.length);
	for (let offset = 0; offset < pixels.length; offset += 4) {
		const alpha = clamp(frame.pixels[offset + 3]!);
		for (let channel = 0; channel < 3; channel += 1) {
			pixels[offset + channel] = Math.round(clamp(
				alpha > 1e-12 ? frame.pixels[offset + channel]! / alpha : 0,
			) * 255);
		}
		pixels[offset + 3] = Math.round(alpha * 255);
	}
	return Object.freeze({ width: frame.width, height: frame.height, pixels });
}

/** Unassociate without reducing working precision for a later managed grade. */
export function straightUnifiedExactLinearSourceFrameV13(value: UnifiedExactLinearPremultipliedFrameV13): UnifiedExactLinearSourceFrame {
	const frame = premultipliedFrame(value, 'linear straight frame');
	const pixels = new Float32Array(frame.pixels.length);
	for (let offset = 0; offset < pixels.length; offset += 4) {
		const alpha = clamp(frame.pixels[offset + 3]!);
		for (let channel = 0; channel < 3; channel++) pixels[offset + channel] = clamp(
			alpha > 1e-12 ? frame.pixels[offset + channel]! / alpha : 0);
		pixels[offset + 3] = alpha;
	}
	return Object.freeze({ width: frame.width, height: frame.height, pixels });
}

/** Unassociate and encode each final working pixel exactly once. */
export function encodeUnifiedExactLinearFrameV13(
	value: UnifiedExactLinearPremultipliedFrameV13,
	outputSpace: VideoColorOutputSpaceV1,
	target?: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
	const frame = premultipliedFrame(value, 'linear encoded frame');
	const pixels = target ?? new Uint8Array(frame.pixels.length);
	if (!(pixels instanceof Uint8Array) || pixels.byteLength !== frame.pixels.length) {
		throw new RangeError('A linear encoded target must match its frame geometry.');
	}
	const encode = createManagedSdrLinearByteEncoderV1(outputSpace);
	if (hasOrdinaryFrameFields(frame) && !Object.hasOwn(pixels, 'length')) {
		encodeLinearOutputPixels(pixels, frame.pixels, encode);
		return pixels;
	}
	for (let offset = 0; offset < pixels.length; offset += 4) {
		const alpha = clamp(frame.pixels[offset + 3]!);
		for (let channel = 0; channel < 3; channel += 1) {
			pixels[offset + channel] = encode(alpha > 1e-12 ? frame.pixels[offset + channel]! / alpha : 0);
		}
		pixels[offset + 3] = Math.round(alpha * 255);
	}
	return pixels;
}

/** Encode an ordered composition directly when one normal layer covers a constant backdrop. */
export function encodeUnifiedExactLinearCompositionV13(
	width: number,
	height: number,
	background: readonly [number, number, number, number],
	entries: readonly UnifiedExactLinearCompositionEntryV13[],
	outputSpace: VideoColorOutputSpaceV1,
	target: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
	const entry = entries.length === 1 ? entries[0] : undefined;
	if (entry?.blendMode === 'normal' && ArrayBuffer.isView(target)
		&& Object.getPrototypeOf(target) === Uint8Array.prototype
		&& hasOrdinaryFrameFields(entry.frame) && entry.frame.pixels.buffer !== target.buffer) {
		const frameWidth = dimension(width, 'linear frame width');
		const frameHeight = dimension(height, 'linear frame height');
		const backdrop = tuple(background, 'linear frame background');
		const source = premultipliedFrame(entry.frame, 'linear composite source');
		assertSameGeometry({ width: frameWidth, height: frameHeight }, source, 'linear composite');
		if (target.byteLength !== source.pixels.length) {
			throw new RangeError('A linear encoded target must match its frame geometry.');
		}
		encodeNormalLinearPixelsOverBackground(target, source.pixels, backdrop, createManagedSdrLinearByteEncoderV1(outputSpace));
		return target;
	}
	const output = createUnifiedExactLinearPremultipliedFrameV13(width, height, background);
	for (const { frame, blendMode } of entries) compositeUnifiedExactLinearFrameV13(output, frame, blendMode);
	return encodeUnifiedExactLinearFrameV13(output, outputSpace, target);
}

function place(
	source: UnifiedExactRenderRgbaFrameV13 | UnifiedExactLinearSourceFrame,
	target: UnifiedExactLinearPremultipliedFrameV13,
	geometry: VideoPreviewRenderGeometry,
	displayWidth: number,
	displayHeight: number,
	opacity: number,
	mask?: Uint8Array,
): void {
	const [a, b, c, d, e, f] = geometry.sourceDisplayToCanvas;
	const determinant = a * d - b * c;
	if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-15) {
		throw new RangeError('The linear placement transform is singular.');
	}
	if (b === 0 && c === 0 && hasOrdinaryFrameFields(source)) {
		placeAxisAligned(source, target, geometry, displayWidth, displayHeight, opacity, determinant, mask);
		return;
	}
	const crop = geometry.sourcePixels;
	const scale = source.pixels instanceof Uint8Array ? 255 : 1;
	for (let y = 0; y < target.height; y += 1) for (let x = 0; x < target.width; x += 1) {
		const dx = x + 0.5 - e;
		const dy = y + 0.5 - f;
		const sourceX = (d * dx - c * dy) / determinant;
		const sourceY = (-b * dx + a * dy) / determinant;
		if (sourceX < crop.x || sourceY < crop.y
			|| sourceX >= crop.x + crop.width || sourceY >= crop.y + crop.height) continue;
		// Share clamped bilinear addresses across the alpha-weighted channels
		// without allocating a frozen RGBA tuple for each output pixel.
		const sx = Math.max(0, Math.min(source.width - 1, sourceX * source.width / displayWidth - 0.5));
		const sy = Math.max(0, Math.min(source.height - 1, sourceY * source.height / displayHeight - 0.5));
		const x0 = Math.floor(sx);
		const y0 = Math.floor(sy);
		const x1 = Math.min(source.width - 1, x0 + 1);
		const y1 = Math.min(source.height - 1, y0 + 1);
		const mixX = sx - x0;
		const mixY = sy - y0;
		const topLeft = (y0 * source.width + x0) * 4;
		const topRight = (y0 * source.width + x1) * 4;
		const bottomLeft = (y1 * source.width + x0) * 4;
		const bottomRight = (y1 * source.width + x1) * 4;
		const pixel = y * target.width + x;
		const presentationOpacity = opacity * (mask === undefined ? 1 : mask[pixel]! / 255);
		const alpha = sampleChannel(source.pixels, topLeft, topRight, bottomLeft, bottomRight, mixX, mixY, 3, scale)
			/ scale * presentationOpacity;
		const offset = pixel * 4;
		for (let channel = 0; channel < 3; channel += 1) {
			target.pixels[offset + channel] = sampleChannel(
				source.pixels, topLeft, topRight, bottomLeft, bottomRight, mixX, mixY, channel, scale, true,
			) / scale * presentationOpacity;
		}
		target.pixels[offset + 3] = alpha;
	}
}

function hasOrdinaryFrameFields(
	source: UnifiedExactRenderRgbaFrameV13 | UnifiedExactLinearSourceFrame | UnifiedExactLinearPremultipliedFrameV13,
): boolean {
	return ['width', 'height', 'pixels'].every((key) => {
		const descriptor = Object.getOwnPropertyDescriptor(source, key);
		return descriptor !== undefined && 'value' in descriptor;
	}) && ArrayBuffer.isView(source.pixels) && (Object.getPrototypeOf(source.pixels) === Uint8Array.prototype
		|| Object.getPrototypeOf(source.pixels) === Float32Array.prototype
		|| Object.getPrototypeOf(source.pixels) === Float64Array.prototype);
}

/** Axis-aligned placement shares interpolation addresses across each row and column. */
function placeAxisAligned(
	source: UnifiedExactRenderRgbaFrameV13 | UnifiedExactLinearSourceFrame,
	target: UnifiedExactLinearPremultipliedFrameV13,
	geometry: VideoPreviewRenderGeometry,
	displayWidth: number,
	displayHeight: number,
	opacity: number,
	determinant: number,
	mask?: Uint8Array,
): void {
	const [a, b, c, d, e, f] = geometry.sourceDisplayToCanvas;
	const crop = geometry.sourcePixels;
	const pixels = source.pixels;
	const scale = pixels instanceof Uint8Array ? 255 : 1;
	// At most three doubles per output column, released after this placement.
	const columns = new Float64Array(target.width * 3);
	for (let x = 0; x < target.width; x += 1) {
		const sourceX = (d * (x + 0.5 - e) - c * (0.5 - f)) / determinant;
		const column = x * 3;
		columns[column] = -1;
		if (sourceX < crop.x || sourceX >= crop.x + crop.width) continue;
		const sx = Math.max(0, Math.min(source.width - 1, sourceX * source.width / displayWidth - 0.5));
		const x0 = Math.floor(sx);
		columns[column] = x0 * 4;
		columns[column + 1] = Math.min(source.width - 1, x0 + 1) * 4;
		columns[column + 2] = sx - x0;
	}
	for (let y = 0; y < target.height; y += 1) {
		const sourceY = (-b * (0.5 - e) + a * (y + 0.5 - f)) / determinant;
		if (sourceY < crop.y || sourceY >= crop.y + crop.height) continue;
		const sy = Math.max(0, Math.min(source.height - 1, sourceY * source.height / displayHeight - 0.5));
		const y0 = Math.floor(sy);
		const top = y0 * source.width * 4;
		const bottom = Math.min(source.height - 1, y0 + 1) * source.width * 4;
		const mixY = sy - y0;
		for (let x = 0; x < target.width; x += 1) {
			const column = x * 3;
			const left = columns[column]!;
			if (left < 0) continue;
			const right = columns[column + 1]!;
			const mixX = columns[column + 2]!;
			const pixel = y * target.width + x;
			const presentationOpacity = opacity * (mask === undefined ? 1 : mask[pixel]! / 255);
			const topLeft = top + left, topRight = top + right;
			const bottomLeft = bottom + left, bottomRight = bottom + right;
			const alphaTopLeft = pixels[topLeft + 3]!, alphaTopRight = pixels[topRight + 3]!;
			const alphaBottomLeft = pixels[bottomLeft + 3]!, alphaBottomRight = pixels[bottomRight + 3]!;
			const offset = pixel * 4;
			if (alphaTopLeft === scale && alphaTopRight === scale && alphaBottomLeft === scale && alphaBottomRight === scale) {
				for (let channel = 0; channel < 3; channel += 1) {
					target.pixels[offset + channel] = bilinearChannel(
						pixels[topLeft + channel]!, pixels[topRight + channel]!,
						pixels[bottomLeft + channel]!, pixels[bottomRight + channel]!, mixX, mixY,
					) / scale * presentationOpacity;
				}
				target.pixels[offset + 3] = presentationOpacity;
				continue;
			}
			const alpha = bilinearChannel(alphaTopLeft, alphaTopRight, alphaBottomLeft, alphaBottomRight, mixX, mixY)
				/ scale * presentationOpacity;
			const weightTopLeft = alphaTopLeft / scale, weightTopRight = alphaTopRight / scale;
			const weightBottomLeft = alphaBottomLeft / scale, weightBottomRight = alphaBottomRight / scale;
			for (let channel = 0; channel < 3; channel += 1) {
				target.pixels[offset + channel] = bilinearChannel(
					pixels[topLeft + channel]! * weightTopLeft, pixels[topRight + channel]! * weightTopRight,
					pixels[bottomLeft + channel]! * weightBottomLeft, pixels[bottomRight + channel]! * weightBottomRight,
					mixX, mixY,
				) / scale * presentationOpacity;
			}
			target.pixels[offset + 3] = alpha;
		}
	}
}

function sampleChannel(
	pixels: Uint8Array | Float32Array,
	topLeft: number,
	topRight: number,
	bottomLeft: number,
	bottomRight: number,
	mixX: number,
	mixY: number,
	channel: number,
	scale: number,
	premultiply = false,
): number {
	let a = pixels[topLeft + channel]!, b = pixels[topRight + channel]!;
	let c = pixels[bottomLeft + channel]!, d = pixels[bottomRight + channel]!;
	if (premultiply) {
		a *= pixels[topLeft + 3]! / scale; b *= pixels[topRight + 3]! / scale;
		c *= pixels[bottomLeft + 3]! / scale; d *= pixels[bottomRight + 3]! / scale;
	}
	return bilinearChannel(a, b, c, d, mixX, mixY);
}

function bilinearChannel(a: number, b: number, c: number, d: number, mixX: number, mixY: number): number {
	const top = a + (b - a) * mixX;
	const bottom = c + (d - c) * mixX;
	return top + (bottom - top) * mixY;
}


function blend(backdrop: number, source: number, mode: UnifiedExactLinearBlendModeV13): number {
	if (mode === 'add') return Math.min(1, backdrop + source);
	if (mode === 'multiply') return backdrop * source;
	if (mode === 'screen') return backdrop + source - backdrop * source;
	if (mode === 'overlay') return backdrop <= 0.5 ? 2 * backdrop * source
		: 1 - 2 * (1 - backdrop) * (1 - source);
	if (mode === 'darken') return Math.min(backdrop, source);
	if (mode === 'lighten') return Math.max(backdrop, source);
	if (mode === 'difference') return Math.abs(backdrop - source);
	if (mode === 'exclusion') return backdrop + source - 2 * backdrop * source;
	return source;
}

function rgbaFrame(value: unknown, name: string): UnifiedExactRenderRgbaFrameV13 | UnifiedExactLinearSourceFrame {
	if (!value || typeof value !== 'object') throw new TypeError(`${name} must be an RGBA frame.`);
	const frame = value as Partial<UnifiedExactRenderRgbaFrameV13 | UnifiedExactLinearSourceFrame>;
	const width = dimension(frame.width, `${name} width`);
	const height = dimension(frame.height, `${name} height`);
	const pixels = frame.pixels;
	if (!(pixels instanceof Uint8Array || pixels instanceof Float32Array) || pixels.length !== width * height * 4) {
		throw new RangeError(`${name} has invalid RGBA geometry.`);
	}
	if (pixels instanceof Float32Array) {
		for (let index = 0; index < pixels.length; index += 1) {
			const channel = pixels[index]!;
			if (!(channel >= 0 && channel <= 1)) throw new RangeError(`${name} must be between zero and one.`);
		}
	}
	return frame as UnifiedExactRenderRgbaFrameV13 | UnifiedExactLinearSourceFrame;
}

function premultipliedFrame(
	value: unknown,
	name: string,
): UnifiedExactLinearPremultipliedFrameV13 {
	if (!value || typeof value !== 'object') throw new TypeError(`${name} must be a working frame.`);
	const frame = value as Partial<UnifiedExactLinearPremultipliedFrameV13>;
	const width = dimension(frame.width, `${name} width`);
	const height = dimension(frame.height, `${name} height`);
	if (!(frame.pixels instanceof Float64Array) || frame.pixels.byteLength !== width * height * 32) {
		throw new RangeError(`${name} has invalid premultiplied geometry.`);
	}
	return frame as UnifiedExactLinearPremultipliedFrameV13;
}

function assertSameGeometry(
	left: Pick<UnifiedExactLinearPremultipliedFrameV13, 'width' | 'height'>,
	right: UnifiedExactLinearPremultipliedFrameV13,
	name: string,
): void {
	if (left.width !== right.width || left.height !== right.height) {
		throw new RangeError(`${name} frame geometry changed.`);
	}
}

function tuple(value: readonly number[], name: string): readonly [number, number, number, number] {
	if (!Array.isArray(value) || value.length !== 4) throw new TypeError(`${name} must have four channels.`);
	return value.map((channel, index) => unit(
		channel, `${name}[${String(index)}]`,
	)) as [number, number, number, number];
}

function dimension(value: unknown, name: string): number {
	if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > 65_536) {
		throw new RangeError(`${name} must be a positive bounded integer.`);
	}
	return Number(value);
}

function unit(value: unknown, name: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
		throw new RangeError(`${name} must be between zero and one.`);
	}
	return Object.is(value, -0) ? 0 : value;
}

function clamp(value: number): number { return Math.max(0, Math.min(1, value)); }

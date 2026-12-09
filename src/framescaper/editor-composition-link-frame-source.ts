/* SPDX-License-Identifier: AGPL-3.0-only */
import { compileMotionCompositionLink, type MotionCompositionLinkRasterLease, type MotionCompositionLinkRenderPlan } from '../common/editor/motion-link-rendering.ts';
import { renderMotionCompositionLinkPicture } from '../common/editor/motion-link-picture-source.ts';
import type { MotionCompositionOffer } from '../common/editor/motion-link-protocol.ts';
import type { MotionPreviewQuality } from '../common/editor/motion-temporal-sampling.ts';
import { motionInteger, motionId } from '../common/editor/motion-values.ts';
import { motionSurfaceLength } from '../common/editor/motion-surface.ts';
import { divideRationals } from '../common/editor/timeline-time.ts';
import type { UnifiedExactRenderRgbaFrameV13 } from '../common/editor/unified-exact-render-finishing-consumers-v13.ts';
import { createFramescaperCompositionSourceResolver } from './editor-composition-link-source.ts';
import { createFramescaperCompositionResources, type FramescaperCompositionAssetReader } from './editor-composition-link-resources.ts';
import type { FramescaperVideoFrameAddressFinishing } from './video-frame-address-finishing.ts';

export interface FramescaperCompositionFrameSource extends FramescaperVideoFrameAddressFinishing {
	ownsSource(sourceId: string): boolean;
	capture(entry: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<UnifiedExactRenderRgbaFrameV13 | null>;
	snapshot(): Readonly<{ cacheBytes: number; cacheFrames: number; disposed: boolean }>;
}
type Purpose = Readonly<{ purpose: 'final'; quality?: never }> | Readonly<{ purpose: 'preview'; quality?: MotionPreviewQuality }>;
type Options = Purpose & Readonly<{
	project: unknown; readAsset?: FramescaperCompositionAssetReader;
	acquire?: (offer: MotionCompositionOffer, signal?: AbortSignal) => Promise<MotionCompositionLinkRasterLease>;
	maximumCacheBytes?: number; maximumWorkingBytes?: number;
}>;
/** Frame's exact drawable ordinal selects the composition frame on its own rational frame grid. */
export function createFramescaperCompositionFrameSource(options: Options): FramescaperCompositionFrameSource {
	const resolver = createFramescaperCompositionSourceResolver(options.project);
	const offers = new Map(resolver.project.sources.flatMap(source => {
		const linked = resolver.picture(source);
		return linked ? [[source.id, linked.offer] as const] : [];
	}));
	const plans = new Map<string, MotionCompositionLinkRenderPlan>();
	const acquire = options.acquire ?? createFramescaperCompositionResources(options.readAsset!).acquireRaster;
	const maximumCacheBytes = motionInteger(options.maximumCacheBytes ?? 16 * 1024 * 1024, 'composition frame cache', 1, 256 * 1024 * 1024);
	const cache = new Map<string, UnifiedExactRenderRgbaFrameV13>(); const lifetime = new AbortController();
	let cacheBytes = 0, disposed = false, pending = 0; let tail: Promise<unknown> = Promise.resolve(); let closing: Promise<void> | null = null;
	const ownsSource = (sourceId: string) => offers.has(sourceId);
	function resolve(request: Parameters<FramescaperVideoFrameAddressFinishing['resolve']>[0]): Promise<UnifiedExactRenderRgbaFrameV13> {
		if (disposed) return Promise.reject(new Error('Composition frame source is disposed.'));
		if (pending >= 8) return Promise.reject(new Error('Composition frame source queue is full.'));
		const sourceId = motionId(request.sourceId), ordinal = motionInteger(request.sourceFrame, 'composition source frame');
		const width = motionInteger(request.width, 'composition frame width', 1, 65536), height = motionInteger(request.height, 'composition frame height', 1, 65536);
		motionSurfaceLength(width, height); const signal = AbortSignal.any([request.signal, lifetime.signal]);
		const offer = offers.get(sourceId); if (!offer) return Promise.reject(new ReferenceError(`Composition source ${sourceId} is unavailable.`));
		if (ordinal >= offer.output.durationFrames) return Promise.reject(new RangeError('Composition source frame exceeds its retained duration.'));
		pending++;
		const operation = tail.then(async () => {
			signal.throwIfAborted(); const key = `${sourceId}:${ordinal}`; let frame = cache.get(key);
			if (!frame) {
				let plan = plans.get(sourceId);
				if (!plan) {
					plan = compileMotionCompositionLink(offer);
					plans.set(sourceId, plan);
				}
				const purpose = options.purpose === 'final' ? { purpose: 'final' as const } : { purpose: 'preview' as const, quality: options.quality };
				const picture = await renderMotionCompositionLinkPicture(plan, divideRationals(ordinal, offer.output.frameRate), { ...purpose, acquire, signal, maximumWorkingBytes: options.maximumWorkingBytes });
				// The converted picture owns its RGBA buffer. Only the copy returned below can leave the cache.
				const pixels = new Uint8Array(picture.pixels.buffer, picture.pixels.byteOffset, picture.pixels.byteLength);
				frame = Object.freeze({ width: picture.width, height: picture.height, pixels });
				if (frame.pixels.byteLength <= maximumCacheBytes) {
					while (cache.size && cacheBytes + frame.pixels.byteLength > maximumCacheBytes) {
						const oldest = cache.keys().next().value!; cacheBytes -= cache.get(oldest)!.pixels.byteLength; cache.delete(oldest);
					}
					cache.set(key, frame); cacheBytes += frame.pixels.byteLength;
				}
			} else { cache.delete(key); cache.set(key, frame); }
			signal.throwIfAborted(); return resizedCopy(frame, width, height);
		}).finally(() => { pending--; });
		tail = operation.catch(() => undefined);
		return operation;
	}
	return Object.freeze({ ownsSource, resolve,
		async capture(entry: Readonly<Record<string, unknown>>, signal: AbortSignal) {
			if (disposed) throw new Error('Composition frame source is disposed.');
			const id = motionId(entry.sourceId); const offer = offers.get(id); if (!offer) return null;
			const descriptor = entry.presentationDescriptor;
			if (!descriptor || typeof descriptor !== 'object' || !Object.hasOwn(descriptor, 'drawableSourceFrame')) throw new TypeError('Composition capture requires Frame exact source addressing.');
			return resolve({ sourceId: id, sourceFrame: motionInteger(Reflect.get(descriptor, 'drawableSourceFrame'), 'composition source frame'), width: offer.output.width, height: offer.output.height, signal });
		},
		snapshot: () => Object.freeze({ cacheBytes, cacheFrames: cache.size, disposed }),
		dispose() {
			if (closing) return closing; disposed = true; lifetime.abort();
			closing = (async () => { await tail; plans.clear(); cache.clear(); cacheBytes = 0; })(); return closing;
		},
	});
}
function resizedCopy(frame: UnifiedExactRenderRgbaFrameV13, width: number, height: number): UnifiedExactRenderRgbaFrameV13 {
	if (frame.width === width && frame.height === height) return Object.freeze({ width, height, pixels: frame.pixels.slice() });
	const pixels = new Uint8Array(width * height * 4);
	const sourcePixels = new Uint32Array(frame.pixels.buffer, frame.pixels.byteOffset, frame.width * frame.height);
	const outputPixels = new Uint32Array(pixels.buffer);
	const sourceColumns = new Uint32Array(width);
	for (let x = 0; x < width; x++) sourceColumns[x] = Math.floor(x * frame.width / width);
	for (let y = 0; y < height; y++) {
		const sourceRow = Math.floor(y * frame.height / height) * frame.width;
		const outputRow = y * width;
		for (let x = 0; x < width; x++) outputPixels[outputRow + x] = sourcePixels[sourceRow + sourceColumns[x]!]!;
	}
	return Object.freeze({ width, height, pixels });
}

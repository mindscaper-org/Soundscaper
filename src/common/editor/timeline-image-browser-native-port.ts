/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ReviewedImageFormat } from '../imaging/image-format-signature.ts';
import { assertBrowserNativeImageResources } from './browser-image-resource-admission.ts';
import { encodedImageIsAnimated, encodedImageAnimationInfo } from '../imaging/image-animation-topology.ts';
import type {
	FramescaperBrowserNativeImageDecodeSessionV1,
	OpenFramescaperBrowserNativeImageV1,
} from './timeline-image-native-decode-v1.ts';

interface BrowserImageTrackLike {
	readonly frameCount?: number;
}

interface BrowserImageTracksLike {
	readonly ready: PromiseLike<void>;
	readonly selectedTrack?: BrowserImageTrackLike | null;
}

interface BrowserDecodedImageLike {
	readonly displayWidth?: number;
	readonly displayHeight?: number;
	readonly duration?: number | null;
	close(): void;
}

interface BrowserImageDecoderLike {
	readonly tracks: BrowserImageTracksLike;
	readonly complete?: boolean;
	readonly completed?: PromiseLike<undefined>;
	decode(options: Readonly<{ frameIndex: number; completeFramesOnly: boolean }>): PromiseLike<Readonly<{
		readonly image: BrowserDecodedImageLike;
		readonly complete: boolean;
	}>>;
	close(): void;
}

interface BrowserImageDecoderConstructor {
	new(options: Readonly<{
		data: Uint8Array;
		type: string;
		preferAnimation: boolean;
		colorSpaceConversion: 'default';
	}>): BrowserImageDecoderLike;
	isTypeSupported?(type: string): PromiseLike<boolean>;
}

type BrowserCanvas = OffscreenCanvas | HTMLCanvasElement;

/** Open the browser's supported ImageDecoder, falling back to one static ImageBitmap. */
export const openFramescaperBrowserNativeImageV1: OpenFramescaperBrowserNativeImageV1 = request =>
	openBrowserNativeImage(request, false);

/** Selected image handoff joins a pending bitmap before retiring its owned resources. */
export const openJoinedFramescaperBrowserNativeImageV1: OpenFramescaperBrowserNativeImageV1 = request =>
	openBrowserNativeImage(request, true);

async function openBrowserNativeImage(request: Parameters<OpenFramescaperBrowserNativeImageV1>[0],
	joinBitmap: boolean): Promise<FramescaperBrowserNativeImageDecodeSessionV1> {
	cancelled(request.signal);
	assertBrowserNativeImageResources(request.bytes, request.format);
	const Decoder = imageDecoderConstructor();
	const animation = encodedImageAnimationInfo(request.bytes, request.format);
	if (Decoder && await nativeImageOperation(() => supported(Decoder, request.mimeType), request.signal, () => {})) {
		return openImageDecoder(Decoder, request.bytes, request.mimeType, request.format, request.signal, animation);
	}
	const singleGif = request.format === 'gif' && animation?.frameCount === 1 ? animation : null;
	if (!singleGif && encodedImageIsAnimated(request.bytes, request.format)) {
		throw new Error('This animated image requires an available browser animation decoder.');
	}
	return openStaticBitmap(request.bytes, request.mimeType, request.signal, singleGif?.firstFrameDurationMicroseconds ?? null, joinBitmap);
}

async function openImageDecoder(
	Decoder: BrowserImageDecoderConstructor,
	bytes: Uint8Array,
	mimeType: string,
	format: ReviewedImageFormat,
	signal: AbortSignal | undefined,
	animation: ReturnType<typeof encodedImageAnimationInfo>,
): Promise<FramescaperBrowserNativeImageDecodeSessionV1> {
	const decoder = new Decoder({
		data: bytes.slice(), type: mimeType, preferAnimation: true, colorSpaceConversion: 'default',
	});
	// Some engines reject the stream completion promise on early close.
	// Individual track and frame failures are handled by their awaits below.
	void decoder.completed?.then(undefined, () => undefined);
	let decoderClosed = false;
	const closeDecoder = (): void => {
		if (decoderClosed) return;
		decoderClosed = true; decoder.close();
	};
	try {
		await nativeImageOperation(() => decoder.tracks.ready, signal, closeDecoder);
		cancelled(signal);
		const track = decoder.tracks.selectedTrack;
		const reportedFrameCount = positiveInteger(track?.frameCount, 'ImageDecoder frame count');
		// Some decoders count a separate PNG poster as another animation frame.
		const frameCount = animation?.frameCount ?? reportedFrameCount;
		assertBrowserNativeImageResources(bytes, format, frameCount);
		const probe = await nativeImageOperation(() => decoder.decode({ frameIndex: 0, completeFramesOnly: true }),
			signal, closeDecoder, result => result.image.close());
		let width: number;
		let height: number;
		try {
			cancelled(signal);
			width = positiveInteger(probe.image.displayWidth, 'ImageDecoder display width');
			height = positiveInteger(probe.image.displayHeight, 'ImageDecoder display height');
		} catch (error) {
			probe.image.close();
			throw error;
		}
		// Firefox can return the same VideoFrame when frame zero is requested again.
		// Keep the probe until admission permits pixel extraction, then consume it.
		let firstImage: BrowserDecodedImageLike | null = probe.image;
		let closed = false;
		const close = (): void => {
			if (closed) return;
			closed = true; firstImage?.close(); firstImage = null; closeDecoder();
		};
		return Object.freeze({
			metadata: Object.freeze({
				width, height, frameCount,
				topology: frameCount === 1 ? 'single' as const : 'animated' as const,
				runtimeVersion: 'webcodecs-image-decoder-v1',
			}),
			async decodeFrame(index: number, frameSignal?: AbortSignal) {
				if (closed) throw new Error('The browser image decoder is closed.');
				cancelled(frameSignal ?? signal);
				const image = index === 0 && firstImage
					? firstImage
					: (await nativeImageOperation(() => decoder.decode({ frameIndex: index, completeFramesOnly: true }),
						frameSignal ?? signal, close, result => result.image.close())).image;
				if (image === firstImage) firstImage = null;
				try {
					cancelled(frameSignal ?? signal);
					assertFrameDimensions(image, width, height);
					return Object.freeze({
						rgba: drawRgba(image as unknown as CanvasImageSource, width, height),
						durationMicroseconds: normalizedDuration(image.duration) ?? (frameCount === 1 ? animation?.firstFrameDurationMicroseconds ?? null : null),
					});
				} finally { image.close(); }
			},
			close,
		});
	} catch (error) {
		closeDecoder();
		throw error;
	}
}

async function openStaticBitmap(
	bytes: Uint8Array,
	mimeType: string,
	signal: AbortSignal | undefined,
	durationMicroseconds: number | null,
	joinBitmap: boolean,
): Promise<FramescaperBrowserNativeImageDecodeSessionV1> {
	if (typeof globalThis.createImageBitmap !== 'function') {
		throw new Error('This browser has no supported native image decoder.');
	}
	cancelled(signal);
	const decode = () => globalThis.createImageBitmap(new Blob([bytes.slice()], { type: mimeType }), {
		imageOrientation: 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'default',
	});
	let bitmap: ImageBitmap;
	try {
		// Native ImageBitmap work has no cancellation method.
		bitmap = await (joinBitmap ? decode() : nativeImageOperation(decode, signal, () => undefined, value => value.close()));
	} catch (error) {
		cancelled(signal);
		throw error;
	}
	// The bitmap exists before anything can reject, and only the returned session
	// can close it, so a cancellation landing in this window would orphan a raster
	// of up to the admitted maximum with no deterministic release. The decoder
	// branch above guards the same way.
	let width: number;
	let height: number;
	try {
		cancelled(signal);
		width = positiveInteger(bitmap.width, 'ImageBitmap width');
		height = positiveInteger(bitmap.height, 'ImageBitmap height');
	} catch (error) {
		bitmap.close();
		throw error;
	}
	let closed = false;
	return Object.freeze({
		metadata: Object.freeze({
			width, height, frameCount: 1, topology: 'single' as const,
			runtimeVersion: 'create-image-bitmap-v1',
		}),
		async decodeFrame(index: number, frameSignal?: AbortSignal) {
			if (closed) throw new Error('The browser image bitmap is closed.');
			if (index !== 0) throw new RangeError('A static browser image has one frame.');
			cancelled(frameSignal ?? signal);
			return Object.freeze({ rgba: drawRgba(bitmap, width, height), durationMicroseconds });
		},
		close() { if (!closed) { closed = true; bitmap.close(); } },
	});
}

function drawRgba(image: CanvasImageSource, width: number, height: number): Uint8Array {
	const canvas = createCanvas(width, height);
	const context = canvas.getContext('2d', {
		alpha: true, willReadFrequently: true, colorSpace: 'srgb',
	}) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
	if (!context) throw new Error('Browser-native image decode has no sRGB 2D canvas.');
	context.clearRect(0, 0, width, height);
	context.drawImage(image, 0, 0, width, height);
	return new Uint8Array(context.getImageData(0, 0, width, height, { colorSpace: 'srgb' }).data);
}

function createCanvas(width: number, height: number): BrowserCanvas {
	if (typeof globalThis.OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
	if (!globalThis.document?.createElement) throw new Error('Browser-native image decode has no canvas runtime.');
	const canvas = globalThis.document.createElement('canvas');
	canvas.width = width; canvas.height = height;
	return canvas;
}

function assertFrameDimensions(image: BrowserDecodedImageLike, width: number, height: number): void {
	const displayWidth = positiveInteger(image.displayWidth, 'decoded image display width');
	const displayHeight = positiveInteger(image.displayHeight, 'decoded image display height');
	if (displayWidth !== width || displayHeight !== height) {
		throw new RangeError('Decoded animation frames must share one oriented canvas.');
	}
}

async function supported(Decoder: BrowserImageDecoderConstructor, mimeType: string): Promise<boolean> {
	return typeof Decoder.isTypeSupported !== 'function' || await Decoder.isTypeSupported(mimeType);
}

function imageDecoderConstructor(): BrowserImageDecoderConstructor | null {
	const candidate = (globalThis as typeof globalThis & { ImageDecoder?: unknown }).ImageDecoder;
	return typeof candidate === 'function' ? candidate as BrowserImageDecoderConstructor : null;
}

function normalizedDuration(value: unknown): number | null {
	return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null;
}

function positiveInteger(value: unknown, name: string): number {
	if (!Number.isSafeInteger(value) || Number(value) < 1) throw new RangeError(`${name} must be positive.`);
	return Number(value);
}

function cancelled(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw signal.reason ?? new DOMException('Image decode was cancelled.', 'AbortError');
}

/** Native decode promises have no signal parameter; close on abort and retire late frames. */
function nativeImageOperation<Value>(
	operation: () => PromiseLike<Value>, signal: AbortSignal | undefined, close: () => void,
	retireLate?: (value: Value) => void,
): Promise<Value> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const abort = (): void => {
			if (settled) return;
			settled = true;
			try { close(); } catch { /* Preserve the cancellation reason. */ }
			reject(signal?.reason ?? new DOMException('Image decode was cancelled.', 'AbortError'));
		};
		if (signal?.aborted) { abort(); return; }
		signal?.addEventListener('abort', abort, { once: true });
		let pending: PromiseLike<Value>;
		try { pending = operation(); } catch (error) {
			settled = true; signal?.removeEventListener('abort', abort); reject(error); return;
		}
		void Promise.resolve(pending).then(value => {
			signal?.removeEventListener('abort', abort);
			if (settled) { retireLate?.(value); return; }
			settled = true; resolve(value);
		}, (error: unknown) => {
			signal?.removeEventListener('abort', abort);
			if (!settled) { settled = true; reject(error); }
		}).catch(() => undefined);
	});
}

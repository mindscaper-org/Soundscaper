/* SPDX-License-Identifier: AGPL-3.0-only */

const FLOAT32_BYTES = Float32Array.BYTES_PER_ELEMENT;
const LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

/** Copy a frame range from interleaved f32le PCM into WavPack's planar ABI layout. */
export function planarFloat32Chunk(
	input: Uint8Array,
	frameOffset: number,
	frameCount: number,
	channelCount: number,
): Uint8Array<ArrayBuffer> {
	const geometry = chunkGeometry(frameOffset, frameCount, channelCount);
	if (!geometry || input.byteLength % geometry.frameBytes !== 0
		|| geometry.endFrame > input.byteLength / geometry.frameBytes) {
		throw new RangeError('Invalid interleaved Float32 PCM geometry.');
	}
	const output = new Uint8Array(geometry.chunkBytes);
	if (channelCount === 1 && input.buffer instanceof ArrayBuffer) {
		output.set(new Uint8Array(input.buffer, input.byteOffset + frameOffset * FLOAT32_BYTES, geometry.chunkBytes));
		return output;
	}
	const words = alignedWords(input);
	if (words) {
		const targetWords = new Uint32Array(output.buffer);
		if (channelCount === 2) {
			let sourceIndex = frameOffset * 2;
			for (let frame = 0; frame < frameCount; frame += 1) {
				targetWords[frame] = words[sourceIndex++]!;
				targetWords[frame + frameCount] = words[sourceIndex++]!;
			}
			return output;
		}
		for (let channel = 0; channel < channelCount; channel += 1) {
			let sourceIndex = frameOffset * channelCount + channel;
			let targetIndex = channel * frameCount;
			const end = targetIndex + frameCount;
			for (; targetIndex < end; targetIndex += 1, sourceIndex += channelCount) {
				targetWords[targetIndex] = words[sourceIndex]!;
			}
		}
		return output;
	}
	const source = new DataView(input.buffer, input.byteOffset, input.byteLength);
	const target = new DataView(output.buffer);
	for (let channel = 0; channel < channelCount; channel += 1) {
		for (let frame = 0; frame < frameCount; frame += 1) {
			target.setUint32(
				(channel * frameCount + frame) * FLOAT32_BYTES,
				source.getUint32(
					((frameOffset + frame) * channelCount + channel) * FLOAT32_BYTES,
					true,
				),
				true,
			);
		}
	}
	return output;
}

/** Copy WavPack planar f32le PCM into a frame range of an interleaved destination. */
export function interleavePlanarFloat32Chunk(
	input: Uint8Array,
	output: Uint8Array,
	frameOffset: number,
	frameCount: number,
	channelCount: number,
	invalidGeometryError: () => Error,
): void {
	const geometry = chunkGeometry(frameOffset, frameCount, channelCount);
	if (!geometry || input.byteLength !== geometry.chunkBytes
		|| output.byteLength % geometry.frameBytes !== 0
		|| geometry.endFrame > output.byteLength / geometry.frameBytes) {
		throw invalidGeometryError();
	}
	if (channelCount === 1 && input.buffer instanceof ArrayBuffer && output.buffer instanceof ArrayBuffer) {
		// Typed-array set provides the required snapshot semantics for overlapping views.
		new Uint8Array(output.buffer, output.byteOffset, output.byteLength)
			.set(new Uint8Array(input.buffer, input.byteOffset, input.byteLength), frameOffset * FLOAT32_BYTES);
		return;
	}
	const stableInput = byteRangesOverlap(input, output) ? Uint8Array.from(input) : input;
	const sourceWords = alignedWords(stableInput);
	const targetWords = sourceWords && alignedWords(output);
	if (sourceWords && targetWords) {
		if (channelCount === 2) {
			let targetIndex = frameOffset * 2;
			for (let frame = 0; frame < frameCount; frame += 1) {
				targetWords[targetIndex++] = sourceWords[frame]!;
				targetWords[targetIndex++] = sourceWords[frame + frameCount]!;
			}
			return;
		}
		for (let channel = 0; channel < channelCount; channel += 1) {
			let sourceIndex = channel * frameCount;
			let targetIndex = frameOffset * channelCount + channel;
			const end = sourceIndex + frameCount;
			for (; sourceIndex < end; sourceIndex += 1, targetIndex += channelCount) {
				targetWords[targetIndex] = sourceWords[sourceIndex]!;
			}
		}
		return;
	}
	const source = new DataView(stableInput.buffer, stableInput.byteOffset, stableInput.byteLength);
	const target = new DataView(output.buffer, output.byteOffset, output.byteLength);
	for (let channel = 0; channel < channelCount; channel += 1) {
		for (let frame = 0; frame < frameCount; frame += 1) {
			target.setUint32(
				((frameOffset + frame) * channelCount + channel) * FLOAT32_BYTES,
				source.getUint32(
					(channel * frameCount + frame) * FLOAT32_BYTES,
					true,
				),
				true,
			);
		}
	}
}

/** Use words to preserve NaN payloads, signed zero, and every other PCM bit. */
function alignedWords(bytes: Uint8Array): Uint32Array | null {
	return LITTLE_ENDIAN && bytes.buffer instanceof ArrayBuffer && bytes.byteOffset % FLOAT32_BYTES === 0
		? new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / FLOAT32_BYTES) : null;
}

interface Float32ChunkGeometry {
	readonly chunkBytes: number;
	readonly endFrame: number;
	readonly frameBytes: number;
}

function chunkGeometry(
	frameOffset: number,
	frameCount: number,
	channelCount: number,
): Float32ChunkGeometry | null {
	if (!Number.isSafeInteger(frameOffset) || frameOffset < 0 || Object.is(frameOffset, -0)
		|| !Number.isSafeInteger(frameCount) || frameCount < 0 || Object.is(frameCount, -0)
		|| !Number.isSafeInteger(channelCount) || channelCount < 1 || Object.is(channelCount, -0)) return null;
	const endFrame = frameOffset + frameCount;
	const frameBytes = channelCount * FLOAT32_BYTES;
	const chunkBytes = frameCount * frameBytes;
	if (!Number.isSafeInteger(endFrame)
		|| !Number.isSafeInteger(frameBytes)
		|| !Number.isSafeInteger(chunkBytes)) return null;
	return { chunkBytes, endFrame, frameBytes };
}

function byteRangesOverlap(first: Uint8Array, second: Uint8Array): boolean {
	return first.buffer === second.buffer
		&& first.byteOffset < second.byteOffset + second.byteLength
		&& second.byteOffset < first.byteOffset + first.byteLength;
}

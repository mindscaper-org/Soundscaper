/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAiffBlobPcmChunkReader, inspectAiffBlobPcm } from '../../src/common/editor/aiff-pcm-chunk-reader.ts';
import { createWavBlobPcmChunkReader } from '../../src/common/editor/wav-pcm-chunk-reader.ts';
import { inspectWavBlobPcm } from '../../src/common/editor/wav-import.js';
import { createSndfileWasmPcmDecoder, type SndfileWasmFactory } from '../../src/common/editor/sndfile-wasm-pcm.ts';

interface Request {
	readonly mode: 'js' | 'wasm' | 'verify';
	readonly container: 'wav' | 'aiff' | 'caf';
	readonly file: File;
	readonly port: MessagePort;
}

interface Reader {
	readonly geometry: Readonly<{ sampleRate: number; channelCount: number; frameCount: number }>;
	read(): readonly Float32Array[] | null | Promise<readonly Float32Array[] | null>;
	close(): void;
}

let wasm: ReturnType<typeof createSndfileWasmPcmDecoder> | undefined;

async function openWasm(file: File): Promise<Reader> {
	wasm ??= (async () => {
		const url = new URL('./sndfile-codec.mjs', globalThis.location.href).href;
		const { default: createModule } = await import(/* @vite-ignore */ url) as { default: SndfileWasmFactory };
		const { FileReaderSync } = globalThis as unknown as { FileReaderSync: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer } };
		const reader = new FileReaderSync();
		return await createSndfileWasmPcmDecoder(createModule, blob => reader.readAsArrayBuffer(blob));
	})();
	return (await wasm).open(file);
}

async function openJs(file: File, container: Request['container']): Promise<Reader> {
	const reader = container === 'aiff'
		? createAiffBlobPcmChunkReader(file, { descriptor: await inspectAiffBlobPcm(file) })
		: createWavBlobPcmChunkReader(file, { descriptor: await inspectWavBlobPcm(file) });
	const { sampleRate, channelCount, frameCount } = reader.descriptor;
	let next = 0;
	return { geometry: { sampleRate, channelCount, frameCount }, close() {},
		async read() { return next < reader.chunkCount ? (await reader.readChunk(next++)).channels : null; },
	};
}

async function verify(file: File, container: Request['container']) {
	const candidate = await openWasm(file);
	try {
		if (container === 'caf') {
			const chunk = await candidate.read();
			if (candidate.geometry.sampleRate !== 44_100 || candidate.geometry.channelCount !== 1
				|| candidate.geometry.frameCount !== 2 || chunk?.[0]?.[0] !== 0.75 || chunk[0][1] !== -0.5) {
				throw new Error('The CAF float fixture decoded incorrectly.');
			}
			return candidate.geometry;
		}
		const baseline = await openJs(file, container);
		try {
			if (JSON.stringify(candidate.geometry) !== JSON.stringify(baseline.geometry)) throw new Error('PCM geometry differs.');
			for (let index = 0;; index++) {
				const expected = await baseline.read();
				const actual = await candidate.read();
				if (actual === null && expected === null) return candidate.geometry;
				if (!expected || !actual || actual.length !== expected.length) throw new Error('PCM packet counts differ.');
				for (let channel = 0; channel < expected.length; channel++) {
					const a = actual[channel]!;
					const b = expected[channel]!;
					if (a.length !== b.length) throw new Error('PCM frame counts differ.');
					const actualBits = new Uint32Array(a.buffer, a.byteOffset, a.length);
					const expectedBits = new Uint32Array(b.buffer, b.byteOffset, b.length);
					for (let frame = 0; frame < a.length; frame++) {
						if (actualBits[frame] !== expectedBits[frame]) throw new Error(`PCM differs in packet ${index}, channel ${channel}, frame ${frame}.`);
					}
				}
			}
		} finally { baseline.close(); }
	} finally { candidate.close(); }
}

async function run({ port, file, mode, container }: Request): Promise<void> {
	if (mode === 'verify') {
		port.postMessage({ type: 'complete', geometry: await verify(file, container) });
		return;
	}
	const reader = await (mode === 'js' ? openJs(file, container) : openWasm(file));
	try {
		for (let chunk = await reader.read(); chunk; chunk = await reader.read()) {
			const channels = chunk;
			await new Promise<void>(resolve => {
				port.onmessage = () => resolve();
				port.postMessage({ type: 'pcm', channels }, channels.map(channel => channel.buffer as ArrayBuffer));
			});
		}
		port.postMessage({ type: 'complete', geometry: reader.geometry });
	} finally { reader.close(); }
}

globalThis.addEventListener('message', (event: MessageEvent<Request>) => {
	const { port } = event.data;
	void run(event.data).catch((cause: unknown) => {
		port.postMessage({ type: 'error', message: cause instanceof Error ? cause.message : String(cause) });
	}).finally(() => port.close());
});

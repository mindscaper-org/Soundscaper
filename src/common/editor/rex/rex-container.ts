/* SPDX-License-Identifier: AGPL-3.0-only */

import { parseAiffCommLayout, type AiffCommLayout } from '../aiff-comm-layout.ts';

export const REX_MIME_TYPE = 'audio/x-rex';
export const MAX_REX_INPUT_BYTES = 32 * 1024 * 1024;
export const MAX_REX_PCM_BYTES = 64 * 1024 * 1024;
export const MAX_REX_SLICES = 1_024;

export type RexFormat = 'rex' | 'recycle' | 'rex2';

export interface RexGeometry {
	readonly format: RexFormat;
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly frameCount: number;
	readonly bitDepth: number;
	readonly beatDenominator?: number;
}

export function invalidRex(detail: string): Error {
	return new RangeError(`The REX file ${detail}.`);
}

/** Validate every chunk boundary before entering the upstream decoder. */
export function inspectRexContainer(bytes: Uint8Array): RexGeometry {
	if (bytes.length < 12 || bytes.length > MAX_REX_INPUT_BYTES) throw invalidRex('has an unsupported size');
	const view = dataView(bytes);
	const type = tag(bytes, 8);
	const root = tag(bytes, 0);
	const isRex2 = root === 'CAT ' && type === 'REX2';
	if ((!isRex2 && !(root === 'FORM' && type === 'AIFF')) || view.getUint32(4) !== bytes.length - 8) {
		throw invalidRex('has an invalid container header');
	}
	const chunks = collectChunks(bytes, view, isRex2);
	const geometry = isRex2 ? inspectRex2(chunks) : inspectLegacyRex(chunks);
	if (geometry.channelCount < 1 || geometry.channelCount > 2 || geometry.sampleRate < 8_000 || geometry.sampleRate > 192_000
		|| !isRexFrameCountAdmitted(geometry.frameCount, geometry.channelCount)) throw invalidRex('has unsupported PCM geometry');
	return geometry;
}

export function isRexFrameCountAdmitted(frameCount: number, channels: number): boolean {
	return Number.isSafeInteger(frameCount) && frameCount > 0 && frameCount * channels * 4 <= MAX_REX_PCM_BYTES;
}

interface RexChunks {
	readonly fields: Map<string, Uint8Array>;
	readonly slices: Uint8Array[];
}

function collectChunks(bytes: Uint8Array, view: DataView, rex2: boolean): RexChunks {
	const fields = new Map<string, Uint8Array>();
	const slices: Uint8Array[] = [];
	const required = new Set(rex2 ? ['HEAD', 'GLOB', 'SINF', 'SDAT'] : ['COMM', 'SSND', 'APPL']);
	let count = 0;
	readGroup(12, bytes.length, 0);
	for (const name of required) if (!fields.has(name)) throw invalidRex(`is missing its ${name} chunk`);
	return { fields, slices };

	function readGroup(start: number, end: number, depth: number): void {
		if (depth > 4) throw invalidRex('has too many nested chunk groups');
		for (let offset = start; offset < end;) {
			if (++count > 4096 || end - offset < 8) throw invalidRex('has an invalid chunk table');
			const name = tag(bytes, offset);
			const size = view.getUint32(offset + 4);
			const payloadStart = offset + 8;
			const payloadEnd = payloadStart + size;
			offset = payloadEnd + size % 2;
			if (offset > end) throw invalidRex('contains a truncated chunk');
			if (rex2 && name === 'CAT ') {
				if (size < 4) throw invalidRex('has an invalid nested chunk group');
				readGroup(payloadStart + 4, payloadEnd, depth + 1);
			} else if (rex2 && name === 'SLCE') {
				if (size < 10 || slices.length >= MAX_REX_SLICES) throw invalidRex('has an unsupported slice table');
				slices.push(bytes.subarray(payloadStart, payloadEnd));
			} else {
				const key = rex2 && name === 'DWOP' ? 'SDAT' : name;
				if (!required.has(key)) continue;
				if (key === 'APPL' && !['REX ', 'ReCy'].includes(tag(bytes.subarray(payloadStart, payloadEnd), 0))) continue;
				if (fields.has(key)) throw invalidRex(`contains duplicate ${key} chunks`);
				fields.set(key, bytes.subarray(payloadStart, payloadEnd));
			}
		}
	}
}

function inspectRex2({ fields, slices }: RexChunks): RexGeometry {
	const header = fields.get('HEAD')!;
	const global = fields.get('GLOB')!;
	const sampleInfo = fields.get('SINF')!;
	const data = fields.get('SDAT')!;
	if (header.length < 6 || global.length < 22 || sampleInfo.length < 18 || data.length === 0 || data.length % 4 !== 0) {
		throw invalidRex('has incomplete REX2 audio information');
	}
	const view = dataView(sampleInfo);
	const frameCount = view.getUint32(6);
	const start = view.getUint32(10);
	const end = view.getUint32(14);
	if (start >= end || end > frameCount) throw invalidRex('has invalid loop bounds');
	for (const slice of slices) {
		const fields = dataView(slice);
		if (fields.getUint32(0) >= frameCount) throw invalidRex('has a slice outside the decoded audio');
	}
	const bitDepth = sampleInfo[1] === 3 ? 16 : sampleInfo[1] === 5 ? 24 : 0;
	if (!bitDepth) throw invalidRex('uses an unsupported REX2 sample format');
	const beatDenominator = global[8] || 4;
	return { format: 'rex2', sampleRate: view.getUint32(2), frameCount, channelCount: sampleInfo[0]!, bitDepth, beatDenominator };
}

function inspectLegacyRex({ fields }: RexChunks): RexGeometry {
	const app = fields.get('APPL')!;
	const appId = tag(app, 0);
	const sound = fields.get('SSND')!;
	let comm: AiffCommLayout;
	try { comm = parseAiffCommLayout(fields.get('COMM')!, false); }
	catch { throw invalidRex('has invalid legacy audio information'); }
	if ((appId !== 'REX ' && appId !== 'ReCy') || sound.length < 8 || ![8, 16, 24].includes(comm.bitDepth)
		|| comm.frameCount * comm.blockAlign > sound.length - 8 - dataView(sound).getUint32(0)) {
		throw invalidRex('has unsupported legacy audio information');
	}
	if (appId === 'REX ') checkPackedRexSlices(app, comm.frameCount);
	return { format: appId === 'REX ' ? 'rex' : 'recycle', sampleRate: comm.sampleRate, channelCount: comm.channelCount,
		frameCount: comm.frameCount, bitDepth: comm.bitDepth };
}

function checkPackedRexSlices(app: Uint8Array, frameCount: number): void {
	const table = 4 + 0x3f8;
	const rowBytes = 12;
	const view = dataView(app);
	if (app.length < table || view.getUint32(4) !== 0xd1d1d1da) throw invalidRex('has an invalid legacy slice table');
	const ppqLength = view.getUint32(10);
	const count = view.getUint16(14);
	if (!ppqLength || ppqLength > 0x07ff_ffff || count < 1 || count > 1000 || table + count * rowBytes > app.length) {
		throw invalidRex('has an invalid legacy slice table');
	}
	let playable = 0;
	for (let i = 0; i < count; i++) {
		const offset = table + i * rowBytes;
		const length = view.getUint32(offset + 4);
		if (!length) continue;
		if (view.getUint32(offset + 8) >= ppqLength || view.getUint32(offset) + length > frameCount) {
			throw invalidRex('has a legacy slice outside the loop');
		}
		playable++;
	}
	if (playable === 0) throw invalidRex('has no playable legacy slices');
}

function tag(bytes: Uint8Array, offset: number): string {
	return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

function dataView(bytes: Uint8Array): DataView {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

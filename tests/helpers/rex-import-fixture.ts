/* SPDX-License-Identifier: AGPL-3.0-only */

import { Buffer } from 'node:buffer';

/** An 8 kHz, 120 BPM legacy REX with two packed 16-bit slices half a beat apart. */
export function legacyRexFixture(loopEnd?: number): Buffer {
	const comm = Buffer.alloc(18);
	comm.writeUInt16BE(1);
	comm.writeUInt32BE(8, 2);
	comm.writeUInt16BE(16, 6);
	comm.writeUInt16BE(0x400b, 8);
	comm.writeBigUInt64BE(0xfa00000000000000n, 10);
	const sound = Buffer.alloc(24);
	[8192, -8192, 4096, -4096, 16384, -16384, 2048, -2048].forEach((value, frame) => sound.writeInt16BE(value, 8 + frame * 2));
	const app = Buffer.alloc(4 + 0x3f8 + 24);
	app.write('REX ');
	app.writeUInt32BE(0xd1d1d1da, 4);
	app.writeUInt32BE(960, 10);
	app.writeUInt16BE(2, 14);
	app.writeUInt32BE(120_000, 16);
	for (const [index, [start, length, ppq]] of [[0, 4, 0], [4, 4, 480]].entries()) {
		const offset = 4 + 0x3f8 + index * 12;
		app.writeUInt32BE(start!, offset);
		app.writeUInt32BE(length!, offset + 4);
		app.writeUInt32BE(ppq!, offset + 8);
	}
	const markers: Buffer[] = [];
	if (loopEnd !== undefined) {
		const mark = Buffer.alloc(18);
		mark.writeUInt16BE(1);
		mark.writeUInt16BE(1, 2);
		mark.writeUInt32BE(loopEnd, 4);
		mark[8] = 8;
		mark.write('Loop end', 9);
		markers.push(chunk('MARK', mark));
	}
	return chunk('FORM', Buffer.concat([Buffer.from('AIFF'), chunk('COMM', comm), chunk('SSND', sound), ...markers, chunk('APPL', app)]));
}

function chunk(name: string, payload: Buffer): Buffer {
	const result = Buffer.alloc(8 + payload.length + payload.length % 2);
	result.write(name);
	result.writeUInt32BE(payload.length, 4);
	payload.copy(result, 8);
	return result;
}

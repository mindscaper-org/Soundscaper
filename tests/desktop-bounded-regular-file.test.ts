/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	readBoundedRegularFile,
	type BoundedRegularFileHandle,
} from '../desktop/bounded-regular-file.ts';

test('bounded regular-file reads require every byte promised by the initial stat', async () => {
	const handle = fakeHandle({ declaredSize: 3, chunks: [Uint8Array.of(1, 2), new Uint8Array()] });
	assert.deepEqual(await readBoundedRegularFile('/scratch/output', 8, {
		failureMode: 'preserve', openFile: async () => handle,
	}), {
		status: 'unavailable', reason: 'changed',
	});
	assert.equal(handle.closed, true);
});

test('bounded regular-file reads reject growth past the stat snapshot', async () => {
	const handle = fakeHandle({ declaredSize: 2, chunks: [Uint8Array.of(1, 2), Uint8Array.of(3)] });
	assert.deepEqual(await readBoundedRegularFile('/scratch/output', 8, { openFile: async () => handle }), {
		status: 'unavailable', reason: 'limit',
	});
});

test('bounded regular-file reads return an owned exact snapshot', async () => {
	const handle = fakeHandle({ declaredSize: 3, chunks: [Uint8Array.of(1), Uint8Array.of(2, 3), new Uint8Array()] });
	assert.deepEqual(await readBoundedRegularFile('/scratch/output', 3, { openFile: async () => handle }), {
		status: 'available', bytes: Uint8Array.of(1, 2, 3),
	});
});

test('bounded regular-file reads can preserve an empty file for caller validation', async () => {
	const handle = fakeHandle({ declaredSize: 0, chunks: [new Uint8Array()] });
	assert.deepEqual(await readBoundedRegularFile('/scratch/output', 3, {
		allowEmpty: true,
		openFile: async () => handle,
	}), {
		status: 'available', bytes: new Uint8Array(),
	});
	assert.equal(handle.closed, true);
});

test('bounded regular-file reads require a stable final stat', async () => {
	const handle = fakeHandle({
		declaredSize: 2, restatedSize: 3,
		chunks: [Uint8Array.of(1, 2), new Uint8Array()],
	});
	assert.deepEqual(await readBoundedRegularFile('/scratch/output', 8, {
		failureMode: 'preserve', openFile: async () => handle,
	}), {
		status: 'unavailable', reason: 'changed',
	});
});

test('bounded reads retain only the presented range of an exact codec output', async () => {
	const bytes = Uint8Array.of(11, 12, 21, 22, 23, 31, 32);
	const positions: number[] = [];
	let closed = false;
	const handle: BoundedRegularFileHandle = {
		stat: async () => ({ size: bytes.length, isFile: () => true }),
		async read(output, offset, length, position) {
			positions.push(position);
			const read = bytes.subarray(position, position + Math.min(length, 2));
			output.set(read, offset);
			return { bytesRead: read.length };
		},
		async close() { closed = true; },
	};
	const result = await readBoundedRegularFile('/scratch/output', 7, {
		openFile: async () => handle, range: { offset: 2, length: 3, fileByteLength: 7 },
	});
	assert.deepEqual(result, { status: 'available', bytes: Uint8Array.of(21, 22, 23) });
	assert.deepEqual(positions, [2, 4, 7]);
	assert.equal(closed, true);
	assert.deepEqual(await readBoundedRegularFile('/scratch/output', 8, {
		openFile: async () => handle, range: { offset: 2, length: 3, fileByteLength: 8 },
	}), { status: 'unavailable', reason: 'changed' });
});

test('bounded reads stop before the next packet and close after cancellation', async () => {
	const abort = new AbortController();
	const handle = fakeHandle({ declaredSize: 4, chunks: [] });
	let reads = 0;
	handle.read = async () => {
		reads++;
		abort.abort(new Error('codec read cancelled'));
		return { bytesRead: 1 };
	};
	await assert.rejects(readBoundedRegularFile('/scratch/output', 4, {
		openFile: async () => handle, signal: abort.signal,
	}), /codec read cancelled/u);
	assert.equal(reads, 1);
	assert.equal(handle.closed, true);
});

test('preserved bounded reads propagate open, inspection, and close failures', async () => {
	const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
	await assert.rejects(readBoundedRegularFile('/scratch/output', 8, {
		failureMode: 'preserve',
		openFile: async () => { throw denied; },
	}), (error) => error === denied);

	const inspectionFailure = new Error('device detached');
	const inspectionHandle = fakeHandle({ declaredSize: 1, chunks: [] });
	inspectionHandle.stat = async () => { throw inspectionFailure; };
	await assert.rejects(readBoundedRegularFile('/scratch/output', 8, {
		failureMode: 'preserve', openFile: async () => inspectionHandle,
	}), (error) => error === inspectionFailure);
	assert.equal(inspectionHandle.closed, true);

	const closeFailure = new Error('close failed');
	const closeHandle = fakeHandle({ declaredSize: 1, chunks: [Uint8Array.of(1), new Uint8Array()] });
	closeHandle.close = async () => { throw closeFailure; };
	await assert.rejects(readBoundedRegularFile('/scratch/output', 8, {
		failureMode: 'preserve', openFile: async () => closeHandle,
	}), (error) => error === closeFailure);
});

function fakeHandle(options: Readonly<{
	readonly declaredSize: number;
	readonly restatedSize?: number;
	readonly chunks: readonly Uint8Array[];
}>): BoundedRegularFileHandle & { closed: boolean } {
	let index = 0;
	let statCount = 0;
	return {
		closed: false,
		stat: async () => ({
			size: statCount++ === 0 ? options.declaredSize : options.restatedSize ?? options.declaredSize,
			isFile: () => true,
		}),
		async read(buffer, offset, length) {
			const chunk = options.chunks[index++] ?? new Uint8Array();
			const admitted = chunk.subarray(0, length);
			buffer.set(admitted, offset);
			return { bytesRead: admitted.byteLength };
		},
		async close() { this.closed = true; },
	};
}

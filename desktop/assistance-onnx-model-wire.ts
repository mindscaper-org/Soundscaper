/* SPDX-License-Identifier: AGPL-3.0-only */

/** Preserve untouched ONNX protobuf fields byte for byte while lowering a pinned graph. */
interface Field {
	readonly id: number;
	readonly wire: number;
	readonly raw: Buffer;
	readonly data: Buffer;
}

export function modelFields(bytes: Buffer): readonly Field[] {
	const fields: Field[] = [];
	let cursor = 0;
	while (cursor < bytes.length) {
		const start = cursor;
		const tag = readVarint();
		const id = Math.floor(tag / 8), wire = tag % 8;
		let dataStart = cursor;
		if (wire === 0) readVarint();
		else if (wire === 2) {
			const size = readVarint();
			dataStart = cursor;
			cursor += size;
		} else if (wire === 1 || wire === 5) cursor += wire === 1 ? 8 : 4;
		else throw new TypeError('Unsupported ONNX protobuf field.');
		if (id < 1 || cursor > bytes.length) throw new RangeError('Truncated ONNX protobuf field.');
		fields.push({ id, wire, raw: bytes.subarray(start, cursor), data: bytes.subarray(dataStart, cursor) });
	}
	return fields;

	function readVarint(): number {
		let value = 0;
		for (let index = 0; index < 10 && cursor < bytes.length; index += 1) {
			const byte = bytes[cursor++]!;
			value += (byte & 127) * 2 ** (index * 7);
			// Signed int64 attributes can occupy ten bytes. Their raw bytes are preserved.
			if (byte < 128) return value;
		}
		throw new RangeError('Truncated ONNX protobuf varint.');
	}
}

export function modelText(fields: readonly Field[], id: number): string[] {
	return fields.filter(field => field.id === id && field.wire === 2).map(({ data }) => data.toString('utf8'));
}

export function encodeModelBytes(id: number, data: string | Buffer): Buffer {
	const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
	return Buffer.concat([varint(id * 8 + 2), varint(bytes.length), bytes]);
}

export function encodeModelNumber(id: number, value: number): Buffer {
	return Buffer.concat([varint(id * 8), varint(value)]);
}

function varint(value: number): Buffer {
	const bytes: number[] = [];
	while (value >= 128) {
		bytes.push((value % 128) + 128);
		value = Math.floor(value / 128);
	}
	bytes.push(value);
	return Buffer.from(bytes);
}

/* SPDX-License-Identifier: AGPL-3.0-only */

export function sameProjectSnapshot(left: unknown, right: unknown): boolean {
	return sameSnapshotValue(left, right, new WeakMap<object, WeakSet<object>>());
}

function sameSnapshotValue(left: unknown, right: unknown, seen: WeakMap<object, WeakSet<object>>): boolean {
	if (Object.is(left, right)) return true;
	if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
	if (left instanceof Date || right instanceof Date) {
		return left instanceof Date && right instanceof Date && left.getTime() === right.getTime();
	}
	if (left instanceof ArrayBuffer || right instanceof ArrayBuffer) {
		return left instanceof ArrayBuffer && right instanceof ArrayBuffer
			&& sameBytes(new Uint8Array(left), new Uint8Array(right));
	}
	if (ArrayBuffer.isView(left) || ArrayBuffer.isView(right)) {
		return ArrayBuffer.isView(left) && ArrayBuffer.isView(right)
			&& left.constructor === right.constructor
			&& sameBytes(
				new Uint8Array(left.buffer, left.byteOffset, left.byteLength),
				new Uint8Array(right.buffer, right.byteOffset, right.byteLength),
			);
	}
	if (Array.isArray(left) !== Array.isArray(right)) return false;
	if (!Array.isArray(left)) {
		const leftPrototype = Object.getPrototypeOf(left) as unknown;
		const rightPrototype = Object.getPrototypeOf(right) as unknown;
		if (leftPrototype !== rightPrototype
			|| leftPrototype !== Object.prototype && leftPrototype !== null) return false;
	}
	const prior = seen.get(left);
	if (prior?.has(right)) return true;
	if (prior) prior.add(right);
	else seen.set(left, new WeakSet([right]));
	const leftKeys = Reflect.ownKeys(left);
	const rightKeys = Reflect.ownKeys(right);
	if (leftKeys.length !== rightKeys.length) return false;
	for (let index = 0; index < leftKeys.length; index += 1) {
		if (leftKeys[index] === rightKeys[index]) continue;
		const rightKeySet = new Set(rightKeys);
		if (leftKeys.some((key) => !rightKeySet.has(key))) return false;
		break;
	}
	for (const key of leftKeys) {
		const leftDescriptor = Object.getOwnPropertyDescriptor(left, key);
		const rightDescriptor = Object.getOwnPropertyDescriptor(right, key);
		if (!leftDescriptor || !rightDescriptor
			|| !Object.hasOwn(leftDescriptor, 'value') || !Object.hasOwn(rightDescriptor, 'value')
			|| leftDescriptor.enumerable !== rightDescriptor.enumerable
			|| !sameSnapshotValue(leftDescriptor.value, rightDescriptor.value, seen)) return false;
	}
	return true;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
	if (left.byteLength !== right.byteLength) return false;
	let index = 0;
	if (left.byteLength >= 64 && left.byteOffset % 4 === 0 && right.byteOffset % 4 === 0
		&& left.buffer instanceof ArrayBuffer && right.buffer instanceof ArrayBuffer) {
		const wordCount = Math.floor(left.byteLength / 4);
		const leftWords = new Uint32Array(left.buffer, left.byteOffset, wordCount);
		const rightWords = new Uint32Array(right.buffer, right.byteOffset, wordCount);
		for (let word = 0; word < wordCount; word += 1) {
			if (leftWords[word] !== rightWords[word]) return false;
		}
		index = wordCount * 4;
	}
	for (; index < left.byteLength; index += 1) {
		if (left[index] !== right[index]) return false;
	}
	return true;
}

/* SPDX-License-Identifier: AGPL-3.0-only */

export function opaqueId(value, length) {
	const id = String(value || '');
	if (id.length !== length || !/^[a-f0-9]+$/u.test(id)) throw new TypeError('Invalid opaque identifier');
	return id;
}

export function text(value, maxLength) {
	return [...String(value || '')]
		.filter((character) => character.charCodeAt(0) > 31)
		.join('')
		.slice(0, maxLength);
}

export function safeInteger(value) {
	const number = Number(value);
	if (!Number.isSafeInteger(number) || number < 0) throw new RangeError('Expected a non-negative safe integer');
	return number;
}

export function nativeBoundedText(value, maximum, label, forbidden = /\0/u) {
	if (typeof value !== 'string' || !value.length || value.length > maximum || forbidden.test(value))
		throw new TypeError(`Invalid Framescaper native ${label}`);
	return value;
}

export function nativeRenderInputPortReply(port, message) {
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (error, value) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			port.onmessage = null;
			port.onmessageerror = null;
			if (error) reject(error);
			else resolve(value);
		};
		const timeout = setTimeout(() => finish(new Error('Framescaper render-input transfer timed out')), 30000);
		port.onmessage = (event) => finish(null, event.data);
		port.onmessageerror = () => finish(new Error('Framescaper render-input MessagePort failed'));
		try {
			port.postMessage(message);
		} catch (error) {
			finish(error);
		}
	});
}

export function nativeDeepFreeze(value) {
	if (value && typeof value === 'object' && !ArrayBuffer.isView(value) && !Object.isFrozen(value)) {
		for (const child of Object.values(value)) nativeDeepFreeze(child);
		Object.freeze(value);
	}
	return value;
}

export function nativeRecord(value, fields, label) {
	const keys = value && typeof value === 'object' && !Array.isArray(value) ? Reflect.ownKeys(value) : [];
	if (
		keys.length !== fields.length ||
		keys.some((key) => {
			if (typeof key !== 'string' || !fields.includes(key)) return true;
			const descriptor = Object.getOwnPropertyDescriptor(value, key);
			return !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value');
		})
	)
		throw new TypeError(`Invalid ${label} fields`);
	return value;
}

export function nativeProjectIdentity(value, label, expectedFamily = null) {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new TypeError(`Invalid ${label} project identity`);
	const familyDescriptor = Object.getOwnPropertyDescriptor(value, 'schemaFamily'),
		versionDescriptor = Object.getOwnPropertyDescriptor(value, 'schemaVersion');
	if (
		!familyDescriptor?.enumerable ||
		!Object.hasOwn(familyDescriptor, 'value') ||
		!versionDescriptor?.enumerable ||
		!Object.hasOwn(versionDescriptor, 'value')
	)
		throw new TypeError(`Invalid ${label} project identity properties`);
	const schemaFamily = familyDescriptor.value,
		schemaVersion = versionDescriptor.value;
	if (
		!['soundscaper', 'framescaper'].includes(schemaFamily) ||
		!Number.isSafeInteger(schemaVersion) ||
		schemaVersion < 1
	)
		throw new RangeError(`Invalid ${label} project identity`);
	if (expectedFamily !== null && (schemaFamily !== expectedFamily || schemaVersion !== 1))
		throw new RangeError(`Unsupported ${label} project identity`);
	return Object.freeze({ schemaFamily, schemaVersion });
}

export function strictBoolean(value, message = 'Desktop shared-project delete result must be a boolean') {
	if (typeof value !== 'boolean') throw new TypeError(message);
	return value;
}

export function binary(value) {
	if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
	if (ArrayBuffer.isView(value))
		return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
	throw new TypeError('Expected binary data');
}

export function subscribePreloadEvent(ipcRenderer, channel, listener, sanitize) {
	if (typeof listener !== 'function') throw new TypeError('Event listener must be a function');
	const handler = (_event, value) => listener(sanitize(value));
	ipcRenderer.on(channel, handler);
	return () => ipcRenderer.removeListener(channel, handler);
}

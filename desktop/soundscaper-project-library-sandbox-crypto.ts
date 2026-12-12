/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

type HashInput = string | ArrayBuffer | ArrayBufferView

/** Browser-safe seam for the narrow Node createHash usage in the dedicated preload. */
export function createHash(algorithm: string): Readonly<{
	update(value: HashInput): ReturnType<typeof createHash>
	digest(encoding: 'hex'): string
}> {
	if (algorithm !== 'sha256') throw new TypeError('The sandbox preload supports only SHA-256')
	const state = sha256.create()
	let finalized = false
	const hash = {
		update(value: HashInput) {
			if (finalized) throw new Error('The sandbox SHA-256 hash is already finalized')
			state.update(bytes(value))
			return hash
		},
		digest(encoding: 'hex') {
			if (encoding !== 'hex') {
				throw new TypeError('The sandbox preload supports only hexadecimal digests')
			}
			if (finalized) throw new Error('The sandbox SHA-256 hash is already finalized')
			finalized = true
			return bytesToHex(state.digest())
		},
	}
	return hash
}

function bytes(value: HashInput): Uint8Array {
	if (typeof value === 'string') return new TextEncoder().encode(value)
	if (value instanceof ArrayBuffer) return new Uint8Array(value)
	if (ArrayBuffer.isView(value)) {
		const { buffer, byteOffset, byteLength } = value
		const view = new Uint8Array(buffer, byteOffset, byteLength)
		// The hash consumes ordinary buffers synchronously and shared buffers need a private snapshot.
		return buffer instanceof ArrayBuffer ? view : Uint8Array.from(view)
	}
	throw new TypeError('The sandbox SHA-256 input is invalid')
}

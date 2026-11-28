/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import test from 'node:test';

import {
	NATIVE_REALTIME_CLOSE_REASONS,
	NATIVE_REALTIME_MAX_QUEUE_PACKETS,
	NATIVE_REALTIME_PACKET_FRAMES,
	NATIVE_REALTIME_PROTOCOL_VERSION,
	NATIVE_REALTIME_REPLAY_POLICY,
	NativeRealtimeProtocolError,
	transferListForNativeRealtimeChannels,
	validateNativeRealtimeMessage,
	type NativeRealtimeErrorCode,
} from '../src/common/editor/native-realtime-protocol.ts';

const FRAMES = 8;
const CHANNELS = 2;

type Wire = Record<string, unknown>;

function hasCode(code: NativeRealtimeErrorCode): (error: unknown) => boolean {
	return (error: unknown) => error instanceof NativeRealtimeProtocolError && error.code === code;
}

function openWire(overrides: Wire = {}): Wire {
	return {
		protocolVersion: NATIVE_REALTIME_PROTOCOL_VERSION, kind: 'open', generation: 1, startFrame: 0,
		channelCount: CHANNELS, frameCount: FRAMES, queueCapacity: 4, ...overrides,
	};
}

function audioWire(overrides: Wire = {}): Wire {
	return {
		protocolVersion: NATIVE_REALTIME_PROTOCOL_VERSION, kind: 'audio', generation: 1, packetId: 0,
		sequence: 0, startFrame: 0, frameCount: FRAMES,
		channels: [new Float32Array(FRAMES), new Float32Array(FRAMES)], ...overrides,
	};
}

function returnWire(overrides: Wire = {}): Wire {
	return {
		protocolVersion: NATIVE_REALTIME_PROTOCOL_VERSION, kind: 'return', generation: 1, packetId: 0, sequence: 0,
		channels: [new Float32Array(FRAMES), new Float32Array(FRAMES)], ...overrides,
	};
}

/** Two planar views over one buffer, as a native helper would pack them. */
function packedChannels(firstFrame: number, secondFrame: number): Float32Array[] {
	const packed = new Float32Array(FRAMES);
	return [packed.subarray(firstFrame, firstFrame + 4), packed.subarray(secondFrame, secondFrame + 4)];
}

test('the protocol pins its version, packet vocabulary and close reasons', () => {
	assert.equal(NATIVE_REALTIME_PROTOCOL_VERSION, 1);
	assert.equal(NATIVE_REALTIME_PACKET_FRAMES, 1_024);
	assert.equal(NATIVE_REALTIME_MAX_QUEUE_PACKETS, 64);
	assert.deepEqual([...NATIVE_REALTIME_CLOSE_REASONS], [
		'completed', 'cancelled', 'underrun', 'non-contiguous',
		'queue-overflow', 'pool-leak', 'peer-loss', 'protocol-violation',
	]);
	// Offline work retries from the plan; real-time work must never replay.
	assert.equal(NATIVE_REALTIME_REPLAY_POLICY.realtime, 'never');
	assert.equal(NATIVE_REALTIME_REPLAY_POLICY.offline, 'retry-from-canonical-plan');
});

test('the closed schema rejects every malformed wire message', () => {
	const accessor: Wire = audioWire();
	Object.defineProperty(accessor, 'sequence', { get: () => 0, enumerable: true, configurable: true });
	const missing: Wire = audioWire();
	delete missing.sequence;
	const symbolKeyed: Wire = audioWire();
	Object.defineProperty(symbolKeyed, Symbol('extra'), { value: 1, enumerable: true });

	const cases: readonly (readonly [string, unknown, NativeRealtimeErrorCode])[] = [
		['not an object', 'audio', 'INVALID_FIELD'],
		['null', null, 'INVALID_FIELD'],
		['array', [], 'INVALID_FIELD'],
		['class instance', new (class Message { protocolVersion = 1 })(), 'INVALID_FIELD'],
		['wrong protocol version', audioWire({ protocolVersion: 2 }), 'PROTOCOL_VERSION'],
		['missing protocol version', { kind: 'audio' }, 'INVALID_FIELD'],
		['unknown kind', audioWire({ kind: 'video' }), 'UNKNOWN_KIND'],
		['unknown key', { ...audioWire(), sampleRate: 48_000 }, 'UNKNOWN_KEY'],
		['symbol key', symbolKeyed, 'UNKNOWN_KEY'],
		['missing field', missing, 'INVALID_FIELD'],
		['accessor field', accessor, 'INVALID_FIELD'],
		['non-finite number', audioWire({ startFrame: Number.NaN }), 'INVALID_FIELD'],
		['infinite number', audioWire({ generation: Number.POSITIVE_INFINITY }), 'INVALID_FIELD'],
		['fractional frame', audioWire({ startFrame: 1.5 }), 'INVALID_FIELD'],
		['negative packet id', audioWire({ packetId: -1 }), 'INVALID_FIELD'],
		['out-of-range generation', audioWire({ generation: 0x1_0000_0000 }), 'INVALID_FIELD'],
		['numeric string', audioWire({ frameCount: '8' }), 'INVALID_FIELD'],
		['zero frame count', audioWire({ frameCount: 0 }), 'INVALID_FIELD'],
		['channels not an array', audioWire({ channels: new Float32Array(FRAMES) }), 'INVALID_FIELD'],
		['channels empty', audioWire({ channels: [] }), 'INVALID_FIELD'],
		['channel not planar float', audioWire({ channels: [new Float64Array(FRAMES), new Float32Array(FRAMES)] }), 'INVALID_FIELD'],
		['channel length mismatch', audioWire({ channels: [new Float32Array(FRAMES), new Float32Array(2)] }), 'INVALID_FIELD'],
		['too many channels', audioWire({ channels: Array.from({ length: 33 }, () => new Float32Array(FRAMES)), frameCount: FRAMES }), 'INVALID_FIELD'],
		['aliased channels', audioWire({ channels: (() => { const plane = new Float32Array(FRAMES); return [plane, plane]; })() }), 'INVALID_FIELD'],
		['overlapping channels', audioWire({ channels: packedChannels(0, 0), frameCount: 4 }), 'INVALID_FIELD'],
		['return with unreadable channels', returnWire({ channels: ['left', 'right'] }), 'INVALID_FIELD'],
		['unknown close reason', { protocolVersion: 1, kind: 'close', generation: 1, reason: 'bored' }, 'INVALID_FIELD'],
		['oversize control string', audioWire({ kind: 'x'.repeat(30_000) }), 'PAYLOAD_TOO_LARGE'],
		['control key explosion', Object.fromEntries(Array.from({ length: 9_000 }, (_unused, index) => [`k${index}`, index])), 'PAYLOAD_TOO_LARGE'],
	];

	for (const [label, message, code] of cases) {
		assert.throws(() => validateNativeRealtimeMessage(message), hasCode(code), label);
	}
});

test('the schema accepts exact open, audio, return and close packets', () => {
	const close = { protocolVersion: NATIVE_REALTIME_PROTOCOL_VERSION, kind: 'close', generation: 1, reason: 'completed' };
	assert.deepEqual(validateNativeRealtimeMessage(openWire()), openWire());
	const audio = audioWire();
	assert.deepEqual(validateNativeRealtimeMessage(audio), audio);
	assert.deepEqual(validateNativeRealtimeMessage(validateNativeRealtimeMessage(audio)), audio);
	assert.deepEqual(validateNativeRealtimeMessage(returnWire()), returnWire());
	assert.deepEqual(validateNativeRealtimeMessage(close), close);
});

test('non-overlapping planar views use one transferred buffer and retain exact samples', () => {
	const channels = packedChannels(0, 4);
	const source = channels[0];
	assert.ok(source);
	source.set([1, 2, 3, 4]);
	const audio = validateNativeRealtimeMessage(audioWire({ channels, frameCount: 4 }));
	assert.equal(audio.kind, 'audio');
	const transfer = transferListForNativeRealtimeChannels(audio.channels);
	assert.deepEqual(transfer, [source.buffer]);
	const received = structuredClone(audio, { transfer: [...transfer] });
	assert.equal(source.byteLength, 0);
	assert.deepEqual(validateNativeRealtimeMessage(received), received);
	assert.deepEqual(received.channels, [Float32Array.of(1, 2, 3, 4), new Float32Array(4)]);
});

test('shared memory is refused at the schema boundary', () => {
	const shared = new SharedArrayBuffer(FRAMES * Float32Array.BYTES_PER_ELEMENT);
	const channels = [new Float32Array(shared), new Float32Array(FRAMES)];
	assert.throws(() => validateNativeRealtimeMessage(audioWire({ channels })), hasCode('SHARED_MEMORY_FORBIDDEN'));
	assert.throws(() => transferListForNativeRealtimeChannels(channels), hasCode('SHARED_MEMORY_FORBIDDEN'));
});

test('the retired packet-pool prototype is absent', async () => {
	await assert.rejects(access(new URL('../src/common/editor/native-realtime-transport.ts', import.meta.url)), { code: 'ENOENT' });
});

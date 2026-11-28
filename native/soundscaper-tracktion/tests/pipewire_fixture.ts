/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';

export function removePipeWireFixtureSource(name: 'tracktion.test.microphone' | 'tracktion.test.recovery-microphone' = 'tracktion.test.microphone'): void {
	removeFixtureNode(name);
}

export function restorePipeWireFixtureSource(): void {
	execFileSync('pw-cli', ['create-node', 'adapter', `{
		factory.name = audiotestsrc
		node.name = tracktion.test.microphone
		media.class = Audio/Source
		audio.channels = 2
		audio.position = [ FL FR ]
		adapter.auto-port-config = { mode = dsp monitor = false position = preserve }
		object.linger = true
	}`]);
}

const fixtureSink = 'tracktion.test.speakers';

export function removePipeWireFixtureSink(): void {
	removeFixtureNode(fixtureSink);
}

export function restorePipeWireFixtureSink(): void {
	execFileSync('pw-cli', ['create-node', 'adapter', `{
		factory.name = support.null-audio-sink
		node.name = ${fixtureSink}
		media.class = Audio/Sink
		audio.channels = 2
		audio.position = [ FL FR ]
		adapter.auto-port-config = { mode = dsp monitor = true position = preserve }
		object.linger = true
	}`]);
}

function removeFixtureNode(name: string): void {
	const graph = JSON.parse(execFileSync('pw-dump', { encoding: 'utf8' })) as readonly {
		id: number;
		type: string;
		info?: { props?: Record<string, unknown> };
	}[];
	const node = graph.find(({ type, info }) => type === 'PipeWire:Interface:Node'
		&& info?.props?.['node.name'] === name);
	assert.ok(node && Number.isSafeInteger(node.id), `the private PipeWire fixture has ${name}`);
	execFileSync('pw-cli', ['destroy', String(node.id)]);
}

export function monitorPipeWireOutput(left = 0.125, right = -0.0625): {
	frameCount: () => number; receivedFrames: () => number; close: () => Promise<void>;
} {
	const monitor = spawn('pw-record', ['--target', 'tracktion.test.speakers', '--properties', '{"stream.capture.sink":true}',
		'--rate', '48000', '--channels', '2', '--format', 'f32', '--latency', '256', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
	const closed = new Promise<void>((resolve) => { monitor.once('close', () => resolve()); });
	let frames = 0;
	let received = 0;
	let partial: Buffer = Buffer.alloc(0);
	monitor.stdout.on('data', (samples: Buffer) => {
		const data = partial.length ? Buffer.concat([partial, samples]) : samples;
		const completeBytes = data.length - data.length % 8;
		received += completeBytes / 8;
		for (let offset = 0; offset < completeBytes; offset += 8)
			if (Math.abs(data.readFloatLE(offset) - left) < 0.002 && Math.abs(data.readFloatLE(offset + 4) - right) < 0.002)
				frames += 1;
		partial = data.subarray(completeBytes);
	});
	return { frameCount: () => frames, receivedFrames: () => received, close: async () => { monitor.kill('SIGTERM'); await closed; } };
}

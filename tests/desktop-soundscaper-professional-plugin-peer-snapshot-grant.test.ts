/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import type { NativeChildIsolationArtifactDescriptor } from '../desktop/native-child-isolation-launcher.ts';
import { createNativePluginProcessLauncher } from '../desktop/native-plugin-process-launcher.ts';
import {
	createSoundscaperProfessionalPluginPeer,
	type ProfessionalPluginPeerLauncher,
	type ProfessionalPluginPeerContext,
} from '../desktop/soundscaper-professional-plugin-peer.ts';
import { BinaryWriter } from '../desktop/soundscaper-professional-plugin-peer-codec.ts';
import { deferred } from './helpers/async-test-control.ts';

test('the professional peer grants only its immutable snapshot file', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-peer-snapshot-grant-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const candidatePath = join(root, 'fixture.clap');
	await writeFile(candidatePath, 'authenticated fixture');
	const [candidate, metadata] = await Promise.all([
		descriptor(candidatePath), stat(candidatePath),
	]);
	let request: Parameters<ProfessionalPluginPeerLauncher['launch']>[0] | undefined;
	const plugin = createSoundscaperProfessionalPluginPeer({
		launcher: {
			launch: async (value) => {
				request = value;
				throw new Error('captured snapshot launch');
			},
		},
		peerExecutable: candidate,
		runtimeReadExecute: [],
		pluginFormats: ['clap'],
	});
	await assert.rejects(plugin.inspectPluginCandidate(candidatePath, 'clap', contextFor(candidate, metadata)), /captured snapshot launch/u);
	assert.ok(request);
	assert.equal(request.readExecute.length, 1);
	const fileGrant = request.readExecute.find(({ kind }) => kind === 'file');
	const directoryGrant = request.readExecute.find(({ kind }) => kind === 'directory');
	assert.ok(fileGrant);
	assert.equal(directoryGrant, undefined);
	assert.notEqual(fileGrant.path, dirname(fileGrant.path));
	await assert.rejects(stat(fileGrant.path), { code: 'ENOENT' },
		'failed launch disposes its reviewed snapshot');
});

test('a professional launch failure keeps both the launch cause and snapshot cleanup failure', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-peer-snapshot-cleanup-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const candidatePath = join(root, 'fixture.clap');
	await writeFile(candidatePath, 'authenticated fixture');
	const candidate = await descriptor(candidatePath);
	const launchFailure = new Error('plugin peer launch failed');
	const cleanupFailure = new Error('plugin snapshot cleanup failed');
	const plugin = createSoundscaperProfessionalPluginPeer({
		launcher: { launch: () => Promise.reject(launchFailure) },
		peerExecutable: candidate,
		runtimeReadExecute: [],
		pluginFormats: ['clap'],
		prepareCandidate: () => Promise.resolve({
			path: candidate.path, identity: candidate.identity, dispose: () => Promise.reject(cleanupFailure),
		}),
	});
	await assert.rejects(plugin.inspectPluginCandidate(candidatePath, 'clap', contextFor(candidate, await stat(candidatePath))),
		(error: unknown) => error instanceof AggregateError && error.errors[0] === launchFailure && error.errors[1] === cleanupFailure);
});

for (const refused of [true, false]) {
	test(refused ? 'a refused native plug-in close terminates its retained process and snapshot'
		: 'a valid native plug-in close lets its process exit without termination', { timeout: 10_000 }, async context => {
		const root = await mkdtemp(join(tmpdir(), 'soundscaper-peer-close-'));
		context.after(() => rm(root, { recursive: true, force: true }));
		const candidatePath = join(root, 'fixture.clap');
		const profilePath = join(root, 'profile.json');
		await writeFile(candidatePath, 'authenticated plug-in fixture');
		await writeFile(profilePath, JSON.stringify({ trustedPluginProcesses: 'user-access-job-v2' }));
		const [candidate, profile] = await Promise.all([descriptor(candidatePath), descriptor(profilePath)]);
		const beforeCompletion = deferred<void>();
		const signals: (NodeJS.Signals | undefined)[] = [];
		const owned: { child?: ChildProcess; grantedPath?: string } = {};
		const native = createNativePluginProcessLauncher({
			target: 'win-x64', peerExecutable: candidate, runtimeTarget: () => 'win-x64',
			artifacts: { launcher: candidate, sandboxProfile: profile, brokerPolicy: candidate },
			spawn: () => {
				owned.child = spawn(process.execPath, ['-e', CLOSING_PEER, ...closingPeerFrames(refused)], {
					stdio: ['pipe', 'pipe', 'pipe', 'pipe'], windowsHide: true,
				});
				return owned.child;
			},
		});
		context.after(() => { owned.child?.kill('SIGKILL'); });
		const peer = createSoundscaperProfessionalPluginPeer({
			launcher: { launch: async request => {
				const path = request.readExecute[0]?.path;
				if (path !== undefined) owned.grantedPath = path;
				const launch = await native.launch(request);
				return {
					...launch,
					get completion() { beforeCompletion.resolve(); return launch.completion; },
					kill(signal?: NodeJS.Signals) { signals.push(signal); return launch.kill(signal); },
				};
			} },
			peerExecutable: candidate, runtimeReadExecute: [], pluginFormats: ['clap'],
		});
		const instance = await peer.openPluginInstance(candidate.path, 48_000, 32, 'clap', 'test.effect',
			contextFor(candidate, await stat(candidate.path)));
		if (!refused) await context.test('normal Process replies only need the enclosed payload view', async child => {
			const frames = 32;
			const plane = (values: Uint32Array) => new Float32Array(values.buffer, 4, frames);
			const input = [Uint32Array.from({ length: frames + 2 }, (_, index) => index % 2 ? 0x80000000 : 1),
				Uint32Array.from({ length: frames + 2 }, (_, index) => index % 2 ? 0xbe800000 : 0x3f000000)];
			const output = input.map(() => Uint32Array.from({ length: frames + 2 }, () => 0x55));
			const subarray = Buffer.prototype.subarray;
			let replyViews = 0;
			const views = child.mock.method(Buffer.prototype, 'subarray', function (this: Buffer, start?: number, end?: number) {
				if (new Error().stack?.includes('BinaryReader')) replyViews++;
				return subarray.call(this, start, end);
			});
			try {
				for (let block = 0; block < 32; block++) {
					assert.equal(await peer.processPluginBlock(instance, frames, input.map(plane), output.map(plane)), frames);
				}
			} finally { views.mock.restore(); }
			assert.deepEqual(output, input.map(pcm => Uint32Array.of(0x55, ...pcm.subarray(1, -1), 0x55)));
			assert.equal(replyViews, 32);
		});
		if (!refused) await context.test('parameter enumeration decodes exact text from the enclosed payload', async child => {
			const subarray = Buffer.prototype.subarray;
			let replyViews = 0;
			const views = child.mock.method(Buffer.prototype, 'subarray', function (this: Buffer, start?: number, end?: number) {
				if (new Error().stack?.includes('BinaryReader')) replyViews++;
				return subarray.call(this, start, end);
			});
			try { assert.deepEqual(await peer.describePluginParameters(instance), PARAMETERS); }
			finally { views.mock.restore(); }
			assert.equal(replyViews, 1, 'only the complete parameter payload needs a subview');
			await assert.rejects(peer.describePluginParameters(instance), /oversized blob/u);
			await assert.rejects(peer.describePluginParameters(instance), /invalid text/u);
			assert.deepEqual(await peer.describePluginParameters(instance), PARAMETERS);
		});
		const { grantedPath } = owned;
		assert.ok(grantedPath);
		assert.notEqual(grantedPath, candidate.path);
		assert.equal(await readFile(grantedPath, 'utf8'), 'authenticated plug-in fixture');
		const closing = peer.closePluginInstance(instance);
		const outcome = refused ? assert.rejects(closing, (error: unknown) => {
			assert.ok(error instanceof AggregateError);
			const [reply, exit]: unknown[] = error.errors;
			assert.ok(reply instanceof Error && exit instanceof Error);
			assert.equal(reply.message, 'Fixture close was refused.');
			assert.match(exit.message, /close-acknowledged=false/u);
			assert.equal(error.cause, reply);
			return true;
		}) : closing.then(value => { assert.equal(value, true); });
		try {
			await Promise.race([beforeCompletion.promise, outcome]);
			assert.deepEqual(signals, refused ? ['SIGKILL'] : []);
			await outcome;
			await assert.rejects(stat(grantedPath), { code: 'ENOENT' });
			assert.equal(await readFile(candidate.path, 'utf8'), 'authenticated plug-in fixture');
		} finally {
			owned.child?.kill('SIGKILL');
			await closing.catch(() => undefined);
		}
	});
}

const CLOSING_PEER = `
const { closeSync, writeSync } = require('node:fs');
const [opened, closed, refused, ...parameterReplies] = process.argv.slice(1);
writeSync(3, 'M5_NATIVE_PLUGIN_PROCESS_SUPERVISED_V1\\n');
closeSync(3);
let pending = Buffer.alloc(0);
let parameterReply = 0;
process.stdin.on('data', chunk => {
	pending = Buffer.concat([pending, chunk]);
	while (pending.length >= 8 && pending.length >= 8 + pending.readUInt32LE(4)) {
		const length = pending.readUInt32LE(4);
		const operation = pending[9];
		const body = pending.subarray(8, 8 + length);
		pending = pending.subarray(8 + length);
		if (operation === 2) process.stdout.write(Buffer.from(opened, 'hex'));
		if (operation === 3) {
			const frames = body.readUInt32LE(2);
			const channels = body.readUInt32LE(6);
			const pcmBytes = frames * channels * 4;
			if (frames !== 32 || channels !== 2 || length !== 14 + pcmBytes || body.readUInt32LE(10 + pcmBytes) !== 2) process.exit(3);
			const reply = Buffer.alloc(26 + pcmBytes);
			reply.write('M5F2');
			reply.writeUInt32LE(18 + pcmBytes, 4);
			reply[8] = 2;
			reply[9] = 3;
			reply.writeUInt32LE(8 + pcmBytes, 14);
			reply.writeUInt32LE(2, 22);
			body.copy(reply, 26, 10, 10 + pcmBytes);
			process.stdout.write(reply);
		}
		if (operation === 7) {
			process.stdout.write(Buffer.from(closed, 'hex'), () => { if (refused === 'false') process.exit(0); });
		}
		if (operation === 10) {
			process.stdout.write(Buffer.from(parameterReplies[parameterReply++ % parameterReplies.length], 'hex'));
		}
	}
});`;

function closingPeerFrames(refused: boolean): readonly string[] {
	const description = new BinaryWriter();
	for (const field of ['clap', 'test.effect', 'Test effect', 'Fixture', '1']) description.text(field);
	for (const field of [2, 2, 0, 0]) description.unsigned32(field);
	const opened = new BinaryWriter();
	opened.byte(2); opened.byte(2); opened.unsigned32(0); opened.blob(description.value());
	const closed = new BinaryWriter();
	closed.byte(2); closed.byte(7); closed.unsigned32(refused ? 9 : 0);
	if (refused) closed.text('Fixture close was refused.');
	else closed.blob(new Uint8Array());
	return [nativeFrameHex(opened.value()), nativeFrameHex(closed.value()), String(refused),
		parameterFrame(PARAMETERS), parameterFrame([{ ...PARAMETERS[0]!, name: `${'🎚'.repeat(128)}x` }]),
		parameterFrame([{ ...PARAMETERS[0]!, label: 'dB\u0000' }])];
}

const PARAMETERS = Array.from({ length: 96 }, (_, index) => ({
	index, id: `effect-control-${String(index)}`,
	name: index === 0 ? '🎚'.repeat(128) : `音形 ${String(index)} · Égalisation`,
	label: index % 2 === 0 ? '' : 'Δ dB', defaultValue: index / 128, minimumValue: 0, maximumValue: 1, flags: index % 16,
}));

function parameterFrame(parameters: readonly (typeof PARAMETERS)[number][]): string {
	const body = new BinaryWriter();
	body.unsigned32(parameters.length);
	for (const parameter of parameters) {
		body.text(parameter.id); body.text(parameter.name); body.blob(Buffer.from(parameter.label, 'utf8'));
		body.number(parameter.defaultValue); body.number(parameter.minimumValue); body.number(parameter.maximumValue);
		body.unsigned32(parameter.flags);
	}
	const envelope = new BinaryWriter();
	envelope.byte(2); envelope.byte(10); envelope.unsigned32(0); envelope.blob(body.value());
	return nativeFrameHex(envelope.value());
}

function nativeFrameHex(body: Uint8Array): string {
	const header = Buffer.alloc(8);
	header.write('M5F2');
	header.writeUInt32LE(body.byteLength, 4);
	return Buffer.concat([header, body]).toString('hex');
}

function contextFor(candidate: NativeChildIsolationArtifactDescriptor, metadata: { dev: number; ino: number }): ProfessionalPluginPeerContext {
	return Object.freeze({
		identity: Object.freeze({ dev: Number(metadata.dev), ino: Number(metadata.ino) }),
		byteLength: candidate.byteLength,
		sha256: candidate.sha256,
		resourcePolicy: Object.freeze({
			maximumInputBytes: candidate.byteLength,
			maximumJobDurationMs: 5_000,
			maximumRssBytes: 128 * 1024 ** 2,
			allowNetwork: false,
			allowChildProcesses: false,
			allowOutputFiles: false,
		}),
	});
}

async function descriptor(path: string): Promise<NativeChildIsolationArtifactDescriptor> {
	const [bytes, metadata] = await Promise.all([readFile(path), stat(path)]);
	return Object.freeze({
		path: await realpath(path), byteLength: bytes.byteLength,
		sha256: createHash('sha256').update(bytes).digest('hex'),
		identity: Object.freeze({ dev: Number(metadata.dev), ino: Number(metadata.ino) }),
	});
}

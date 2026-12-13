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
const [opened, closed, refused] = process.argv.slice(1);
writeSync(3, 'M5_NATIVE_PLUGIN_PROCESS_SUPERVISED_V1\\n');
closeSync(3);
let pending = Buffer.alloc(0);
process.stdin.on('data', chunk => {
	pending = Buffer.concat([pending, chunk]);
	while (pending.length >= 8 && pending.length >= 8 + pending.readUInt32LE(4)) {
		const length = pending.readUInt32LE(4);
		const operation = pending[9];
		pending = pending.subarray(8 + length);
		if (operation === 2) process.stdout.write(Buffer.from(opened, 'hex'));
		if (operation === 7) {
			process.stdout.write(Buffer.from(closed, 'hex'), () => { if (refused === 'false') process.exit(0); });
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
	return [nativeFrameHex(opened.value()), nativeFrameHex(closed.value()), String(refused)];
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

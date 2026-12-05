/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createDesktopLinkedOriginalAccess } from '../src/common/editor/desktop-linked-original-port.ts';
import { createAudioEditorFileService } from '../src/common/editor/file-service.js';

const LOCATOR_ID = 'a'.repeat(64);
const REVISION = 'b'.repeat(64);

test('file service exposes a kind-aware materialized linked-original port and preserves video compatibility', async () => {
	const calls: Array<readonly [string, unknown?]> = [];
	const bridge = bridgeFixture(calls);
	const service = createAudioEditorFileService({
		bridge,
		fetch: async (url: string) => new Response(url.includes('selected.wav') ? 'RIFF' : 'video', {
			headers: { 'Content-Length': url.includes('selected.wav') ? '4' : '5' },
		}),
	});

	assert.equal(service.linkedOriginalsAvailable, true);
	assert.equal(service.linkedAudioOriginalsAvailable, true);
	assert.ok(service.linkedOriginalPort);
	assert.ok(service.linkedVideoOriginalPort);
	const choice = await service.chooseLinkedAudioOriginal();
	assert.ok(choice);
	assert.equal(choice.name, 'selected.wav');
	assert.equal(choice.file.name, 'selected.wav');
	assert.equal(await choice.file.text(), 'RIFF');

	const audio = await service.linkedOriginalPort.load('audio', LOCATOR_ID, {
		expectedRevision: REVISION,
	});
	assert.ok(audio);
	assert.equal(audio.locatorRevision, REVISION);
	assert.equal(await audio.blob.text(), 'RIFF');
	const video = await service.linkedOriginalPort.load('video', LOCATOR_ID, {
		expectedRevision: REVISION,
	});
	assert.ok(video);
	assert.equal(await video.blob.text(), 'video');

	const references = [
		{ kind: 'audio' as const, locatorId: LOCATOR_ID, locatorRevision: REVISION },
		{ kind: 'video' as const, locatorId: 'c'.repeat(64), locatorRevision: 'd'.repeat(64) },
	];
	assert.equal(await service.linkedOriginalPort.reconcile(references), 2);
	assert.equal(await service.linkedOriginalPort.release(references[0]), true);
	assert.equal(await service.releaseLinkedAudioOriginal({
		locatorId: LOCATOR_ID, locatorRevision: REVISION,
	}), true);
	const legacyVideoReference = {
		locatorId: references[1].locatorId,
		locatorRevision: references[1].locatorRevision,
	};
	assert.equal(await service.linkedVideoOriginalPort.reconcile?.([legacyVideoReference]), 2);
	assert.equal(await service.linkedVideoOriginalPort.release(legacyVideoReference), true);

	assert.deepEqual(calls.filter(([method]) => method === 'loadLinkedAudioOriginal').map(([, value]) => value), [
		{ locatorId: LOCATOR_ID, expectedRevision: REVISION, range: false },
		{ locatorId: LOCATOR_ID, expectedRevision: REVISION, range: false },
	]);
	assert.deepEqual(calls.filter(([method]) => method === 'loadLinkedVideoOriginal').map(([, value]) => value), [[
		{ locatorId: LOCATOR_ID, expectedRevision: REVISION, playback: false },
	]].flat());
	assert.deepEqual(calls.filter(([method]) => method === 'reconcileLinkedOriginals').map(([, value]) => value), [
		references,
		[{ kind: 'video', ...legacyVideoReference }],
	]);
	assert.deepEqual(calls.filter(([method]) => method === 'releaseLinkedOriginal').map(([, value]) => value), [
		references[0], references[0], { kind: 'video', ...legacyVideoReference },
	]);
	assert.equal(calls.some(([method, value]) => method === 'loadLinkedAudioOriginal'
		&& Boolean((value as { playback?: unknown })?.playback)), false);
});

test('kind-aware port rejects open records and cleans a failed linked-audio choice through the shared inventory', async () => {
	const calls: Array<readonly [string, unknown?]> = [];
	const bridge = bridgeFixture(calls);
	bridge.chooseLinkedAudioOriginal = async () => ({
		...audioLocator(), name: '../private.wav', path: '/private/selected.wav',
	});
	const service = createAudioEditorFileService({ bridge, fetch: async () => new Response('RIFF') });

	await assert.rejects(service.chooseLinkedAudioOriginal(), /name|closed|unsupported/iu);
	assert.deepEqual(calls.filter(([method]) => method === 'releaseLinkedOriginal').at(-1)?.[1], {
		kind: 'audio', locatorId: LOCATOR_ID, locatorRevision: REVISION,
	});

});

test('kind-aware port admits exact classic AIFF locator choices and materialized descriptors', async () => {
	for (const extension of ['aif', 'aiff'] as const) {
		const calls: Array<readonly [string, unknown?]> = [];
		const bridge = bridgeFixture(calls);
		const name = `selected.${extension}`;
		bridge.chooseLinkedAudioOriginal = async () => ({
			...audioLocator(), name, mimeType: 'audio/aiff',
		});
		bridge.loadLinkedAudioOriginal = async (value: unknown) => {
			calls.push(['loadLinkedAudioOriginal', value]);
			return {
				locatorRevision: REVISION,
				descriptor: {
					...descriptor('audio'),
					url: `soundscaper-app://bundle/_desktop/read/materialized-v1/${'e'.repeat(64)}/${name}`,
					name,
					mimeType: 'audio/aiff',
				},
			};
		};
		const service = createAudioEditorFileService({
			bridge,
			fetch: async () => new Response('FORM', { headers: { 'Content-Length': '4' } }),
		});

		const choice = await service.chooseLinkedAudioOriginal();
		assert.ok(choice);
		assert.equal(choice.name, name);
		assert.equal(choice.mimeType, 'audio/aiff');
		assert.equal(choice.file.name, name);
		assert.equal(choice.file.type, 'audio/aiff');
		assert.equal(await choice.file.text(), 'FORM');
	}
});

test('kind-aware port rejects inexact AIFF MIME/name pairs and cleans their locators', async () => {
	for (const choice of [
		{ ...audioLocator(), name: 'selected.aiff', mimeType: 'audio/wav' },
		{ ...audioLocator(), name: 'selected.wav', mimeType: 'audio/aiff' },
	]) {
		const calls: Array<readonly [string, unknown?]> = [];
		const bridge = bridgeFixture(calls);
		bridge.chooseLinkedAudioOriginal = async () => choice;
		const service = createAudioEditorFileService({ bridge, fetch: async () => new Response('FORM') });

		await assert.rejects(service.chooseLinkedAudioOriginal(), /AIFF|MIME|name/iu);
		assert.deepEqual(calls.filter(([method]) => method === 'releaseLinkedOriginal').at(-1)?.[1], {
			kind: 'audio', locatorId: LOCATOR_ID, locatorRevision: REVISION,
		});
	}
});

test('malformed linked reads release their owned descriptor and report unconfirmed cleanup', async () => {
	for (const acknowledge of [true, false]) {
		const calls: Array<readonly [string, unknown?]> = [];
		const bridge = {
			...bridgeFixture(calls),
			async loadLinkedAudioOriginal() {
				return { locatorRevision: REVISION, descriptor: { ...descriptor('audio'), name: '../escaped.wav' } };
			},
			async releaseRead(id: unknown) {
				calls.push(['releaseRead', id]);
				return acknowledge ? true : 'invalid acknowledgement';
			},
		};
		const service = createAudioEditorFileService({ bridge, fetch: async () => assert.fail('Invalid descriptors must not open.') });
		assert.ok(service.linkedOriginalPort);
		await assert.rejects(service.linkedOriginalPort.load('audio', LOCATOR_ID, { expectedRevision: REVISION }), error => {
			if (acknowledge) return error instanceof TypeError && /name/u.test(error.message);
			assert.ok(error instanceof AggregateError);
			assert.match(String(error.errors[0]), /name/u);
			assert.match(String(error.errors[1]), /invalid result/u);
			return true;
		});
		assert.deepEqual(calls, [['releaseRead', descriptor('audio').id]]);
	}
});

test('a linked audio choice surfaces the validation and cleanup failures together', async () => {
	const calls: Array<readonly [string, unknown?]> = [];
	const bridge = {
		...bridgeFixture(calls),
		async chooseLinkedAudioOriginal() { return { ...audioLocator(), name: '../escaped.wav' }; },
		async releaseLinkedOriginal(reference: unknown) { calls.push(['releaseLinkedOriginal', reference]); return false; },
	};
	const service = createAudioEditorFileService({ bridge, fetch: async () => assert.fail('An invalid choice must not open.') });
	await assert.rejects(service.chooseLinkedAudioOriginal(), error => {
		assert.ok(error instanceof AggregateError);
		assert.strictEqual(error.cause, error.errors[0]);
		assert.match(String(error.errors[0]), /name/u);
		assert.match(String(error.errors[1]), /not acknowledged/u);
		return true;
	});
	assert.deepEqual(calls, [['releaseLinkedOriginal', { kind: 'audio', locatorId: LOCATOR_ID, locatorRevision: REVISION }]]);
});

test('video range access preserves the delegated revision and bounded read ownership', async () => {
	const calls: Array<readonly [string, unknown?]> = [];
	const access = createDesktopLinkedOriginalAccess({
		bridge: bridgeFixture(calls),
		fetch: async () => assert.fail('The selected video lease owns its native reads.'),
		videoPort: {
			async load() { return null; },
			async leasePlayback(locatorId, { expectedRevision }) {
				if (locatorId !== LOCATOR_ID) return null;
				assert.equal(expectedRevision, REVISION);
				return {
					locatorRevision: REVISION, byteLength: 4, mimeType: 'video/mp4',
					async readRange(request) { calls.push(['videoRange', request]); return Uint8Array.of(7, 8); },
					async release() { calls.push(['videoRelease']); },
				};
			},
		},
		async openReadDescriptor() { return new Blob(); },
	});
	const lease = await access.port?.leaseRange?.('video', LOCATOR_ID, { expectedRevision: REVISION });
	assert.ok(lease?.boundedReads);
	assert.equal(lease.locatorRevision, REVISION);
	assert.equal(lease.byteLength, 4);
	assert.deepEqual(await lease.readRange({ offset: 1, length: 2 }), Uint8Array.of(7, 8));
	await lease.release();
	assert.equal(await access.port?.leaseRange?.('video', 'c'.repeat(64), { expectedRevision: REVISION }), null);
	assert.deepEqual(calls, [['videoRange', { offset: 1, length: 2 }], ['videoRelease']]);
});

test('kind-aware port releases delegated video range ownership when cancellation wins the handoff', async () => {
	const controller = new AbortController();
	const reason = new Error('cancel delegated video range handoff');
	let releases = 0;
	const lease = Object.freeze({
		locatorRevision: REVISION,
		byteLength: 5,
		mimeType: 'video/mp4',
		async readRange() { return new Uint8Array(1); },
		async release() { releases += 1; },
	});
	const access = createDesktopLinkedOriginalAccess({
		bridge: {
			async loadLinkedAudioOriginal() { return null; },
			async reconcileLinkedOriginals() { return 0; },
			async releaseLinkedOriginal() { return true; },
			async releaseRead() { return true; },
		},
		fetch: async () => new Response(),
		videoPort: {
			async load() { return null; },
			leasePlayback() {
				const result = Promise.resolve(lease);
				controller.abort(reason);
				return result;
			},
		},
		async openReadDescriptor() { return new Blob(); },
	});

	await assert.rejects(
		Promise.resolve(access.port?.leaseRange?.('video', LOCATOR_ID, {
			expectedRevision: REVISION,
			signal: controller.signal,
		})),
		(error: unknown) => error === reason,
	);
	assert.equal(releases, 1);
});

function bridgeFixture(calls: Array<readonly [string, unknown?]>) {
	return {
		async chooseLinkedAudioOriginal() {
			calls.push(['chooseLinkedAudioOriginal']);
			return audioLocator();
		},
		async loadLinkedAudioOriginal(value: unknown) {
			calls.push(['loadLinkedAudioOriginal', value]);
			return { locatorRevision: REVISION, descriptor: descriptor('audio') };
		},
		async chooseLinkedVideoOriginal() { return null; },
		async loadLinkedVideoOriginal(value: unknown) {
			calls.push(['loadLinkedVideoOriginal', value]);
			return { locatorRevision: REVISION, descriptor: descriptor('video') };
		},
		async reconcileLinkedVideoOriginals() { return 0; },
		async releaseLinkedVideoOriginal() { return true; },
		async reconcileLinkedOriginals(value: unknown) {
			calls.push(['reconcileLinkedOriginals', value]);
			return 2;
		},
		async releaseLinkedOriginal(value: unknown) {
			calls.push(['releaseLinkedOriginal', value]);
			return true;
		},
		async releaseRead(value: unknown) { calls.push(['releaseRead', value]); return true; },
	};
}

function audioLocator() {
	return {
		locatorId: LOCATOR_ID, locatorRevision: REVISION, name: 'selected.wav',
		size: 4, mimeType: 'audio/wav', lastModified: 123,
	};
}

function descriptor(kind: 'audio' | 'video') {
	const id = (kind === 'audio' ? 'e' : 'f').repeat(64);
	const name = kind === 'audio' ? 'selected.wav' : 'selected.mp4';
	return {
		id,
		url: `soundscaper-app://bundle/_desktop/read/materialized-v1/${id}/${name}`,
		name,
		size: kind === 'audio' ? 4 : 5,
		mimeType: kind === 'audio' ? 'audio/wav' : 'video/mp4',
		readProfile: 'materialized-v1',
		lastModified: 123,
	};
}

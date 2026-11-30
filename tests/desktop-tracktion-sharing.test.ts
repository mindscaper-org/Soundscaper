/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { IPC } from '../desktop/constants.js';
import { registerTracktionSharing } from '../desktop/tracktion-sharing.ts';
import { resolveManagedPolicy } from '../desktop/managed-policy.ts';
import { resolveDesktopSharingAction, soundscaperSharingDesktopOrigin } from '../src/common/editor/desktop-sharing.ts';

const origin = 'soundscaper-tracktion-app://bundle';
const webOrigin = 'soundscaper-app://bundle';

test('the desktop sharing transport admits only the two Soundscaper editor origins', async () => {
	assert.equal(soundscaperSharingDesktopOrigin({ origin, protocol: 'soundscaper-tracktion-app:' }), origin);
	assert.equal(soundscaperSharingDesktopOrigin({ origin: webOrigin, protocol: 'soundscaper-app:' }), webOrigin);
	assert.equal(soundscaperSharingDesktopOrigin({ origin: 'null', protocol: 'soundscaper-tracktion-app:' }), origin);
	assert.equal(soundscaperSharingDesktopOrigin({ origin: 'soundscaper-tracktion-app://elsewhere', protocol: 'soundscaper-tracktion-app:' }), null);
	assert.equal(soundscaperSharingDesktopOrigin({ origin: 'https://soundscaper.org', protocol: 'https:' }), null);
	const scope = { soundscaperTracktionSharing: { openAudiocomLink: async (url: string) => url } };
	assert.equal(await resolveDesktopSharingAction(scope, 'openAudiocomLink')?.('https://audio.com/test'), 'https://audio.com/test');
	assert.equal(resolveDesktopSharingAction(scope, 'openFreesoundAuthorization'), null);
});

test('Tracktion sharing streams only the trusted provider routes and owns the account handoff in main', async () => {
	const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
	const calls: { url: string; headers: Headers; payload: string }[] = [];
	const opened: string[] = [];
	const owner = new AbortController();
	const sharing = registerTracktionSharing({
		origin, stateRoot: '/never-used', ownerSignal: () => owner.signal, platform: 'linux',
		safeStorage: { isEncryptionAvailable: () => false },
		shell: { openExternal: async url => { opened.push(url); } },
		handle: (channel, handler) => { handlers.set(channel, handler); },
		removeHandler: channel => { handlers.delete(channel); },
		fetch: async (url, init) => {
			calls.push({ url: String(url), headers: new Headers(init?.headers), payload: init?.body ? await new Response(init.body).text() : '' });
			return Response.json({ data: String(url).endsWith('/poll') ? { status: 'connected', sessionToken: 'a'.repeat(43) } : { connected: true } });
		},
	});
	assert.deepEqual([...handlers.keys()], [IPC.openFreesoundAuthorization, IPC.openAudiocomAuthorization, IPC.openAudiocomLink]);
	assert.equal(sharing.serve(new Request('https://outside.example/_desktop/freesound/api/freesound/oauth/session')), undefined);
	for (const provider of ['freesound', 'audiocom']) {
		const base = `${origin}/_desktop/${provider}/api/${provider}`;
		const poll = await sharing.serve(new Request(base + '/oauth/poll', {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"attemptId":"attempt","handoffToken":"handoff"}',
		}));
		assert.ok(poll);
		assert.deepEqual(await poll.json(), { data: { status: 'connected' } });
		const session = await sharing.serve(new Request(base + '/oauth/session', { headers: { Authorization: 'invalid' } }));
		assert.equal(session?.status, 200);
		const last = calls.at(-1)!;
		assert.equal(last.url, `https://soundscaper.org/api/${provider}/oauth/session`);
		assert.equal(last.headers.get('Origin'), webOrigin);
		assert.equal(last.headers.get('Authorization'), 'Bearer ' + 'a'.repeat(43));
	}
	const authorize = handlers.get(IPC.openFreesoundAuthorization)!;
	const valid = 'https://freesound.org/apiv2/oauth2/authorize/?client_id=x&response_type=code&state=y&redirect_uri=https%3A%2F%2Fsoundscaper.org%2Fapi%2Ffreesound%2Foauth%2Fcallback';
	assert.equal(await authorize(null, valid), true);
	await assert.rejects(async () => authorize(null, 'https://outside.example/'), /authorization URL/u);
	owner.abort();
	await assert.rejects(async () => authorize(null, valid), { name: 'AbortError' });
	assert.deepEqual(opened, [valid]);
	sharing.dispose();
	assert.equal(handlers.size, 0);
});

test('managed sharing policy denies a provider before initializing its transport', async () => {
	const sharing = registerTracktionSharing({
		origin, stateRoot: '/never-used', ownerSignal: () => new AbortController().signal, platform: 'linux',
		safeStorage: { isEncryptionAvailable: () => { throw new Error('blocked provider loaded'); } },
		shell: { openExternal: async () => { throw new Error('unexpected browser handoff'); } },
		handle() {}, removeHandler() {}, policy: resolveManagedPolicy({ machine: { FreesoundAllowed: 0 } }),
		fetch: async () => { throw new Error('unexpected network request'); },
	});
	const response = await sharing.serve(new Request(origin + '/_desktop/freesound/api/freesound/oauth/session'));
	assert.equal(response?.status, 403);
});

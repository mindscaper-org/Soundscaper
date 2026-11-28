/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';

import { createPendingProjectDelivery } from '../desktop/file-associations.js';
import { createTracktionPendingProjects } from '../desktop/tracktion-pending-projects.ts';

test('a replacement Tracktion document receives the unclaimed shell open after it subscribes', async () => {
	const projects = createTracktionPendingProjects();
	const firstOwner = {};
	let owner = firstOwner;
	const initialOffers = deferred();
	const returnedOffer = deferred();
	const delivered: { id: string; path: string; owner: object }[] = [];
	let offerNumber = 0;
	projects.openArguments(['First.sscape', 'Second.scape', 'Ignore.wav'], process.cwd());
	projects.attach(() => owner, (state) => createPendingProjectDelivery({
		...state,
		register: (path: string, activeOwner: object) => Promise.resolve({ id: `offer-${++offerNumber}`, path, owner: activeOwner }),
		send(offer: typeof delivered[number]) {
			delivered.push(offer);
			if (delivered.length === 2) initialOffers.resolve();
			if (delivered.length === 3) returnedOffer.resolve();
			return true;
		},
		release: () => Promise.resolve(true), reportError: assert.fail,
	}));
	await Promise.resolve();
	assert.equal(delivered.length, 0);
	projects.ready(owner);
	await initialOffers.promise;
	assert.equal(projects.claim('offer-1', firstOwner), true);
	owner = {};
	projects.retire(firstOwner);
	assert.equal(projects.claim('offer-2', firstOwner), false);
	await Promise.resolve();
	assert.equal(delivered.length, 2);
	projects.ready(owner);
	await returnedOffer.promise;
	assert.deepEqual(delivered, [
		{ id: 'offer-1', path: resolve('First.sscape'), owner: firstOwner },
		{ id: 'offer-2', path: resolve('Second.scape'), owner: firstOwner },
		{ id: 'offer-3', path: resolve('Second.scape'), owner },
	]);
	assert.equal(projects.claim('offer-3', firstOwner), false);
	assert.equal(projects.claim('offer-3', owner), true);
	projects.detach();
});

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((settle) => { resolve = settle; });
	return { promise, resolve };
}

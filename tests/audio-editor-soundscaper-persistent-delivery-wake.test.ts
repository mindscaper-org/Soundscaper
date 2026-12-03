/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createSoundscaperPersistentDeliveryWorker } from '../src/common/editor/controller/export/internal/delivery/soundscaper-persistent-delivery-worker.ts';

test('a wake during an old queue snapshot asks for a fresh snapshot', () => checkWakeDuringSnapshot(false));
test('project invalidation discards pending wakes tied to the old project', () => checkWakeDuringSnapshot(true));
test('a wake during a failed queue read still scans the latest queue', () => checkWakeDuringSnapshot(false, true));

async function checkWakeDuringSnapshot(invalidate: boolean, failSnapshot = false): Promise<void> {
	let signalListing!: () => void;
	let releaseSnapshot!: () => void;
	const listing = new Promise<void>(resolve => { signalListing = resolve; });
	const snapshot = new Promise<void>(resolve => { releaseSnapshot = resolve; });
	let listings = 0;
	const worker = createSoundscaperPersistentDeliveryWorker({
		bridge: {
			async list() {
				listings += 1;
				if (listings === 1) {
					signalListing();
					await snapshot;
					if (failSnapshot) throw new Error('Temporary queue read failure.');
				}
				return { entries: [], paused: false, nextCursor: null };
			},
		},
		workerTransport: { claimNext: async () => { throw new Error('Queue is empty.'); } },
		exportService: {
			persistentAudioDeliveryAvailable: () => true,
			whenPersistentAudioDeliveryAvailable: async () => undefined,
			derivePersistentAudioDeliveryPlan: async () => { throw new Error('Queue is empty.'); },
			executePersistentAudioDeliveryPlan: async () => { throw new Error('Queue is empty.'); },
		},
		currentProjectIdentity: () => ({ projectId: 'project', projectRevision: 7, projectSha256: 'a'.repeat(64) }),
		deliveryReport: () => null,
	});
	const checking = worker.wake();
	await listing;
	const enqueued = worker.wake();
	if (invalidate) await worker.projectChanged();
	releaseSnapshot();
	await Promise.all([checking, enqueued]);
	assert.equal(listings, invalidate ? 1 : 2);
	await worker.dispose();
}

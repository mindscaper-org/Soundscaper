/* SPDX-License-Identifier: AGPL-3.0-only */

import { extractProjectPaths, PendingProjectQueue } from './file-associations.js';

interface ProjectDeliveryState {
	readonly isReady: () => boolean;
	readonly currentOwner: () => object;
	readonly isOwnerCurrent: (owner: object) => boolean;
	readonly onOffer: (id: string, path: string, owner: object) => void;
}
type DeliverProject = (filePath: string) => Promise<boolean>;

export function createTracktionPendingProjects() {
	let deliver: DeliverProject | undefined;
	let readyOwner: object | undefined;
	const queue = new PendingProjectQueue((path: string) => deliver?.(path) ?? Promise.resolve(false));
	const dispatch = () => { void queue.dispatch().catch(console.error); };
	return {
		openArguments(argv: readonly string[], workingDirectory: string): void {
			for (const path of extractProjectPaths(argv, workingDirectory)) queue.enqueue(path);
			if (readyOwner) dispatch();
		},
		attach(ownerFor: () => object, createDelivery: (state: ProjectDeliveryState) => DeliverProject): void {
			deliver = createDelivery({
				isReady: () => readyOwner === ownerFor(), currentOwner: ownerFor,
				isOwnerCurrent: (owner: object) => owner === readyOwner && owner === ownerFor(),
				onOffer: (id: string, path: string, owner: object) => queue.trackOffer(id, path, owner),
			});
		},
		ready(owner: object): void {
			readyOwner = owner;
			dispatch();
		},
		claim(id: string, owner: object): boolean { return queue.claimOffer(id, owner); },
		retire(owner: object): void {
			if (readyOwner === owner) readyOwner = undefined;
			queue.requeueOffers(owner);
		},
		async afterRelease(release: Promise<boolean>): Promise<boolean> {
			const released = await release;
			if (released && readyOwner) dispatch();
			return released;
		},
		detach(): void {
			if (readyOwner) queue.requeueOffers(readyOwner);
			readyOwner = undefined;
			deliver = undefined;
		},
	};
}

export type TracktionPendingProjects = ReturnType<typeof createTracktionPendingProjects>;

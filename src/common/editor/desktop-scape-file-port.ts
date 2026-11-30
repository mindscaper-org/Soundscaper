/* SPDX-License-Identifier: AGPL-3.0-only */
import { desktopReadCapabilityIdFor } from './desktop-read-capability-registry.ts';

export interface ScapeFileReference {
	readonly id: string;
	readonly title: string;
}

interface ScapeFileBridge {
	recent(): Promise<readonly ScapeFileReference[]>;
	clear(): Promise<unknown>;
	remember(readId: string, recent: boolean): Promise<string>;
	open(id: string, edit: boolean): Promise<{ version: string; descriptor: unknown } | null>;
	version(id: string): Promise<string | null>;
}

export function createDesktopScapeFilePort(bridge: ScapeFileBridge | undefined) {
	const listeners = new Set<() => void>();
	const associationListeners = new Set<() => void>();
	const changed = (): void => { for (const listener of listeners) listener(); };
	const subscribe = (set: Set<() => void>, listener: () => void): (() => void) => {
		set.add(listener);
		return () => { set.delete(listener); };
	};
	return {
		changed() {
			changed();
			for (const listener of associationListeners) listener();
		},
		port: bridge ? Object.freeze({
			recent: () => bridge.recent(),
			clear: async () => { await bridge.clear(); changed(); },
			open: (id: string, edit = false) => bridge.open(id, edit),
			version: (id: string) => bridge.version(id),
			remember: async (input: unknown, recent = false) => {
				const readId = desktopReadCapabilityIdFor(input);
				if (!readId) return null;
				const id = await bridge.remember(readId, recent);
				if (recent) changed();
				return id;
			},
			subscribe: (listener: () => void) => subscribe(listeners, listener),
			subscribeAssociations: (listener: () => void) => subscribe(associationListeners, listener),
		}) : null,
	};
}
export type DesktopScapeFilePort = NonNullable<ReturnType<typeof createDesktopScapeFilePort>['port']>;

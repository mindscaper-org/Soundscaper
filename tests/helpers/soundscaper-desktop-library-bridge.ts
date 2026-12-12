/* SPDX-License-Identifier: AGPL-3.0-only */

import type { SoundscaperDesktopProjectLibraryMain } from '../../desktop/soundscaper-project-library-main.ts';

type SoundscaperSession = ReturnType<SoundscaperDesktopProjectLibraryMain['openSession']>;

export const LOST_REPLY = new Error('Desktop transport did not return a reply.');
type ReplyFault = 'before' | 'after' | Readonly<{ when: 'before' | 'after'; interleave(): Promise<void> }>;
export type ReplyFaults = Partial<Record<
	'readBodyChunk' | 'beginPublication' | 'finishPublication' | 'duplicateProject' | 'deleteProject', ReplyFault
>>;

export interface DesktopLibraryBridgeHooks {
	onFenceReply?: () => void;
}

export function soundscaperBridge(
	main: SoundscaperDesktopProjectLibraryMain,
	session: SoundscaperSession,
	handshake: Readonly<Record<string, unknown>>,
	faults: ReplyFaults,
	hooks: DesktopLibraryBridgeHooks = {},
): Readonly<Record<string, unknown>> {
	async function withReplyFault<T>(operation: keyof ReplyFaults, perform: () => Promise<T>): Promise<T> {
		const fault = faults[operation];
		delete faults[operation];
		const when = typeof fault === 'object' ? fault.when : fault;
		const loseReply = async () => {
			if (typeof fault === 'object') await fault.interleave();
			throw LOST_REPLY;
		};
		if (when === 'before') return await loseReply();
		const result = await perform();
		if (when === 'after') return await loseReply();
		return result;
	}

	return Object.freeze({
		connect: async () => handshake,
		handshakeState: () => 'admitted',
		listProjects: () => session.listProjects(),
		claimProjectWriteFence: (projectId: string) => session.claimProjectWriteFence(projectId),
		async checkProjectWriteFence(request: unknown) {
			const result = await session.checkProjectWriteFence(request);
			hooks.onFenceReply?.();
			return result;
		},
		readProjectBundle: (projectId: string) => session.readProjectBundle(projectId),
		readBodyChunk: (request: unknown) => withReplyFault('readBodyChunk', () => session.readBodyChunk(request)),
		beginPublication: (request: unknown) => withReplyFault('beginPublication', () => session.beginPublication(request)),
		writePublicationChunk: (request: unknown) => session.writePublicationChunk(request),
		finishPublication: (request: unknown) => withReplyFault('finishPublication', () => session.finishPublication(request)),
		abortPublication: (request: unknown) => session.abortPublication(request),
		deleteProject: (request: unknown) => withReplyFault('deleteProject', () => session.deleteProject(request)),
		duplicateProject: (request: unknown) => withReplyFault('duplicateProject', () => session.duplicateProject(request)),
		persistNativePluginState: async (bytes: Uint8Array) => main.persistNativePluginState(bytes),
		readNativePluginState: async (bodyId: string) => main.readNativePluginState(bodyId),
	});
}

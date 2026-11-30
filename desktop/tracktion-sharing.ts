/* SPDX-License-Identifier: AGPL-3.0-only */

import { join } from 'node:path';
import type { Shell } from 'electron';
import { SOUNDSCAPER_SHARING_ORIGIN } from '../src/common/editor/desktop-sharing.ts';
import { createDesktopAudiocomIntegration, AUDIOCOM_DESKTOP_PREFIX } from './audiocom-integration.ts';
import { IPC } from './constants.js';
import { createDesktopFreesoundIntegration, FREESOUND_DESKTOP_PREFIX } from './freesound-integration.js';
import { managedFetch } from './managed-network-policy.ts';
import type { ManagedPolicy } from './managed-policy.ts';
import type { TracktionIpcScope } from './tracktion-project-ipc.ts';

type ProviderProxy = (request: Request, url: URL) => Promise<Response>;
type ExternalHandler = (event: unknown, value: unknown) => Promise<boolean>;

interface TracktionSharingOptions {
	readonly origin: string;
	readonly stateRoot: string;
	readonly ownerSignal: () => AbortSignal;
	readonly policy?: ManagedPolicy;
	readonly safeStorage: Parameters<typeof createDesktopAudiocomIntegration>[0]["safeStorage"];
	readonly shell: Pick<Shell, 'openExternal'>;
	readonly platform: NodeJS.Platform;
	readonly handle: TracktionIpcScope['handle'];
	readonly removeHandler: (channel: string) => void;
	readonly fetch?: typeof fetch;
}

/** Reuse the desktop provider protocols with the Tracktion window's own document authority. */
export function registerTracktionSharing(options: TracktionSharingOptions) {
	const routes = new Map<string, ExternalHandler>();
	const common = {
		appOrigin: SOUNDSCAPER_SHARING_ORIGIN, apiOrigin: 'https://soundscaper.org',
		channels: IPC, productId: 'soundscaper', platform: options.platform,
		safeStorage: options.safeStorage, shell: options.shell,
		handle(channel: string, listener: ExternalHandler) { routes.set(channel, listener); },
	};
	const fetchImpl = options.fetch ?? fetch;
	const providers = [
		{
			prefix: FREESOUND_DESKTOP_PREFIX, feature: 'FreesoundAllowed',
			channels: [IPC.openFreesoundAuthorization],
			open: () => createDesktopFreesoundIntegration({
				...common, filePath: join(options.stateRoot, 'freesound-session.json'),
				fetchImpl: options.policy ? managedFetch(options.policy, 'FreesoundAllowed', fetchImpl) : fetchImpl,
			}),
		},
		{
			prefix: AUDIOCOM_DESKTOP_PREFIX, feature: 'AudiocomAllowed',
			channels: [IPC.openAudiocomAuthorization, IPC.openAudiocomLink],
			open: () => createDesktopAudiocomIntegration({
				...common, filePath: join(options.stateRoot, 'audiocom-session.json'),
				fetchImpl: options.policy ? managedFetch(options.policy, 'AudiocomAllowed', fetchImpl) : fetchImpl,
			}),
		},
	] as const;

	const initializers = providers.map(provider => {
		let pending: Promise<ProviderProxy | null> | undefined;
		const load = () => pending ??= provider.open().then(service => service.proxy as ProviderProxy | null, (error: unknown) => {
			pending = undefined;
			throw error;
		});
		for (const channel of provider.channels) options.handle(channel, async (event, value) => {
			const signal = options.ownerSignal();
			await load();
			signal.throwIfAborted();
			const listener = routes.get(channel);
			if (!listener) throw new Error('The external account action is unavailable.');
			return listener(event, value);
		});
		return { ...provider, load };
	});

	return {
		serve(request: Request): Promise<Response> | undefined {
			const url = new URL(request.url);
			if (url.host !== 'bundle' || `${url.protocol}//${url.host}` !== options.origin || url.username || url.password) return;
			const provider = initializers.find(value => url.pathname.startsWith(`${value.prefix}/`));
			if (!provider) return;
			if (options.policy && !options.policy.allows(provider.feature)) return Promise.resolve(new Response(null, { status: 403 }));
			return provider.load().then(async proxy => {
				request.signal.throwIfAborted();
				// The server permits the installed app origin. The isolated desktop
				// profile has a different local scheme for browser storage only.
				return proxy ? await proxy(request, new URL(url.pathname + url.search, SOUNDSCAPER_SHARING_ORIGIN))
					: new Response(null, { status: 404 });
			});
		},
		dispose() {
			for (const provider of providers) for (const channel of provider.channels) options.removeHandler(channel);
		},
	};
}

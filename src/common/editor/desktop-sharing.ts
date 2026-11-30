/* SPDX-License-Identifier: AGPL-3.0-only */

export const SOUNDSCAPER_SHARING_ORIGIN = 'soundscaper-app://bundle';

type DesktopSharingAction = 'openFreesoundAuthorization' | 'openAudiocomAuthorization' | 'openAudiocomLink';
type ExternalAction = (url: string) => Promise<unknown> | unknown;

export function soundscaperSharingDesktopOrigin(location?: Pick<Location, 'origin' | 'protocol'>): string | null {
	if (location?.protocol !== 'soundscaper-app:' && location?.protocol !== 'soundscaper-tracktion-app:') return null;
	const origin = `${location.protocol}//bundle`;
	return location.origin === origin || location.origin === 'null' ? origin : null;
}

export function resolveDesktopSharingAction(scope: unknown, action: DesktopSharingAction): ExternalAction | null {
	const root = rendererRecord(scope);
	const windowScope = rendererRecord(root?.window);
	for (const context of [root, windowScope]) {
		const bridge = rendererRecord(context?.soundscaperTracktionSharing)
			?? rendererRecord(rendererRecord(context?.soundscaperDesktop)?.v1);
		const method = bridge?.[action];
		if (typeof method === 'function') return (url: string): unknown => Reflect.apply(method, bridge, [url]);
	}
	return null;
}

function rendererRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { DEFAULT_SOUNDSCAPER_EDITOR_URL, soundscaperEditorUrl } from './soundscaper-editor-links.mjs';

export const onRequest = defineRouteMiddleware(({ locals }, next) => {
	const route = locals.starlightRoute;
	if (route.entry.data.template === 'splash' && !/(?:^|\/)404$/u.test(route.entry.id)) {
		route.hasSidebar = true;
	}
	const { hero } = route.entry.data;
	if (route.lang !== 'en' && hero?.actions?.some(({ link }) => link === DEFAULT_SOUNDSCAPER_EDITOR_URL)) {
		const href = soundscaperEditorUrl(route.lang);
		const actions = hero.actions.map((action) => (
			action.link === DEFAULT_SOUNDSCAPER_EDITOR_URL ? { ...action, link: href } : action
		));
		route.entry = { ...route.entry, data: { ...route.entry.data, hero: { ...hero, actions } } };
	}
	return next();
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import { defineRouteMiddleware } from '@astrojs/starlight/route-data';

export const onRequest = defineRouteMiddleware(({ locals }, next) => {
	const route = locals.starlightRoute;
	if (route.entry.data.template === 'splash' && !/(?:^|\/)404$/u.test(route.entry.id)) {
		route.hasSidebar = true;
	}
	return next();
});

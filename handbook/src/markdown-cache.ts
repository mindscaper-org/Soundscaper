/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';

export function watchHandbookMarkdownSources(processor: { options: object }, sources: readonly URL[]): AstroIntegration {
	const paths = sources.map(source => fileURLToPath(source));
	// Astro stores rendered HTML by Markdown content and serialized config. Plugin
	// functions do not contribute to that config digest, so include their sources.
	const handbookSourceDigest = createHash('sha256')
		.update(JSON.stringify(paths.map(path => readFileSync(path, 'utf8'))))
		.digest('hex');
	Object.assign(processor.options, { handbookSourceDigest });

	return {
		name: 'handbook-markdown-cache',
		hooks: {
			'astro:config:setup': ({ addWatchFile }) => { paths.forEach(path => addWatchFile(path)); },
			'astro:server:setup': ({ server }) => { server.watcher.add(paths); },
		},
	};
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { productModuleOwner } from './check-module-product-policy.ts';
import type { ModulePolicy } from './module-policy.ts';

interface ProductOutput {
	readonly type: string;
	readonly fileName: string;
	readonly modules?: Readonly<Record<string, unknown>>;
}

/** Covers all output chunks. Vite builds workers separately from the renderer. */
export function enforceProductBundleBoundaries(
	repositoryRoot: string,
	policy: ModulePolicy,
	product: string,
	approvals: readonly string[],
	target: 'renderer' | 'worker',
) {
	const root = repositoryRoot.replaceAll('\\', '/').replace(/\/$/u, '') + '/';
	const approved = new Set(approvals);
	return {
		name: 'kw-enforce-product-bundle-boundaries',
		apply: 'build' as const,
		generateBundle: {
			order: 'post' as const,
			handler(_options: unknown, bundle: Readonly<Record<string, ProductOutput>>): void {
				for (const output of Object.values(bundle)) {
					if (output.type !== 'chunk') continue;
					for (const id of Object.keys(output.modules ?? {})) {
						const moduleId = id.replaceAll('\\', '/').replace(/^\0/u, '').split(/[?#]/u, 1)[0]!;
						if (!moduleId.startsWith(root)) continue;
						const path = moduleId.slice(root.length);
						const owner = productModuleOwner(policy, path);
						if (owner !== undefined && owner !== product && !approved.has(path)) {
							throw new Error(`${product} ${target} chunk ${output.fileName} contains unapproved peer module ${path}.`);
						}
					}
				}
			},
		},
	};
}

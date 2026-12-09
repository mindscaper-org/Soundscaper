/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFileSync } from 'node:fs';
import { PRODUCT_IDS } from '../../src/common/product-identities.js';
import { normalizeModulePath, ownerOfModulePath, type ModulePolicy } from './module-policy.ts';

export type ProductImportApproval = readonly [importer: string, target: string];
export type RendererPlatform = 'browser' | 'desktop';

export function productModuleOwner(policy: ModulePolicy, path: string): string | undefined {
	const owner = ownerOfModulePath(policy, path)?.id;
	return owner !== undefined && PRODUCT_IDS.includes(owner) ? owner : undefined;
}

function readProductBoundaries(): Record<string, unknown> {
	const value: unknown = JSON.parse(readFileSync(new URL('../../config/product-boundaries.json', import.meta.url), 'utf8'));
	return record(value, 'Product boundaries');
}

function record(value: unknown, label: string): Record<string, unknown> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw new TypeError(`${label} must be an object.`);
	}
	return value as Record<string, unknown>;
}

function exactPath(value: unknown): string {
	if (typeof value !== 'string' || value.includes('*') || value !== normalizeModulePath(value)) {
		throw new TypeError('Product boundary approvals require exact repository paths.');
	}
	return value;
}

export function readProductImportApprovals(): readonly ProductImportApproval[] {
	const { imports } = readProductBoundaries();
	if (!Array.isArray(imports)) throw new TypeError('Product import approvals must be an array.');
	return imports.map((approval: unknown) => {
		if (!Array.isArray(approval) || approval.length !== 2) {
			throw new TypeError('Product import approvals require one importer and one target.');
		}
		return [exactPath(approval[0]), exactPath(approval[1])];
	});
}

export function readProductRendererApprovals(policy: ModulePolicy, product: string, platform: RendererPlatform): readonly string[] {
	const renderer = record(readProductBoundaries().renderer, 'Product renderer approvals');
	if (Object.keys(renderer).some(id => !PRODUCT_IDS.includes(id))) {
		throw new TypeError('Product renderer approvals reference an unknown product.');
	}
	const configuration = record(renderer[product] ?? {}, `${product} renderer approvals`);
	const readPaths = (key: 'shared' | RendererPlatform): string[] => {
		const paths = configuration[key] ?? [];
		if (!Array.isArray(paths)) throw new TypeError(`${product} renderer approvals for ${key} must be an array.`);
		return paths.map(exactPath);
	};
	if (Object.keys(configuration).some(key => !['shared', 'browser', 'desktop'].includes(key))) {
		throw new TypeError(`${product} renderer approvals reference an unknown platform.`);
	}
	const paths = [...readPaths('shared'), ...readPaths(platform)];
	if (new Set(paths).size !== paths.length || paths.some(path => {
		const owner = productModuleOwner(policy, path);
		return owner === undefined || owner === product;
	})) {
		throw new TypeError(`${product} renderer approvals must name distinct peer-owned modules.`);
	}
	return paths;
}

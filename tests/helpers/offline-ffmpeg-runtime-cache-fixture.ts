/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';

import type {
	VerifiedRuntimeRelease,
	VerifiedRuntimeStore,
	VerifiedRuntimeTransaction,
} from '../../src/common/offline/ffmpeg-runtime-cache.ts';

export const RUNTIME_ROOT = 'https://assets.soundscaper.org/runtime/ffmpeg/0.12.10/';

export class MemoryRuntimeStore implements VerifiedRuntimeStore {
	active: VerifiedRuntimeRelease | null;
	activeFiles = new Map<string, Uint8Array>();
	readonly cachedResponseHeaders = new Map<string, Readonly<{
		contentEncoding: string | null;
		contentLength: string | null;
		contentType: string | null;
	}>>();
	readonly events: string[] = [];

	constructor(active: VerifiedRuntimeRelease | null = null) {
		this.active = active;
	}

	async readActive(): Promise<VerifiedRuntimeRelease | null> {
		return this.active;
	}

	async begin(release: VerifiedRuntimeRelease): Promise<VerifiedRuntimeTransaction> {
		this.events.push(`begin:${release.releaseId}`);
		const staged = new Map<string, Uint8Array>();
		return {
			put: async (file, response) => {
				this.events.push(`put:${file.name}`);
				this.cachedResponseHeaders.set(file.name, Object.freeze({
					contentEncoding: response.headers.get('content-encoding'),
					contentLength: response.headers.get('content-length'),
					contentType: response.headers.get('content-type'),
				}));
				staged.set(file.name, new Uint8Array(await response.arrayBuffer()));
			},
			commit: async () => {
				this.events.push(`commit:${release.releaseId}`);
				this.active = release;
				this.activeFiles = staged;
			},
			rollback: async () => {
				this.events.push(`rollback:${release.releaseId}`);
				staged.clear();
			},
		};
	}
}

type RuntimeFixtureManifest = {
	schemaVersion: number;
	id: string;
	package: { name: string; version: string };
	runtime: {
		publicPrefix: string;
		files: Array<{ name: string; byteLength: number; sha256: string; contentType: string }>;
	};
	publication: { manifestName: string };
};

export function runtimeFixture(options: {
	readonly afterRuntimeRequest?: (name: string) => void;
	readonly alterFile?: string;
	readonly alterManifest?: boolean;
	readonly overrideJsPath?: (releaseId: string) => string;
	readonly runtimeContentType?: (name: string) => string;
	readonly runtimeFileByteLength?: number;
	readonly transformManifest?: (manifest: RuntimeFixtureManifest) => unknown;
	readonly truncateFile?: string;
} = {}) {
	const runtime = new Map([
		['ffmpeg-core.js', new TextEncoder().encode('self.createFfmpegCore = true;')],
		['ffmpeg-core.wasm', Uint8Array.from({ length: 37 }, (_, index) => index * 7 & 0xff)],
	]);
	const runtimeFiles = [...runtime].map(([name, bytes]) => ({
		name,
		byteLength: options.runtimeFileByteLength ?? bytes.byteLength,
		sha256: digest(bytes),
		contentType: name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8',
	}));
	const manifest: RuntimeFixtureManifest = {
		schemaVersion: 1,
		id: 'ffmpeg-core-0.12.10',
		package: { name: '@ffmpeg/core', version: '0.12.10' },
		runtime: {
			publicPrefix: 'runtime/ffmpeg/0.12.10',
			files: runtimeFiles,
		},
		publication: { manifestName: 'manifest.json' },
	};
	const manifestBytes = new TextEncoder().encode(JSON.stringify(options.transformManifest ? options.transformManifest(manifest) : manifest));
	const manifestSha256 = digest(manifestBytes);
	const releaseId = manifestSha256;
	const prefix = `runtime/ffmpeg/0.12.10/releases/${releaseId}`;
	const pointer = {
		schemaVersion: 1,
		releaseId,
		manifest: {
			path: `${prefix}/manifest.json`,
			byteLength: manifestBytes.byteLength,
			sha256: manifestSha256,
		},
		files: Object.fromEntries(runtimeFiles.map((file) => [file.name, {
			path: file.name === 'ffmpeg-core.js' && options.overrideJsPath
				? options.overrideJsPath(releaseId)
				: `${prefix}/${file.name}`,
			byteLength: file.byteLength,
			sha256: file.sha256,
		}])),
	};
	const requestedUrls: string[] = [];
	const fetch = async (input: string | URL | Request): Promise<Response> => {
		const url = String(input instanceof Request ? input.url : input);
		requestedUrls.push(url);
		if (url === `${RUNTIME_ROOT}latest.json`) return jsonResponse(pointer);
		if (url === `${RUNTIME_ROOT}releases/${releaseId}/manifest.json`) {
			const bytes = manifestBytes.slice();
			if (options.alterManifest) bytes[0] ^= 0xff;
			return byteResponse(bytes, 'application/json; charset=utf-8');
		}
		const name = url.split('/').at(-1) || '';
		const source = runtime.get(name);
		if (!source) return new Response(null, { status: 404 });
		options.afterRuntimeRequest?.(name);
		let bytes = source;
		if (options.truncateFile === name) bytes = source.subarray(0, source.byteLength - 1);
		if (options.alterFile === name) {
			bytes = source.slice();
			bytes[0] ^= 0xff;
		}
		return byteResponse(
			bytes,
			options.runtimeContentType?.(name)
				?? (name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8'),
		);
	};
	const release = Object.freeze({
		schemaVersion: 1 as const,
		releaseId,
		manifestSha256,
		baseUrl: `${RUNTIME_ROOT}releases/${releaseId}/`,
		files: Object.freeze(runtimeFiles.map((file) => Object.freeze({
			...file,
			url: `${RUNTIME_ROOT}releases/${releaseId}/${file.name}`,
		}))),
	});
	return {
		fetch,
		manifest,
		pointer,
		release,
		requestedUrls,
		totalRuntimeBytes: [...runtime.values()].reduce((total, bytes) => total + bytes.byteLength, 0),
	};
}

export function previousRelease(): VerifiedRuntimeRelease {
	return Object.freeze({
		schemaVersion: 1,
		releaseId: '0'.repeat(64),
		manifestSha256: '0'.repeat(64),
		baseUrl: `${RUNTIME_ROOT}releases/${'0'.repeat(64)}/`,
		files: Object.freeze([]),
	});
}

export function jsonResponse(value: unknown): Response {
	return byteResponse(new TextEncoder().encode(JSON.stringify(value)), 'application/json; charset=utf-8');
}

function byteResponse(bytes: Uint8Array, contentType: string): Response {
	return new Response(Uint8Array.from(bytes).buffer, {
		status: 200,
		headers: {
			'content-length': String(bytes.byteLength),
			'content-type': contentType,
		},
	});
}

function digest(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

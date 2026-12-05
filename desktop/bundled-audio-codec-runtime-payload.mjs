/* SPDX-License-Identifier: AGPL-3.0-only */

/** Build-time inventory and runtime reauthentication for isolated bundled codecs. */

import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join, resolve, sep } from 'node:path';

import { BUNDLED_AUDIO_CODEC_FILES, BUNDLED_AUDIO_CODEC_IDS as CODECS, COMMON_CODEC_CONTROL_DEPENDENCIES } from './bundled-audio-codec-inventory.js';

export const BUNDLED_AUDIO_CODEC_RUNTIME_MANIFEST_NAME = 'bundled-audio-codec-runtime-manifest.json';
export const BUNDLED_AUDIO_CODEC_RUNTIME_MANIFEST_ID = 'soundscaper-isolated-bundled-audio-codecs-v1';

const TARGETS = new Set(['linux-x64', 'linux-arm64', 'mac-arm64', 'win-x64', 'win-arm64']);
const SHA256 = /^[a-f0-9]{64}$/u;
const MAXIMUM_FILE_BYTES = 2 * 1024 * 1024;
const MAXIMUM_MANIFEST_BYTES = 32 * 1024;
const APP_ARCHIVE = typeof process.resourcesPath === 'string' ? join(process.resourcesPath, 'app.asar') : null;
const archiveStat = APP_ARCHIVE ? createRequire(import.meta.url)('original-fs').promises.lstat : lstat;
const MANIFEST_FIELDS = Object.freeze(['schemaVersion', 'id', 'files']);
const FILE_FIELDS = Object.freeze(['role', 'codec', 'path', 'byteLength', 'sha256']);
const CONFIGURATION_FIELDS = Object.freeze([
	'contractVersion', 'target', 'codec', 'runtimeRoot', 'moduleBytes', 'moduleSha256',
	'dependencies', 'wasmBytes', 'wasmSha256',
]);

const staged = path => `project-library-runtime/${path}`;
const CODEC_FILES = Object.fromEntries(CODECS.map(codec => {
	const files = BUNDLED_AUDIO_CODEC_FILES[codec];
	return [codec, { module: staged(files.moduleFile), wasm: staged(files.wasmFile),
		wasmBytes: files.wasmBytes, wasmSha256: files.wasmSha256, dependencies: files.dependencies.map(staged) }];
}));

const CONTROL_ENTRY_FILES = Object.freeze([
	'bundled-audio-codec-electron-spawn.mjs',
	'bundled-audio-codec-inventory.js',
	'bundled-audio-codec-runtime-payload.mjs',
	'project-library-runtime/desktop/bounded-regular-file.js',
	'project-library-runtime/desktop/bundled-audio-codec-composite-provider.js',
	'project-library-runtime/desktop/bundled-audio-codec-helper-configuration.js',
	'project-library-runtime/desktop/bundled-audio-codec-helper-process.js',
	'project-library-runtime/desktop/bundled-audio-codec-isolated-runtime.js',
	'project-library-runtime/desktop/bundled-audio-codec-operation-runner.js',
	'project-library-runtime/desktop/desktop-codec-operation-queue.js',
	'project-library-runtime/desktop/one-shot-message-child-supervision.js',
	'project-library-runtime/desktop/bundled-audio-codec-provider-catalog.js',
	'project-library-runtime/desktop/private-scratch-directory.js',
	'project-library-runtime/desktop/desktop-audio-codec-operation-contract.js',
	'project-library-runtime/desktop/desktop-audio-decode-formats.js',
	'project-library-runtime/src/common/editor/wma/wma-export-profile.js',
	'project-library-runtime/src/common/editor/desktop-codec-provider-catalog.js',
	'project-library-runtime/desktop/desktop-audio-stream-service.js',
	'project-library-runtime/desktop/desktop-audio-stream-job-runner.js',
]);
const CONTROL_FILES = Object.freeze([...new Set([...CONTROL_ENTRY_FILES, ...COMMON_CODEC_CONTROL_DEPENDENCIES.map(staged)])].sort());
const DEPENDENCY_FILES = Object.freeze([
	...new Set(CODECS.flatMap(codec => CODEC_FILES[codec].dependencies)),
].filter((path) => !CONTROL_FILES.includes(path)).sort());

export const DESKTOP_BUNDLED_AUDIO_CODEC_CONTROL_FILES = CONTROL_FILES;

export const DESKTOP_BUNDLED_AUDIO_CODEC_EXECUTION_FILES = Object.freeze(Object.fromEntries(
	CODECS.map((codec) => Object.freeze([codec, Object.freeze([
		CODEC_FILES[codec].module, ...CODEC_FILES[codec].dependencies,
	].sort())])),
));

export const DESKTOP_BUNDLED_AUDIO_CODEC_ISOLATION_FILES = Object.freeze([
	...CONTROL_FILES.map((path) => Object.freeze({ role: 'control', codec: null, path })),
	...DEPENDENCY_FILES.map((path) => Object.freeze({ role: 'dependency', codec: null, path })),
	...CODECS.flatMap((codec) => Object.freeze([
		Object.freeze({ role: 'module', codec, path: CODEC_FILES[codec].module }),
		Object.freeze({
			role: 'wasm', codec, path: CODEC_FILES[codec].wasm,
			byteLength: CODEC_FILES[codec].wasmBytes, sha256: CODEC_FILES[codec].wasmSha256,
		}),
	])),
].sort((left, right) => left.path.localeCompare(right.path)));

export async function createBundledAudioCodecRuntimeManifest(options) {
	const desktopRoot = absoluteRoot(options?.desktopRoot, 'desktop root');
	const files = [];
	for (const expected of DESKTOP_BUNDLED_AUDIO_CODEC_ISOLATION_FILES) {
		const authenticated = await authenticateFile(
			desktopRoot, expected.path, null, `bundled codec ${expected.role}`,
		);
		if (expected.role === 'wasm' && (authenticated.byteLength !== expected.byteLength
			|| authenticated.sha256 !== expected.sha256)) {
			throw new Error(`The staged bundled codec wasm identity is invalid: ${expected.path}`);
		}
		files.push(Object.freeze({
			role: expected.role, codec: expected.codec, path: expected.path,
			byteLength: authenticated.byteLength, sha256: authenticated.sha256,
		}));
	}
	return Object.freeze({
		schemaVersion: 1, id: BUNDLED_AUDIO_CODEC_RUNTIME_MANIFEST_ID,
		files: Object.freeze(files),
	});
}

export function serializeBundledAudioCodecRuntimeManifest(value) {
	const manifest = inspectManifest(value);
	return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function createBundledAudioCodecRuntimeVerifier(options) {
	const desktopRoot = absoluteRoot(options?.desktopRoot, 'desktop root');
	const target = desktopTarget(options?.target);
	const manifestPromise = readManifest(desktopRoot);
	return async (codecValue) => {
		const codec = codecId(codecValue);
		const manifest = await manifestPromise;
		const files = new Map(manifest.files.map((file) => [file.path, file]));
		for (const path of CONTROL_FILES) {
			await authenticateFile(desktopRoot, path, files.get(path), 'bundled codec control file');
		}
		const expected = CODEC_FILES[codec];
		const module = await authenticateFile(
			desktopRoot, expected.module, files.get(expected.module), 'bundled codec module',
		);
		const wasm = await authenticateFile(
			desktopRoot, expected.wasm, files.get(expected.wasm), 'bundled codec wasm',
		);
		const dependencies = [];
		for (const path of CODEC_FILES[codec].dependencies) {
			const identity = await authenticateFile(
				desktopRoot, path, files.get(path), 'bundled codec dependency',
			);
			dependencies.push(Object.freeze({
				path: path.slice('project-library-runtime/'.length),
				byteLength: identity.byteLength, sha256: identity.sha256,
			}));
		}
		const configuration = Object.freeze({
			contractVersion: 1, target, codec,
			runtimeRoot: join(desktopRoot, 'project-library-runtime'),
			moduleBytes: module.byteLength, moduleSha256: module.sha256,
			dependencies: Object.freeze(dependencies),
			wasmBytes: wasm.byteLength, wasmSha256: wasm.sha256,
		});
		return inspectConfiguration(configuration, target, codec);
	};
}

async function readManifest(desktopRoot) {
	const path = join(desktopRoot, BUNDLED_AUDIO_CODEC_RUNTIME_MANIFEST_NAME);
	const metadata = await lstat(path);
	if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size < 1
		|| metadata.size > MAXIMUM_MANIFEST_BYTES || await realpath(path) !== path) {
		throw new Error('The bundled audio codec runtime manifest identity is invalid.');
	}
	const source = await readFile(path, 'utf8');
	let parsed;
	try { parsed = JSON.parse(source); }
	catch { throw new Error('The bundled audio codec runtime manifest is not valid JSON.'); }
	const manifest = inspectManifest(parsed);
	if (serializeBundledAudioCodecRuntimeManifest(manifest) !== source) {
		throw new Error('The bundled audio codec runtime manifest is not canonical.');
	}
	return manifest;
}

function inspectManifest(value) {
	const record = exactRecord(value, MANIFEST_FIELDS, 'bundled codec runtime manifest');
	if (record.schemaVersion !== 1 || record.id !== BUNDLED_AUDIO_CODEC_RUNTIME_MANIFEST_ID
		|| !Array.isArray(record.files)
		|| record.files.length !== DESKTOP_BUNDLED_AUDIO_CODEC_ISOLATION_FILES.length) {
		throw new TypeError('The bundled audio codec runtime manifest is invalid.');
	}
	const files = record.files.map((value, index) => {
		const file = exactRecord(value, FILE_FIELDS, 'bundled codec runtime file');
		const expected = DESKTOP_BUNDLED_AUDIO_CODEC_ISOLATION_FILES[index];
		if (!expected || file.role !== expected.role || file.codec !== expected.codec
			|| file.path !== expected.path || !Number.isSafeInteger(file.byteLength)
			|| file.byteLength < 1 || file.byteLength > MAXIMUM_FILE_BYTES
			|| typeof file.sha256 !== 'string' || !SHA256.test(file.sha256)
			|| expected.role === 'wasm' && (file.byteLength !== expected.byteLength
				|| file.sha256 !== expected.sha256)) {
			throw new TypeError('The bundled audio codec runtime manifest inventory is invalid.');
		}
		return Object.freeze({
			role: file.role, codec: file.codec, path: file.path,
			byteLength: file.byteLength, sha256: file.sha256,
		});
	});
	return Object.freeze({ schemaVersion: 1, id: record.id, files: Object.freeze(files) });
}

async function authenticateFile(root, relativePath, descriptor, label) {
	const path = confinedPath(root, relativePath);
	const entry = await lstat(path);
	if (!entry.isFile() || entry.isSymbolicLink() || entry.size < 1
		|| entry.size > MAXIMUM_FILE_BYTES || await realpath(path) !== path) {
		throw new Error(`The ${label} identity is invalid: ${relativePath}`);
	}
	// Electron synthesizes a new inode on every ASAR entry stat. Check the backing archive.
	const identityPath = APP_ARCHIVE && path.startsWith(`${APP_ARCHIVE}${sep}`) ? APP_ARCHIVE : path;
	const inspectIdentity = identityPath === path ? lstat : archiveStat;
	const before = identityPath === path ? entry : await inspectIdentity(identityPath);
	const bytes = await readFile(path);
	const after = await inspectIdentity(identityPath);
	const identity = Object.freeze({ byteLength: bytes.byteLength, sha256: digest(bytes) });
	if (!before.isFile() || !after.isFile() || !sameFile(before, after) || identity.byteLength !== entry.size
		|| descriptor !== null && descriptor !== undefined
		&& (descriptor.byteLength !== identity.byteLength || descriptor.sha256 !== identity.sha256)) {
		throw new Error(`The ${label} digest is invalid: ${relativePath}`);
	}
	return identity;
}

function inspectConfiguration(value, target, codec) {
	const record = exactRecord(value, CONFIGURATION_FIELDS, 'bundled codec helper configuration');
	if (record.contractVersion !== 1 || record.target !== target || record.codec !== codec
		|| typeof record.runtimeRoot !== 'string' || !isAbsolute(record.runtimeRoot)
		|| !Number.isSafeInteger(record.moduleBytes) || record.moduleBytes < 1
		|| typeof record.moduleSha256 !== 'string' || !SHA256.test(record.moduleSha256)
		|| !Array.isArray(record.dependencies) || record.dependencies.length < 1
		|| record.dependencies.some((dependency) => !dependency || typeof dependency !== 'object'
			|| typeof dependency.path !== 'string' || !Number.isSafeInteger(dependency.byteLength)
			|| dependency.byteLength < 1 || typeof dependency.sha256 !== 'string'
			|| !SHA256.test(dependency.sha256))
		|| !Number.isSafeInteger(record.wasmBytes) || record.wasmBytes < 8
		|| typeof record.wasmSha256 !== 'string' || !SHA256.test(record.wasmSha256)) {
		throw new TypeError('The bundled codec helper configuration is invalid.');
	}
	return Object.freeze({ ...record });
}

function exactRecord(value, fields, label) {
	if (!value || typeof value !== 'object' || Array.isArray(value)
		|| Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError(`${label} is invalid.`);
	const descriptors = Object.getOwnPropertyDescriptors(value);
	const keys = Reflect.ownKeys(descriptors);
	if (keys.length !== fields.length || keys.some((key) => typeof key !== 'string' || !fields.includes(key))
		|| keys.some((key) => !Object.hasOwn(descriptors[key], 'value'))) {
		throw new TypeError(`${label} has an inexact shape.`);
	}
	return value;
}

function absoluteRoot(value, label) {
	if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')
		|| Buffer.byteLength(value) > 4_096) throw new TypeError(`The bundled codec ${label} is invalid.`);
	return resolve(value);
}

function confinedPath(root, relativePath) {
	if (typeof relativePath !== 'string' || relativePath.startsWith('/') || relativePath.includes('\\')
		|| relativePath.split('/').includes('..')) throw new TypeError('Invalid bundled codec path.');
	const path = resolve(root, relativePath);
	if (!path.startsWith(`${root}${sep}`)) throw new TypeError('Bundled codec path escapes its root.');
	return path;
}

function desktopTarget(value) {
	if (typeof value !== 'string' || !TARGETS.has(value)) {
		throw new TypeError('The bundled audio codec desktop target is unsupported.');
	}
	return value;
}

function codecId(value) {
	if (typeof value !== 'string' || !CODECS.includes(value)) {
		throw new TypeError('The bundled audio codec ID is invalid.');
	}
	return value;
}

function sameFile(left, right) {
	return left.dev === right.dev && left.ino === right.ino && left.size === right.size
		&& left.mtimeMs === right.mtimeMs;
}

function digest(value) { return createHash('sha256').update(value).digest('hex'); }

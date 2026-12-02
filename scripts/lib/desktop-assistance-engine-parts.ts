/* SPDX-License-Identifier: AGPL-3.0-only */

/** Same-run, source-bound transfers from independent Windows ARM engine builders. */

import { chmod, copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

import {
	describeAssistanceRuntimeFamilyAvailability,
	validateAssistanceRuntimeFamilyManifestV1,
	type AssistanceRuntimeFamilyManifestV1,
} from '../../desktop/assistance-runtime-family-manifest.ts';
import { stageDesktopWhisperCppRuntime } from './desktop-assistance-whisper-runtime.mjs';
import { stageDesktopLlamaCppRuntime } from './desktop-assistance-llama-runtime.mjs';

export type DesktopAssistanceEngineFamily = 'whisper-cpp' | 'llama-cpp';
interface Identity {
	readonly familyId: string;
	readonly targetId: string;
	readonly sourceRevision: string | undefined;
}
interface EngineResult { readonly manifest: unknown; readonly summary?: unknown }
interface BuildOptions { readonly targetId: string; readonly runtimeRoot: string; readonly cacheRoot: string }
interface CacheBinding { readonly buildKey: string; readonly builtFromRevision: string }

function isRevision(value: unknown): value is string {
	return typeof value === 'string' && /^[a-f\d]{40}(?:[a-f\d]{24})?$/u.test(value);
}

function assertIdentity(identity: Identity): asserts identity is Identity & {
	familyId: DesktopAssistanceEngineFamily; sourceRevision: string;
} {
	if (!['whisper-cpp', 'llama-cpp'].includes(identity.familyId) || identity.targetId !== 'win-arm64'
		|| !isRevision(identity.sourceRevision)) {
		throw new Error('Windows ARM engine part identity is invalid.');
	}
}

function absoluteDirectory(path: string): void {
	if (!isAbsolute(path)) throw new TypeError('Engine part directories must be absolute.');
}

async function authenticate(result: EngineResult, identity: Identity, runtimeRoot: string) {
	const manifest = validateAssistanceRuntimeFamilyManifestV1(result.manifest);
	if (manifest.familyId !== identity.familyId) throw new Error('Engine part manifest identity differs.');
	const target = manifest.targets.find(target => target.id === identity.targetId);
	if (target?.status !== 'authenticated' || !target.executionProviders?.includes('vulkan')
		|| !target.executionProviders.includes('cpu') || !target.accelerationEntrypoints?.vulkan) {
		throw new Error('Windows ARM engine parts require authenticated CPU and Vulkan executables.');
	}
	const availability = await describeAssistanceRuntimeFamilyAvailability({
		familyId: manifest.familyId, manifest, runtimeRoot, platform: 'win32', architecture: 'arm64',
		totalMemoryBytes: Number.MAX_SAFE_INTEGER,
	});
	if (availability.status !== 'available') {
		throw new Error(`Engine part failed authentication: ${availability.detail}`);
	}
	return { manifest, target, descriptor: availability.descriptor };
}

export async function buildDesktopAssistanceEnginePart(
	options: Identity & { readonly partRoot: string; readonly cacheRoot: string; readonly buildKey?: string },
	{ build }: { build?: (options: BuildOptions) => Promise<EngineResult> } = {},
): Promise<boolean> {
	assertIdentity(options);
	const { buildKey, partRoot, sourceRevision, targetId, familyId } = options;
	if (buildKey !== undefined && !/^[a-f\d]{64}$/u.test(buildKey)) throw new Error('Engine part cache key is invalid.');
	absoluteDirectory(partRoot);
	absoluteDirectory(options.cacheRoot);
	await mkdir(partRoot, { recursive: true });
	if (!(await lstat(partRoot)).isDirectory() || (await readdir(partRoot)).length !== 0) {
		if (buildKey === undefined) throw new Error('Engine part destination must be empty.');
		const cached = await readCachedEnginePart(partRoot, options, buildKey);
		if (cached) {
			await writeEnginePartReceipt(partRoot, options, cached.result, cached.binding, true);
			return true;
		}
		await rm(partRoot, { recursive: true });
		await mkdir(partRoot);
	}
	const runtimeRoot = join(partRoot, 'runtime');
	const builder = build ?? (familyId === 'whisper-cpp'
		? stageDesktopWhisperCppRuntime : stageDesktopLlamaCppRuntime);
	const result = await builder({ targetId, runtimeRoot, cacheRoot: options.cacheRoot });
	const { manifest } = await authenticate(result, options, runtimeRoot);
	const binding = buildKey === undefined ? undefined : { buildKey, builtFromRevision: sourceRevision };
	await writeEnginePartReceipt(partRoot, options, { ...result, manifest }, binding);
	return false;
}

async function writeEnginePartReceipt(partRoot: string, { familyId, targetId, sourceRevision }: Identity, result: EngineResult,
	binding?: CacheBinding, replace = false): Promise<void> {
	const receiptPath = join(partRoot, 'result.json');
	const outputPath = replace ? join(partRoot, 'result.next.json') : receiptPath;
	const receipt = { schemaVersion: 1, sourceRevision, targetId, familyId, ...binding, result };
	await writeFile(outputPath, `${JSON.stringify(receipt, null, '\t')}\n`, { flag: 'wx' });
	if (replace) await rename(outputPath, receiptPath);
}

async function readEnginePart(partRoot: string, identity: Identity, buildKey?: string) {
	const receiptPath = join(partRoot, 'result.json');
	const info = await lstat(receiptPath);
	if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 8 * 1024 ** 2) {
		throw new Error('Engine part receipt must be a regular bounded file.');
	}
	const receipt: unknown = JSON.parse(await readFile(receiptPath, 'utf8'));
	if (!receipt || typeof receipt !== 'object' || !('schemaVersion' in receipt) || receipt.schemaVersion !== 1
		|| !('sourceRevision' in receipt) || !isRevision(receipt.sourceRevision)
		|| !('targetId' in receipt) || receipt.targetId !== identity.targetId
		|| !('familyId' in receipt) || receipt.familyId !== identity.familyId
		|| !('result' in receipt) || !receipt.result || typeof receipt.result !== 'object'
		|| !('manifest' in receipt.result)) {
		throw new Error('Engine part receipt identity differs from this build.');
	}
	if (buildKey === undefined ? receipt.sourceRevision !== identity.sourceRevision
		: !('buildKey' in receipt) || receipt.buildKey !== buildKey) {
		throw new Error('Engine part receipt identity differs from this build.');
	}
	const result = receipt.result;
	const verified = await authenticate(result, identity, join(partRoot, 'runtime'));
	return { ...verified, result, builtFromRevision: 'builtFromRevision' in receipt ? receipt.builtFromRevision : undefined };
}

async function readCachedEnginePart(partRoot: string, identity: Identity, buildKey: string) {
	try {
		if (!(await lstat(partRoot)).isDirectory()) throw new Error('The cached engine part must be a regular directory.');
		const cached = await readEnginePart(partRoot, identity, buildKey);
		if (!isRevision(cached.builtFromRevision)) throw new Error('The cached engine source revision is invalid.');
		const entries = (await readdir(partRoot)).sort();
		if (entries.length !== 2 || entries[0] !== 'result.json' || entries[1] !== 'runtime') {
			throw new Error('The cached engine part contains unexpected entries.');
		}
		let directory = join(partRoot, 'runtime');
		for (const next of [...cached.manifest.runtimePrefix.split('/'), identity.targetId]) {
			const children = await readdir(directory);
			if (children.length !== 1 || children[0] !== next) throw new Error('The cached engine part contains unexpected entries.');
			directory = join(directory, next);
		}
		return { result: { ...cached.result, manifest: cached.manifest },
			binding: { buildKey, builtFromRevision: cached.builtFromRevision } };
	} catch (error) {
		console.warn('Discarding an unverified engine cache:', error instanceof Error ? error.message : error);
		return undefined;
	}
}

export async function stageDesktopAssistanceEnginePart(
	options: Identity & { readonly partsRoot: string; readonly runtimeRoot: string },
): Promise<{ manifest: AssistanceRuntimeFamilyManifestV1; summary?: unknown }> {
	assertIdentity(options);
	absoluteDirectory(options.partsRoot);
	absoluteDirectory(options.runtimeRoot);
	const { manifest, descriptor, result } = await readEnginePart(join(options.partsRoot, options.familyId), options);
	const destination = join(options.runtimeRoot, manifest.runtimePrefix, options.targetId);
	await mkdir(destination, { recursive: true });
	if ((await readdir(destination)).length !== 0) throw new Error('Engine assembly destination must be empty.');
	for (const file of descriptor.files) {
		const output = join(destination, file.relativePath);
		await mkdir(dirname(output), { recursive: true });
		await copyFile(file.path, output);
		await chmod(output, file.executable ? 0o755 : 0o644);
	}
	await authenticate({ manifest }, options, options.runtimeRoot);
	return { manifest, ...('summary' in result ? { summary: result.summary } : {}) };
}

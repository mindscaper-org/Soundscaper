#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */

/** One-shot build, install, self-test, and verified result command for one target. */

import { spawnSync } from 'node:child_process';
import {
	lstatSync, mkdirSync, realpathSync, writeSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';

import { normalizeAbsoluteCliPath } from './lib/absolute-cli-path.mjs';
import {
	buildSoundscaperProfessionalNativeCandidate,
	createSoundscaperProfessionalNativeBuildResultPipelinePlan,
	executeSoundscaperProfessionalNativeBuildResultPipeline,
	verifySoundscaperProfessionalNativeCandidate,
} from './lib/soundscaper-professional-native-build-result-pipeline.mjs';
import {
	readSoundscaperProfessionalMacosHandoff, writeSoundscaperProfessionalMacosHandoff,
} from './lib/soundscaper-professional-native-macos-handoff.mjs';
import { startMacosNativeResourceMonitor } from './lib/macos-native-resource-monitor.mjs';
import {
	createAuthenticatedSoundscaperProfessionalNativeSelfTestPlan,
} from './lib/soundscaper-professional-native-self-test-plan.mjs';
import {
	canonicalSoundscaperProfessionalNativeMacosSdkPath,
	createSoundscaperProfessionalNativeBuildPlan,
	resolveSoundscaperProfessionalNativeRunnerTarget,
} from './lib/soundscaper-professional-native-build.mjs';
import {
	createOsAudioCodecHostBuildPlan,
} from './lib/os-audio-codec-host-build.mjs';
import {
	readMilestone5NativeSourceAcquisitions,
} from './lib/milestone-5-native-source-acquisitions.mjs';
import {
	soundscaperProfessionalNativeSourceIdsForTarget,
} from './lib/soundscaper-professional-native-build-result-contract.mjs';

const allowed = new Set([
	'macos-sdk', 'output', 'packaged-app', 'phase', 'root', 'runtime-root',
	'runner-arch', 'runner-os', 'sources', 'target', 'work-root',
]);
const args = parseArguments(process.argv.slice(2));
const phase = args.phase ?? 'complete';
const target = args.target;
if (phase !== 'complete'
	&& (target !== 'mac-arm64' || !['prepare-macos', 'verify-macos'].includes(phase) || args['runtime-root'])) {
	throw new TypeError('The split phases require mac-arm64 and the standard runtime root.');
}
const verifyOnly = phase === 'verify-macos';
for (const name of [
	'output', 'packaged-app', 'runner-arch', 'runner-os', 'target', 'work-root',
	...(verifyOnly ? [] : ['sources']),
]) {
	if (!args[name]) throw new TypeError(`--${name}=... is required.`);
}
const repositoryRoot = canonicalDirectory(resolve(args.root ?? process.cwd()), 'repository root');
resolveSoundscaperProfessionalNativeRunnerTarget({
	target, runnerOs: args['runner-os'], runnerArch: args['runner-arch'],
});
const requestedWorkRoot = absolutePath(args['work-root'], 'work root');
const workRoot = verifyOnly
	? canonicalDirectory(requestedWorkRoot, 'macOS native handoff root') : exclusiveDirectory(requestedWorkRoot);
const onPhase = target === 'mac-arm64' ? reportMacosBuildPhase : undefined;
const buildResultRoot = absentPath(args.output, 'build-result root');
canonicalDirectory(dirname(buildResultRoot), 'build-result parent');
const monitor = target === 'mac-arm64' ? startMacosNativeResourceMonitor(workRoot) : null;
try {
	await runNativeBuild();
} finally {
	await monitor?.terminate();
}

async function runNativeBuild() {
	const sourceRevision = checkoutRevision();
	const professionalInstallRoot = resolve(workRoot, 'professional-install');
	const isolationInstallRoot = resolve(workRoot, 'isolation-install');
	const osAudioCodecInstallRoot = target.startsWith('linux-') ? null : resolve(workRoot, 'os-codec-install');
	const buildPlans = verifyOnly ? null : createBuildPlans(professionalInstallRoot, osAudioCodecInstallRoot);
	const runtimePath = resolve(args['runtime-root'] ?? resolve(workRoot, 'runtime'));
	const runtimeRoot = verifyOnly || args['runtime-root']
		? canonicalDirectory(runtimePath, 'runtime closure root') : exclusiveDirectory(runtimePath);
	const selfTestPlan = createAuthenticatedSoundscaperProfessionalNativeSelfTestPlan({
		repositoryRoot, sourceRevision, target, professionalInstallRoot, isolationInstallRoot, runtimeRoot,
		packagedAppRoot: canonicalDirectory(resolve(args['packaged-app']), 'packaged Electron app root'),
	});
	let result;
	if (buildPlans === null) {
		const evidence = await readSoundscaperProfessionalMacosHandoff(workRoot, sourceRevision);
		result = await verifySoundscaperProfessionalNativeCandidate(evidence, {
			selfTestPlan, buildResultRoot, professionalInstallRoot, isolationInstallRoot, osAudioCodecInstallRoot, runtimeRoot,
		}, { onPhase });
	} else {
		const plan = createSoundscaperProfessionalNativeBuildResultPipelinePlan({
			target, repositoryRoot, buildResultRoot, runtimeRoot, isolationInstallRoot, selfTestPlan, sourceRevision,
			isolationBuildRoot: resolve(workRoot, 'isolation-build'), ...buildPlans,
		});
		if (phase === 'prepare-macos') {
			const evidence = await buildSoundscaperProfessionalNativeCandidate(plan, { onPhase });
			await writeSoundscaperProfessionalMacosHandoff(workRoot, evidence);
			onPhase('Prepared the sealed payload and build receipts for verification');
			return;
		}
		result = await executeSoundscaperProfessionalNativeBuildResultPipeline(plan, { onPhase });
	}
	process.stdout.write(`${JSON.stringify({
		status: 'build-result-created', target, outputRoot: result.buildResultRoot,
		buildPlanSha256: result.receipt.buildPlanSha256,
	}, null, '\t')}\n`);
}

function createBuildPlans(professionalInstallRoot, osAudioCodecInstallRoot) {
	if (target === 'mac-arm64' && !args['macos-sdk']) throw new TypeError('mac-arm64 compilation requires --macos-sdk.');
	const sdk = args['macos-sdk']
		? { macosSdkPath: canonicalSoundscaperProfessionalNativeMacosSdkPath(resolve(args['macos-sdk'])) } : {};
	const sourcesRoot = canonicalDirectory(resolve(args.sources), 'native source cache');
	const sourceIds = soundscaperProfessionalNativeSourceIdsForTarget(target);
	const register = readMilestone5NativeSourceAcquisitions(repositoryRoot);
	const sourceRoots = Object.fromEntries(sourceIds.map((id) =>
		[id, canonicalDirectory(resolve(sourcesRoot, id, 'source'), `${id} source root`)]));
	const sourceArchives = Object.fromEntries(sourceIds.map((id) => {
		const row = register.sources.find((source) => source.id === id);
		if (!row) throw new Error(`The M5 source register omits ${id}.`);
		return [id, canonicalFile(resolve(sourcesRoot, id, row.archive.fileName), `${id} archive`)];
	}));
	onPhase?.('Authenticate and snapshot professional sources');
	const professionalBuildPlan = createSoundscaperProfessionalNativeBuildPlan({
		repositoryRoot, target, sourceRoots, sourceArchives, ...sdk,
		sourceSnapshotRoot: exclusiveDirectory(resolve(workRoot, 'professional-source-snapshots')),
		buildRoot: resolve(workRoot, 'professional-build'), installRoot: professionalInstallRoot,
	});
	const osAudioCodecBuildPlan = osAudioCodecInstallRoot === null ? null : createOsAudioCodecHostBuildPlan({
		repositoryRoot, target, ...sdk,
		electronHeadersArchivePath: sourceArchives['electron-node-api-headers'],
		electronHeadersRoot: sourceRoots['electron-node-api-headers'],
		sourceSnapshotRoot: exclusiveDirectory(resolve(workRoot, 'os-codec-source-snapshots')),
		buildRoot: resolve(workRoot, 'os-codec-build'), installRoot: osAudioCodecInstallRoot,
	});
	return { professionalBuildPlan, osAudioCodecBuildPlan };
}

function checkoutRevision() {
	const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repositoryRoot, encoding: 'utf8', shell: false });
	if (revision.status !== 0 || !/^(?:[a-f\d]{40}|[a-f\d]{64})\s*$/u.test(revision.stdout)) {
		throw new Error('The build-result source revision could not be resolved.');
	}
	return revision.stdout.trim();
}

function reportMacosBuildPhase(phase) {
	writeSync(2, `[macOS native build] ${phase}\n`);
}

function parseArguments(values) {
	const output = {};
	for (const value of values) {
		const match = /^--([a-z][a-z0-9-]*)=(.+)$/u.exec(value);
		if (!match || !allowed.has(match[1]) || output[match[1]] !== undefined) {
			throw new TypeError(`Unsupported or duplicate argument ${value}.`);
		}
		output[match[1]] = match[2];
	}
	return output;
}

function exclusiveDirectory(path) {
	canonicalDirectory(dirname(path), 'output parent');
	mkdirSync(path, { recursive: false, mode: 0o700 });
	return canonicalDirectory(path, 'exclusive output directory');
}

function canonicalDirectory(path, label) {
	const value = absolutePath(path, label);
	const metadata = lstatSync(value);
	if (!metadata.isDirectory() || metadata.isSymbolicLink() || realpathSync(value) !== value) {
		throw new Error(`The ${label} is not one canonical directory.`);
	}
	return value;
}

function canonicalFile(path, label) {
	const value = absolutePath(path, label);
	const metadata = lstatSync(value, { bigint: true });
	if (!metadata.isFile() || metadata.isSymbolicLink() || realpathSync(value) !== value
		|| metadata.size < 1n || metadata.size > 512n * 1024n * 1024n) {
		throw new Error(`The ${label} is not one bounded canonical file.`);
	}
	return value;
}

function absentPath(value, label) {
	const path = absolutePath(value, label);
	try {
		const descriptor = lstatSync(path);
		if (descriptor) throw new Error(`The ${label} already exists.`);
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error;
	}
	return path;
}

function absolutePath(value, label) {
	return normalizeAbsoluteCliPath(value, label);
}

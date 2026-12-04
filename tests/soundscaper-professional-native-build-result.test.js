/* SPDX-License-Identifier: AGPL-3.0-only */

import { packagedAppFixture } from './helpers/soundscaper-professional-packaged-app-fixture.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, win32 } from 'node:path';
import test from 'node:test';
import { architectureReceipt } from './helpers/native-test-architecture-receipt.ts';

import {
	createSoundscaperProfessionalNativeBuildResult,
	requiredSoundscaperProfessionalNativeSelfTestIds,
	stageSoundscaperProfessionalNativeBuildResult,
	soundscaperProfessionalNativeSourceIdsForTarget,
	verifySoundscaperProfessionalNativeBuildResult,
} from '../scripts/lib/soundscaper-professional-native-build-result.mjs';
import {
	assertAuthenticatedSoundscaperProfessionalNativeSelfTestPlan,
	createAuthenticatedSoundscaperProfessionalNativeSelfTestPlan,
	isExternalPathRelation,
	requiredPipelineSoundscaperProfessionalNativeSelfTestIds,
	verifyAuthenticatedSoundscaperProfessionalNativeSelfTestPlan,
} from '../scripts/lib/soundscaper-professional-native-self-test-plan.mjs';
import {
	createSoundscaperProfessionalNativeMacCodeSealPlan,
	executeSoundscaperProfessionalNativeMacCodeSealPlan,
} from '../scripts/lib/soundscaper-professional-native-macos-code-seal.mjs';
import {
	soundscaperProfessionalNativePipelineSelfTestReceipts,
} from '../scripts/lib/soundscaper-professional-native-build-result-pipeline.mjs';
import {
	readSoundscaperProfessionalMacosHandoff, writeSoundscaperProfessionalMacosHandoff,
} from '../scripts/lib/soundscaper-professional-native-macos-handoff.mjs';
import {
	soundscaperProfessionalNativeToolchainIdentity,
} from '../scripts/lib/soundscaper-professional-native-toolchain.mjs';
import {
	soundscaperProfessionalNativeBuildSelfTestsFixture, soundscaperProfessionalNativeSourceAuthenticationFixture as sourceAuthentication,
	soundscaperProfessionalNativeToolchainFixture,
} from './helpers/soundscaper-professional-native-build-result-fixtures.js';

import { ORBITAMP_SOURCE_IDS, bundledNativePlugins } from '../desktop/bundled-native-plugins.ts';
const ROOT = resolve(import.meta.dirname, '..');
const SOURCE_REVISION = '12'.repeat(20); const BUILD_PLAN_SHA256 = '34'.repeat(32);

test('self-test authority recognizes a normalized path on another Windows volume as external', () => {
	const repositoryRoot = 'D:\\a\\Soundscaper\\Soundscaper';
	const isExternal = (value) => {
		const relation = win32.relative(repositoryRoot, value);
		return isExternalPathRelation(relation, win32.sep, win32.isAbsolute(relation));
	};
	assert.equal(isExternal('C:\\Users\\runneradmin\\AppData\\Local\\soundscaper-native'), true);
	assert.equal(isExternal(repositoryRoot), false);
	assert.equal(isExternal(win32.join(repositoryRoot, 'payload')), false);
	assert.equal(isExternal('D:\\a\\Soundscaper\\sibling'), true);
});

test('Soundscaper build-result source scope excludes every Framescaper codec input', () => {
	assert.deepEqual(soundscaperProfessionalNativeSourceIdsForTarget('mac-arm64'), [
		'surge-xt', 'dexed', ...ORBITAMP_SOURCE_IDS, 'electron-node-api-headers', 'juce', 'clap', 'vst3-sdk', 'fst', 'vamp-plugin-sdk', 'ara-api', 'ara-library',
	]);
	assert.deepEqual(soundscaperProfessionalNativeSourceIdsForTarget('win-arm64'), [
		'surge-xt', 'dexed', ...ORBITAMP_SOURCE_IDS, 'electron-node-api-headers', 'juce', 'clap', 'vst3-sdk', 'fst', 'vamp-plugin-sdk', 'ara-api', 'ara-library', 'asio-sdk',
	]);
	assert.deepEqual(soundscaperProfessionalNativeSourceIdsForTarget('linux-x64'), [
		'surge-xt', 'dexed', ...ORBITAMP_SOURCE_IDS, 'electron-node-api-headers', 'juce', 'clap', 'vst3-sdk', 'fst', 'vamp-plugin-sdk', 'ara-api', 'ara-library', 'ladspa-sdk', 'lv2',
	]);
	assert.throws(() => soundscaperProfessionalNativeSourceIdsForTarget('mac-x64'), /target/u);
});

test('the packaged Electron smoke binds a separate exact addon-inventory receipt', () => {
	const request = {
		id: 'packaged-electron-utility-process-smoke',
		command: '/target/electron',
		args: ['--scenario=packaged-electron-utility-process-smoke'],
		expectedStatus: 0,
	};
	const result = { output: Buffer.from('{"status":"passed"}\n') };
	const receipts = soundscaperProfessionalNativePipelineSelfTestReceipts(request, result);
	assert.deepEqual(receipts.map(({ id }) => id), [
		'packaged-electron-utility-process-smoke',
		'addon-exact-backend-format-inventory',
	]);
	assert.equal(receipts[0].outputSha256, receipts[1].outputSha256);
	assert.notEqual(receipts[0].commandSha256, receipts[1].commandSha256);
});
test('self-test commands are closed, clean-HEAD authorities and refuse a changed implementation', async (context) => {
	const repositoryRoot = await mkdtemp(join(tmpdir(), 'soundscaper-pro-self-test-authority-'));
	context.after(() => rm(repositoryRoot, { recursive: true, force: true }));
	const authoritySources = [
		['scripts/self-test-soundscaper-professional-native-runtime.mjs', '#!/usr/bin/env node\nprocess.exitCode = 0;\n'], ['scripts/lib/soundscaper-ara-native-canary.mjs', 'export const canary = true;\n'],
		['scripts/self-test-soundscaper-delivery-fs.mjs', '#!/usr/bin/env node\nprocess.exitCode = 0;\n'],
		['scripts/lib/soundscaper-professional-packaged-app-authority.mjs', 'export const authority = true;\n'],
		['scripts/lib/soundscaper-native-test-runtime.mjs', 'export const runtime = true;\n'],
		['scripts/lib/soundscaper-professional-native-containment-probes.mjs', 'export const containment = true;\n'],
		['desktop/soundscaper-professional-linux-system-libraries.ts', 'export const libraries = true;\n'],
		['desktop/soundscaper-professional-linux-system-runtime.ts', 'export const runtime = true;\n'],
		['scripts/ci-install-professional-cmake.sh', '#!/usr/bin/env bash\n# authenticated CMake bootstrap\n'],
	];
	await Promise.all(['scripts/lib', 'desktop'].map((path) =>
		mkdir(join(repositoryRoot, path), { recursive: true })));
	await Promise.all(authoritySources.map(([path, source]) =>
		writeFile(join(repositoryRoot, path), source)));
	const driverPath = join(repositoryRoot, authoritySources[0][0]);
	execFileSync('git', ['init', '-q'], { cwd: repositoryRoot });
	execFileSync('git', ['add', '.'], { cwd: repositoryRoot });
	execFileSync('git', ['-c', 'user.name=Soundscaper Tests', '-c', 'user.email=test@soundscaper.invalid',
		'commit', '-qm', 'fixture'], { cwd: repositoryRoot });
	const sourceRevision = execFileSync('git', ['rev-parse', 'HEAD'], {
		cwd: repositoryRoot, encoding: 'utf8',
	}).trim();
	const outputRoot = await mkdtemp(join(tmpdir(), 'soundscaper-pro-self-test-output-'));
	context.after(() => rm(outputRoot, { recursive: true, force: true }));
	const packagedAppRoot = join(outputRoot, 'packaged-app');
	await packagedAppFixture(packagedAppRoot, sourceRevision);
	const plan = createAuthenticatedSoundscaperProfessionalNativeSelfTestPlan({
		repositoryRoot, sourceRevision, target: 'linux-x64',
		professionalInstallRoot: join(outputRoot, 'professional'),
		isolationInstallRoot: join(outputRoot, 'isolation'),
		runtimeRoot: join(outputRoot, 'runtime'),
		packagedAppRoot,
	});
	assert.equal(assertAuthenticatedSoundscaperProfessionalNativeSelfTestPlan(plan), plan);
	assert.deepEqual(plan.commands.map(({ id }) => id).sort(),
		requiredPipelineSoundscaperProfessionalNativeSelfTestIds('linux-x64'));
	assert(plan.commands.every(({ command, args }) => command === process.execPath
		&& args[1] === driverPath && args.includes('--target=linux-x64')
		&& args.some((value) => value.startsWith('--packaged-app-authority-sha256='))));
	assert.equal(plan.authority.packagedApp.sourceRevision, sourceRevision);
	assert.deepEqual(plan.authority.files.map(({ path }) => path), authoritySources.map(([path]) => path));
	assert.equal(plan.authority.files.at(-1).sha256, sha256(Buffer.from(authoritySources.at(-1)[1])));
	assert.throws(() => assertAuthenticatedSoundscaperProfessionalNativeSelfTestPlan({ ...plan }),
		/authenticated self-test plan/iu);
	await writeFile(driverPath, '#!/usr/bin/env node\nprocess.exitCode = 0; // changed\n');
	assert.throws(() => verifyAuthenticatedSoundscaperProfessionalNativeSelfTestPlan(plan),
		/changed.*clean HEAD|working tree/iu);
	assert.throws(() => createAuthenticatedSoundscaperProfessionalNativeSelfTestPlan({
		repositoryRoot, sourceRevision, target: 'linux-x64',
		professionalInstallRoot: join(outputRoot, 'professional'),
		isolationInstallRoot: join(outputRoot, 'isolation'),
		runtimeRoot: join(outputRoot, 'runtime'),
		packagedAppRoot,
	}), /clean.*HEAD|working tree/iu);
});

test('a build result binds installed payloads, closed dependencies, and passing self-tests', async (context) => {
	const fixture = await candidateFixture(context);
	const selfTests = [];
	const inspected = [];
	const candidate = await createSoundscaperProfessionalNativeBuildResult({
		...fixture.options,
		inspectDependencies: async ({ path }) => {
			inspected.push(path);
			return dependencyInspection(path, path.endsWith('soundscaper_professional_peer')
				? ['libowned.so', 'libc.so.6'] : ['libc.so.6']);
		},
		runSelfTest: async (request) => {
			selfTests.push(request);
			return { status: request.expectedStatus, stdout: `${request.id} passed\n`, stderr: '' };
		},
	});
	assert.deepEqual(selfTests.map(({ id, expectedStatus }) => ({ id, expectedStatus })), [
		{ id: 'm5f2-malformed-frame', expectedStatus: 125 },
		{ id: 'm5a1-malformed-frame', expectedStatus: 125 },
		{ id: 'delivery-filesystem-protocol', expectedStatus: 0 },
		{ id: 'launcher-refusal', expectedStatus: 125 },
	]);
	const m5f2 = selfTests.find(({ id }) => id === 'm5f2-malformed-frame');
	const m5a1 = selfTests.find(({ id }) => id === 'm5a1-malformed-frame');
	assert.equal(m5a1.command, m5f2.command);
	assert.deepEqual(m5a1.args, ['--vamp-analyzer']);
	assert.deepEqual([...m5a1.input], [0]);
	assert.equal(candidate.receipt.kind, 'soundscaper-professional-native-build-result');
	assert.equal(candidate.receipt.target, 'linux-x64');
	assert.deepEqual(candidate.receipt.isolation.runtimeClosure.map(({ path }) => path), [
		'payload/runtime/effects/OrbitAmp.vst3/Contents/x86_64-linux/OrbitAmp.so',
		'payload/runtime/effects/soundscaper_juce_effects.clap',
		'payload/runtime/instruments/Dexed.vst3/Contents/x86_64-linux/Dexed.so',
		'payload/runtime/instruments/Surge XT.vst3/Contents/x86_64-linux/Surge XT.so',
		'payload/runtime/libowned.so',
	]);
	assert(inspected.some((path) => path.endsWith('payload/runtime/libowned.so')),
		'the dependency closure must recursively inspect bundled libraries');
	assert.deepEqual(candidate.receipt.verificationChecks.map(({ kind }) => kind), [
		'build', 'self-test', 'toolchain', 'source-authentication',
		'installed-files', 'dependency-closure',
	]);
	const selfTestResult = candidate.receipt.verificationChecks
		.find(({ kind }) => kind === 'self-test').result;
	const buildResult = candidate.receipt.verificationChecks
		.find(({ kind }) => kind === 'build').result;
	const dependencyResult = candidate.receipt.verificationChecks
		.find(({ kind }) => kind === 'dependency-closure').result;
	assert.equal(buildResult.packagedAppAuthority.sourceRevision, SOURCE_REVISION);
	assert.equal(buildResult.packagedAppAuthority.target, 'linux-x64');
	assert.equal(selfTestResult.tests.every(({ status }) => status === 'passed'), true);
	assert.deepEqual(selfTestResult.tests.map(({ id }) => id).sort(),
		requiredSoundscaperProfessionalNativeSelfTestIds('linux-x64'));
	assert.deepEqual(dependencyResult.checks, [
		'ambient-dependency-refusal', 'recursive-inspection', 'rpath-refusal',
		'runtime-file-limit-refusal', 'symlink-refusal', 'undeclared-dependency-refusal',
	]);
	assert.deepEqual((await verifySoundscaperProfessionalNativeBuildResult({
		buildResultRoot: fixture.candidateRoot,
	})).receipt, candidate.receipt);
});

test('dependency closure rejects symlinks, ambient paths, bad RPATHs, and more than 128 files', async (context) => {
	const ambient = await candidateFixture(context);
	await assert.rejects(() => createSoundscaperProfessionalNativeBuildResult({
		...ambient.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path,
			path.endsWith('soundscaper_professional_peer') ? ['/opt/private/libowned.so'] : []),
		runSelfTest: passingSelfTest,
	}), /ambient runtime dependency/iu);
	const rpath = await candidateFixture(context);
	await assert.rejects(() => createSoundscaperProfessionalNativeBuildResult({
		...rpath.options,
		inspectDependencies: async ({ path }) => ({
			architecture: architectureReceipt('linux-x64'),
			imports: [], rpaths: path.endsWith('soundscaper_professional_peer') ? ['/tmp/runtime'] : [],
		}),
		runSelfTest: passingSelfTest,
	}), /undeclared native RPATH/iu);
	const linked = await candidateFixture(context);
	await symlink(join(linked.options.runtimeRoot, 'libowned.so'),
		join(linked.options.runtimeRoot, 'linked.so'));
	await assert.rejects(() => createSoundscaperProfessionalNativeBuildResult({
		...linked.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path, []),
		runSelfTest: passingSelfTest,
	}), /symbolic links/iu);
	const oversized = await candidateFixture(context);
	await Promise.all(Array.from({ length: 128 }, (_, index) =>
		writeFile(join(oversized.options.runtimeRoot, `extra-${String(index).padStart(3, '0')}.so`), 'x')));
	await assert.rejects(() => createSoundscaperProfessionalNativeBuildResult({
		...oversized.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path, []),
		runSelfTest: passingSelfTest,
	}), /exceeds 128 files/iu);
});

test('build-result creation refuses an undeclared imported library without publishing output', async (context) => {
	const fixture = await candidateFixture(context);
	await assert.rejects(() => createSoundscaperProfessionalNativeBuildResult({
		...fixture.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path,
			path.endsWith('soundscaper_professional_peer') ? ['libmissing.so'] : []),
		runSelfTest: async ({ expectedStatus }) => ({ status: expectedStatus, stdout: '', stderr: '' }),
	}), /undeclared runtime dependency.*libmissing\.so/iu);
	await assert.rejects(() => readFile(join(fixture.candidateRoot, 'build-result.json')), /ENOENT/u);
});

test('build-result creation refuses a wrong-architecture binary without publishing output', async (context) => {
	const fixture = await candidateFixture(context);
	await assert.rejects(() => createSoundscaperProfessionalNativeBuildResult({
		...fixture.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path, [], 'linux-arm64'),
		runSelfTest: passingSelfTest,
	}), /architecture receipt.*does not match linux-x64/iu);
	await assert.rejects(() => readFile(join(fixture.candidateRoot, 'build-result.json')), /ENOENT/u);
});

test('verification rejects every missing or tampered verification-check category', async (context) => {
	const fixture = await candidateFixture(context);
	await createSoundscaperProfessionalNativeBuildResult({
		...fixture.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path, []),
		runSelfTest: passingSelfTest,
	});
	const path = join(fixture.candidateRoot, 'build-result.json');
	const original = JSON.parse(await readFile(path, 'utf8'));
	await chmod(path, 0o600);
	for (const kind of original.verificationChecks.map(({ kind }) => kind)) {
		const tampered = structuredClone(original);
		tampered.verificationChecks.find((entry) => entry.kind === kind).result.tampered = true;
		await writeFile(path, canonicalJson(tampered));
		await assert.rejects(() => verifySoundscaperProfessionalNativeBuildResult({
			buildResultRoot: fixture.candidateRoot,
		}), new RegExp(kind, 'iu'));
	}
	const missing = structuredClone(original);
	missing.verificationChecks.pop();
	await writeFile(path, canonicalJson(missing));
	await assert.rejects(() => verifySoundscaperProfessionalNativeBuildResult({
		buildResultRoot: fixture.candidateRoot,
	}), /verification check inventory is incomplete/iu);
});

test('staging is no-overwrite and idempotent for one exact build result', async (context) => {
	const repository = await stagingRepository(context, 'soundscaper-pro-staging-');
	const stale = await candidateFixture(context);
	await createSoundscaperProfessionalNativeBuildResult({
		...stale.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path, []),
		runSelfTest: passingSelfTest,
	});
	await assert.rejects(() => stageSoundscaperProfessionalNativeBuildResult({
		buildResultRoot: stale.candidateRoot, repositoryRoot: repository.root,
	}), /source revision.*checked-out|checked-out.*source revision/iu);
	const fixture = await candidateFixture(context, 'linux-x64', repository.sourceRevision);
	await createSoundscaperProfessionalNativeBuildResult({
		...fixture.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path, []),
		runSelfTest: async ({ expectedStatus }) => ({ status: expectedStatus, stdout: 'passed', stderr: '' }),
	});
	const staged = await stageSoundscaperProfessionalNativeBuildResult({
		buildResultRoot: fixture.candidateRoot, repositoryRoot: repository.root,
	});
	assert.equal(staged.status, 'staged');
	const manifest = JSON.parse(await readFile(
		join(repository.root, 'config/soundscaper-professional-native-payload-manifest.json'), 'utf8',
	));
	const row = manifest.targets.find(({ id }) => id === 'linux-x64');
	assert.equal(row.status, 'built');
	assert.equal(row.blockedBy, null);
	assert.match(row.payload.path, /prebuilt\/linux-x64\/soundscaper_professional\.node$/u);
	assert.match(row.deliveryFilesystem.path,
		/prebuilt\/linux-x64\/soundscaper_delivery_fs$/u);
	assert.match(row.buildResult.path, /prebuilt\/linux-x64\/soundscaper-professional-native-build-result\.json$/u);
	assert.equal((await stageSoundscaperProfessionalNativeBuildResult({
		buildResultRoot: fixture.candidateRoot, repositoryRoot: repository.root,
	})).status, 'already-staged');
	await writeFile(join(fixture.candidateRoot, 'payload/soundscaper_professional.node'), 'changed');
	await assert.rejects(() => stageSoundscaperProfessionalNativeBuildResult({
		buildResultRoot: fixture.candidateRoot, repositoryRoot: repository.root,
	}), /digest|changed|authenticate/iu);
});

test('mac build results require, receipt-bind, and stage the OS audio codec addon while Linux is exactly null', async (context) => {
	const linux = await candidateFixture(context);
	const linuxCandidate = await createSoundscaperProfessionalNativeBuildResult({
		...linux.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path, [], 'linux-x64'),
		runSelfTest: passingSelfTest,
	});
	assert.equal(linuxCandidate.receipt.osAudioCodec, null);
	const repository = await stagingRepository(context, 'soundscaper-pro-mac-staging-');
	const mac = await candidateFixture(context, 'mac-arm64', repository.sourceRevision);
	const codecPath = join(mac.options.osAudioCodecInstallRoot, 'soundscaper_os_audio_codec.node');
	await rm(codecPath);
	await assert.rejects(() => createSoundscaperProfessionalNativeBuildResult({
		...mac.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path, [], 'mac-arm64'),
		runSelfTest: passingSelfTest,
	}), /OS audio codec|installed build-result input|ENOENT/iu);
	await writeFile(codecPath, 'os-codec');
	await assert.rejects(() => createSoundscaperProfessionalNativeBuildResult({
		...mac.options, macCodeSealResult: null,
		inspectDependencies: async ({ path }) => dependencyInspection(path, [], 'mac-arm64'),
		runSelfTest: passingSelfTest,
	}), /mac code-seal result/iu);
	const tamperedSeal = structuredClone(mac.options.macCodeSealResult);
	tamperedSeal.artifacts[0].sha256 = 'f'.repeat(64);
	await assert.rejects(() => createSoundscaperProfessionalNativeBuildResult({
		...mac.options, macCodeSealResult: tamperedSeal,
		inspectDependencies: async ({ path }) => dependencyInspection(path, [], 'mac-arm64'),
		runSelfTest: passingSelfTest,
	}), /mac code-seal result.*payload-misbound/iu);
	const candidate = await createSoundscaperProfessionalNativeBuildResult({ ...mac.options,
		inspectDependencies: async ({ path }) => dependencyInspection(path, [], 'mac-arm64'),
		runSelfTest: passingSelfTest,
	});
	assert.equal(candidate.receipt.osAudioCodec.path, 'payload/soundscaper_os_audio_codec.node');
	const codeSeal = candidate.receipt.verificationChecks.find(({ kind }) => kind === 'build').result.macCodeSeal;
	assert(codeSeal.schemaVersion === 1 && codeSeal.status === 'execution-checked');
	assert.deepEqual(codeSeal, mac.options.macCodeSealResult);
	for (const artifact of codeSeal.artifacts) {
		const peer = artifact.path === 'payload/soundscaper_professional_peer';
		assert.equal(artifact.libraryValidation.expectation, peer ? 'present' : 'absent');
		assert.equal(artifact.libraryValidation.entitlements?.path ?? null, peer
			? 'native/soundscaper-professional-host/soundscaper-professional-peer-entitlements.mac.plist' : null);
	}
	assert(candidate.receipt.verificationChecks.find(({ kind }) => kind === 'installed-files').result.files.some(({ path }) => path === candidate.receipt.osAudioCodec.path));
	await stageSoundscaperProfessionalNativeBuildResult({
		buildResultRoot: mac.candidateRoot, repositoryRoot: repository.root,
	});
	const manifest = JSON.parse(await readFile(join(repository.root, 'config/soundscaper-professional-native-payload-manifest.json'), 'utf8'));
	const row = manifest.targets.find(({ id }) => id === 'mac-arm64');
	assert.match(row.osAudioCodec.path, /prebuilt\/mac-arm64\/soundscaper_os_audio_codec\.node$/u);
	assert.equal(await readFile(join(repository.root, row.osAudioCodec.path), 'utf8'), 'os-codec');
});

test('a relocated macOS handoff retains build evidence and refuses another checkout or runtime test receipts', async (context) => {
	const mac = await candidateFixture(context, 'mac-arm64', SOURCE_REVISION);
	const { target, sourceRevision, packagedAppAuthority, buildPlanSha256, toolchainReceipt,
		sourceAuthentication, macCodeSealResult, buildSelfTests } = mac.options;
	const evidence = { target, sourceRevision, packagedAppAuthority, buildPlanSha256, toolchainReceipt,
		sourceAuthentication, macCodeSealResult, buildSelfTests: buildSelfTests.filter(({ id }) => id === 'os-audio-codec-ctest') };
	const compilerRoot = await mkdtemp(join(tmpdir(), 'macos-compile-'));
	const verificationRoot = await mkdtemp(join(tmpdir(), 'macos-verify-'));
	context.after(async () => {
		await Promise.all([compilerRoot, verificationRoot].map(root => rm(root, { recursive: true, force: true })));
	});
	await assert.rejects(writeSoundscaperProfessionalMacosHandoff(compilerRoot, { ...evidence, buildSelfTests }), /exactly one build-time test/u);
	await writeSoundscaperProfessionalMacosHandoff(compilerRoot, evidence);
	const file = await readFile(join(compilerRoot, 'macos-handoff.json'));
	await writeFile(join(verificationRoot, 'macos-handoff.json'), file);
	assert.deepEqual(await readSoundscaperProfessionalMacosHandoff(verificationRoot, SOURCE_REVISION), evidence);
	await assert.rejects(readSoundscaperProfessionalMacosHandoff(verificationRoot, '56'.repeat(20)), /checkout revision/u);
});

async function stagingRepository(context, prefix) {
	const root = await mkdtemp(join(tmpdir(), prefix));
	context.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(join(root, 'config'), { recursive: true });
	await writeFile(join(root, 'config/soundscaper-professional-native-payload-manifest.json'),
		await readFile(join(ROOT, 'config/soundscaper-professional-native-payload-manifest.json')));
	execFileSync('git', ['init', '-q'], { cwd: root });
	execFileSync('git', ['add', '.'], { cwd: root });
	execFileSync('git', [
		'-c', 'user.name=Soundscaper Tests', '-c', 'user.email=test@soundscaper.invalid',
		'commit', '-qm', 'staging fixture',
	], { cwd: root });
	return Object.freeze({
		root,
		sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
	});
}

async function candidateFixture(context, target = 'linux-x64', sourceRevision = SOURCE_REVISION) {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-pro-candidate-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const professionalInstallRoot = join(root, 'professional-install');
	const isolationInstallRoot = join(root, 'isolation-install');
	const runtimeRoot = join(root, 'runtime');
	const osAudioCodecInstallRoot = join(root, 'os-codec-install');
	const candidateRoot = join(root, 'candidate');
	const windows = target.startsWith('win-');
	const [profile, broker] = target.startsWith('linux-')
		? ['linux-v1.json', 'linux-broker-v1.json']
		: target === 'mac-arm64'
			? ['macos-v1.sb', 'macos-broker-v1.json']
			: ['windows-v1.json', 'windows-broker-v1.json'];
	for (const [path, contents] of [
		...bundledNativePlugins(target).map(plugin => [join(professionalInstallRoot, 'runtime', plugin.binaryPath), plugin.id]),
		[join(professionalInstallRoot, 'runtime/instrument-data/surge-xt/wavetables/Fixture.wt'), 'factory-table'],
		[join(professionalInstallRoot, 'soundscaper_professional.node'), 'addon'],
		...(target === 'win-x64' ? [[join(professionalInstallRoot, 'runtime/soundscaper_vst2_x86_peer.exe'), 'x86-peer']] : []),
		[join(professionalInstallRoot, `soundscaper_professional_peer${windows ? '.exe' : ''}`), 'peer'],
		[join(professionalInstallRoot, `soundscaper_delivery_fs${windows ? '.exe' : ''}`), 'delivery-fs'],
		[join(isolationInstallRoot,
			`bin/milestone5-native-isolation-launcher${windows ? '.exe' : ''}`), 'launcher'],
		[join(isolationInstallRoot, 'profiles', profile), '{"profile":"fixture"}\n'],
		[join(isolationInstallRoot, 'profiles', broker), '{"broker":"fixture"}\n'],
		[join(runtimeRoot, 'libowned.so'), 'runtime'],
		...(!target.startsWith('linux-')
			? [[join(osAudioCodecInstallRoot, 'soundscaper_os_audio_codec.node'), 'os-codec']] : []),
	]) {
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, contents);
	}
	const macCodeSealResult = target === 'mac-arm64'
		? await executeSoundscaperProfessionalNativeMacCodeSealPlan(
			createSoundscaperProfessionalNativeMacCodeSealPlan({
				target, professionalInstallRoot, isolationInstallRoot,
				osAudioCodecInstallRoot, runtimeRoot,
			}), {
				run: () => ({ status: 0, signal: null, stdout: '', stderr: '' }),
			},
		) : null;
	const toolchainReceipt = soundscaperProfessionalNativeToolchainFixture(target);
	return {
		candidateRoot,
		options: {
			buildResultRoot: candidateRoot,
			professionalInstallRoot,
			isolationInstallRoot,
			runtimeRoot,
			target,
			...(!target.startsWith('linux-') ? { osAudioCodecInstallRoot } : {}),
			sourceRevision,
			buildPlanSha256: BUILD_PLAN_SHA256,
			toolchainIdentity: soundscaperProfessionalNativeToolchainIdentity(toolchainReceipt),
			toolchainReceipt,
			packagedAppAuthority: packagedAppAuthority(target, sourceRevision),
			sourceAuthentication: sourceAuthentication(target),
			buildSelfTests: soundscaperProfessionalNativeBuildSelfTestsFixture(target),
			macCodeSealResult,
		},
	};
}

function dependencyInspection(path, imports, target = 'linux-x64') {
	return {
		architecture: target === 'win-x64' && path.endsWith('/runtime/soundscaper_vst2_x86_peer.exe')
			? { schemaVersion: 1, target, architecture: 'ia32', format: 'pe32', machine: 'IMAGE_FILE_MACHINE_I386' }
			: architectureReceipt(target),
		imports,
		rpaths: !target.startsWith('win-') && path.includes('soundscaper_professional_peer')
			? [target === 'mac-arm64' ? '@loader_path/runtime' : '$ORIGIN/runtime'] : [],
	};
}

function passingSelfTest({ expectedStatus }) { return { status: expectedStatus, stdout: 'passed', stderr: '' }; }


function sha256(value) {
	return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
	return `${JSON.stringify(value, null, '\t')}\n`;
}

function packagedAppAuthority(target, sourceRevision = SOURCE_REVISION) {
	return {
		schemaVersion: 1,
		kind: 'soundscaper-professional-packaged-electron-authority',
		target,
		sourceRevision,
		contentManifest: {
			path: 'package/resources/milestone-5-package-content.json',
			byteLength: 1,
			sha256: '5'.repeat(64),
			closureSha256: '6'.repeat(64),
		},
		executable: { path: 'package/Soundscaper', byteLength: 1, sha256: '7'.repeat(64) },
		rootFileCount: 2,
		rootTotalBytes: 2,
		rootClosureSha256: '8'.repeat(64),
	};
}

for (const withRuntimeClosure of [true, false]) test(`Windows x64 carries the x86 bridge with optional runtime closure=${withRuntimeClosure}`, async (context) => {
	const fixture = await candidateFixture(context, 'win-x64');
	const built = await createSoundscaperProfessionalNativeBuildResult({ ...fixture.options,
		runtimeRoot: withRuntimeClosure ? fixture.options.runtimeRoot : null,
		inspectDependencies: async ({ path }) => dependencyInspection(path, [], 'win-x64'),
		runSelfTest: async (request) => ({ status: request.expectedStatus, stdout: 'passed', stderr: '' }),
	});
	assert.equal(built.receipt.isolation.runtimeClosure.filter(({ path }) => path === 'payload/runtime/soundscaper_vst2_x86_peer.exe').length, 1);
	assert.ok(requiredSoundscaperProfessionalNativeSelfTestIds('win-x64').includes('windows-x86-vst2-bridge'));
	assert.ok(!requiredSoundscaperProfessionalNativeSelfTestIds('win-arm64').includes('windows-x86-vst2-bridge'));
	await verifySoundscaperProfessionalNativeBuildResult({ buildResultRoot: fixture.candidateRoot });
});

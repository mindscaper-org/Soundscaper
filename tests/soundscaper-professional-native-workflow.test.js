/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { extractJob, readWorkflow } from './helpers/workflow-jobs.js';

const ROOT = new URL('../', import.meta.url);

test('reusable professional-native workflow produces five verified build results', async () => {
	const source = await readFile(new URL(
		'.github/workflows/soundscaper-professional-native-build.yml', ROOT,
	), 'utf8');
	const harness = await readFile(new URL('.github/actions/prepare-soundscaper-native-harness/action.yml', ROOT), 'utf8');
	assert.match(source, /workflow_call:/u);
	for (const [target, runner, platform, arch] of [
		['linux-x64', 'ubuntu-22.04', 'linux', 'x64'],
		['linux-arm64', 'ubuntu-24.04-arm', 'linux', 'arm64'],
		['win-x64', 'windows-2025', 'win', 'x64'],
		['win-arm64', 'windows-11-arm', 'win', 'arm64'],
	]) {
		const row = [`target: ${target}`, `runner: ${runner}`, `platform: ${platform}`, `arch: ${arch}`]
			.join('\\n\\s+');
		assert.equal([...source.matchAll(new RegExp(row, 'gu'))].length, 1);
	}
	assert.match(harness, /SOUNDSCAPER_NATIVE_HARNESS_PREPARATION: 'true'/u);
	assert.match(harness, /bash scripts\/ci-electron-builder\.sh[\s\S]*--publish never/u);
	assert.match(source, /name: soundscaper-professional-native-build-result-mac-arm64/u);
	assert.match(source, /build-soundscaper-professional-native\.mjs/u);
	assert.match(source, /stage-soundscaper-professional-native-build-result\.mjs/u);
	assert.match(source, /soundscaper-professional-native-build-result-\$\{\{ matrix\.target \}\}/u);
	assert.doesNotMatch(source, /signing-identity|certificate|notari[sz]/iu);
	assert.doesNotMatch(source,
		/promot|Developer ID|SIGNING_CERTIFICATE|SIGNING_PASSWORD|SOUNDSCAPER_MAC_SIGNING_IDENTITY|import-codesign-certs/iu);
	assert.doesNotMatch(source, /secrets:/u);
	assert.doesNotMatch(source, /tooling_node_arch/u);
	assert.match(source, /architecture: \$\{\{ matrix\.node_arch \}\}/u);
	assert.match(source, /kernel\.apparmor_restrict_unprivileged_userns=0/u);
	assert.match(source, /Install authenticated CMake for the Ubuntu 22\.04 baseline\n\s+if: matrix\.target == 'linux-x64'\n\s+run: bash scripts\/ci-install-professional-cmake\.sh/u);
	assert.match(source, /Allow unprivileged user namespaces for the native isolation launcher\n\s+if: matrix\.target == 'linux-arm64'/u);
	for (const [, ref] of `${source}\n${harness}`.matchAll(/uses:\s+actions\/[a-z-]+@(\S+)/gu)) {
		assert.match(ref, /^[a-f\d]{40}$/u);
	}
});

test('Windows checks the GPU CMake recipes before the expensive desktop harness build', async () => {
	const source = await readFile(new URL('.github/workflows/soundscaper-professional-native-build.yml', ROOT), 'utf8');
	const start = source.indexOf('- name: Verify Windows GPU CMake recipes');
	assert.ok(start > source.indexOf('- run: npm ci'));
	const check = source.slice(start, source.indexOf('\n      - ', start + 1));
	assert.match(check, /if: runner\.os == 'Windows'/u);
	assert.match(check, /tests\/desktop-assistance-gpu-cmake\.test\.ts/u);
	assert.match(check, /tests\/desktop-assistance-sherpa-cmake\.test\.ts/u);
	assert.match(check, /tests\/desktop-assistance-vulkan-cmake\.test\.ts/u);
	assert.ok(start < source.indexOf('- name: Build a non-publishable Electron self-test harness'));
});

test('macOS verification consumes the sealed handoff on an independent runner before publishing a result', async () => {
	const workflow = await readWorkflow('soundscaper-professional-native-build.yml');
	const build = extractJob(workflow, 'build-macos');
	const verify = extractJob(workflow, 'verify-macos');
	const previewPackage = extractJob(await readWorkflow('desktop-preview.yml'), 'package');
	assert.match(build, /runs-on: macos-26/u);
	assert.match(build, /architecture: arm64/u);
	assert.match(build, /MACOSX_DEPLOYMENT_TARGET: '15\.0'/u);
	assert.match(build, /--phase=prepare-macos/u);
	assert.match(build, /tar --format pax --options pax:hdrcharset=BINARY -cf[\s\S]*?shasum -a 256/u);
	assert.match(build, /name=soundscaper-professional-macos-handoff-%s/u);
	assert.doesNotMatch(build, /name: soundscaper-professional-native-build-result/u);
	assert.match(verify, /needs: build-macos/u);
	assert.match(verify, /runs-on: macos-26/u);
	assert.match(verify, /architecture: arm64/u);
	assert.match(verify, /needs\.build-macos\.outputs\.handoff-sha256/u);
	assert.match(verify, /needs\.build-macos\.outputs\.handoff-name/u);
	assert.match(verify, /shasum -a 256[\s\S]*?tar -xf[\s\S]*?--phase=verify-macos/u);
	assert.match(verify, /stage-soundscaper-professional-native-build-result\.mjs[\s\S]*?await authenticateProfessionalNativeBuildOverlay\([\s\S]*?name: soundscaper-professional-native-build-result-mac-arm64/u);
	assert.match(previewPackage, /name: Build the authenticated target-native OS audio codec host\n[^\n]*\n\s+env:\n\s+MACOSX_DEPLOYMENT_TARGET:.*'15\.0'/u);
});

test('regular quality checks run the GPU CMake preflight on both Windows architectures', async () => {
	const source = await readFile(new URL('.github/workflows/quality-suites.yml', ROOT), 'utf8');
	const job = source.slice(source.indexOf('\n  native-platform-compile:'), source.indexOf('\n  tests:'));
	const start = job.indexOf('- name: Verify Windows GPU CMake recipes');
	assert.ok(start > job.indexOf('run: npm ci'));
	const check = job.slice(start, job.indexOf('\n      - ', start + 1));
	assert.match(check, /if: runner\.os == 'Windows'/u);
	for (const fixture of ['gpu', 'sherpa', 'vulkan']) {
		assert.ok(check.includes(`tests/desktop-assistance-${fixture}-cmake.test.ts`));
	}
	for (const runner of ['windows-2025', 'windows-11-arm']) assert.ok(job.includes(`runner: ${runner}`));
	assert.ok(start < job.indexOf('- name: Build and test the authenticated target-native OS audio codec host'));
});

test('dispatchable native-build workflow produces results without promotion controls', async () => {
	const source = await readFile(new URL(
		'.github/workflows/soundscaper-professional-native-build-run.yml', ROOT,
	), 'utf8');
	assert.match(source, /workflow_dispatch:/u);
	assert.match(source, /soundscaper-professional-native-build\.yml/u);
	assert.doesNotMatch(source, /promot|signing|certificate|secrets: inherit/iu);
});

test('every professional-native source producer authenticates once before uploading only pinned archives', async () => {
	for (const [workflow, job] of [
		['desktop-nightly-tests.yml', 'professional-native-source'],
		['desktop-preview.yml', 'professional-native-source'],
		['soundscaper-stable-1.yml', 'professional-source'],
		['soundscaper-professional-native-build-run.yml', 'source-cache'],
	]) {
		const source = extractJob(await readWorkflow(workflow), job);
		const upload = source.indexOf('uses: actions/upload-artifact@');
		assert.ok(upload > 0, workflow);
		const scopeLines = source.slice(0, upload).split('\n').filter(line => line.includes('--soundscaper-professional'));
		assert.equal(scopeLines.length, 1, workflow);
		assert.doesNotMatch(scopeLines[0], /--check/u, workflow);
		assert.match(source.slice(upload), /\*\/\*\.tar\.gz[\s\S]*?\*\/\*\.zip[\s\S]*?compression-level: 0/u, workflow);
	}
});

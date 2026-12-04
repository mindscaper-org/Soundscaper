/* SPDX-License-Identifier: AGPL-3.0-only */

import { lstat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
	canonicalJson, canonicalRegularFile, closedRecord, deepFreeze, digestValue,
	normalizeSourceAuthentication, revision,
} from './soundscaper-professional-native-build-result-contract.mjs';
import { validateSoundscaperProfessionalNativeToolchainReceipt } from './soundscaper-professional-native-toolchain.mjs';
import { validateSoundscaperProfessionalPackagedAppAuthority } from './soundscaper-professional-packaged-app-authority.mjs';

const HANDOFF_NAME = 'macos-handoff.json';
const MAXIMUM_HANDOFF_BYTES = 1024 * 1024;
const TARGET = 'mac-arm64';

export async function writeSoundscaperProfessionalMacosHandoff(workRoot, evidence) {
	const handoff = { schemaVersion: 1, evidence };
	validateHandoff(handoff, evidence.sourceRevision);
	await writeFile(resolve(workRoot, HANDOFF_NAME), canonicalJson(handoff), { flag: 'wx', mode: 0o400 });
}

export async function readSoundscaperProfessionalMacosHandoff(workRoot, sourceRevision) {
	const path = resolve(workRoot, HANDOFF_NAME);
	const metadata = await lstat(path);
	if (metadata.size > MAXIMUM_HANDOFF_BYTES) throw new RangeError('The macOS native handoff exceeds its byte bound.');
	const bytes = await canonicalRegularFile(path, 'macOS native handoff');
	const handoff = JSON.parse(bytes.toString('utf8'));
	if (!bytes.equals(canonicalJson(handoff))) throw new Error('The macOS native handoff is not canonical JSON.');
	return validateHandoff(handoff, sourceRevision);
}

function validateHandoff(handoff, sourceRevision) {
	closedRecord(handoff, ['schemaVersion', 'evidence'], 'macOS native handoff');
	const { evidence } = handoff;
	closedRecord(evidence, [
		'target', 'sourceRevision', 'buildPlanSha256', 'packagedAppAuthority', 'toolchainReceipt',
		'sourceAuthentication', 'buildSelfTests', 'macCodeSealResult',
	], 'macOS native handoff evidence');
	if (handoff.schemaVersion !== 1 || evidence.target !== TARGET || evidence.sourceRevision !== revision(sourceRevision)) {
		throw new Error('The macOS native handoff does not match the target and checkout revision.');
	}
	digestValue(evidence.buildPlanSha256, 'macOS native handoff build plan');
	normalizeSourceAuthentication(evidence.sourceAuthentication, TARGET);
	const authority = validateSoundscaperProfessionalPackagedAppAuthority(evidence.packagedAppAuthority);
	const toolchain = validateSoundscaperProfessionalNativeToolchainReceipt(evidence.toolchainReceipt);
	if (authority.target !== TARGET || authority.sourceRevision !== sourceRevision || toolchain.target !== TARGET
		|| evidence.macCodeSealResult?.target !== TARGET || evidence.macCodeSealResult.status !== 'execution-checked') {
		throw new Error('The macOS native handoff has misbound build evidence.');
	}
	if (!Array.isArray(evidence.buildSelfTests) || evidence.buildSelfTests.length !== 1) {
		throw new Error('The macOS native handoff must carry exactly one build-time test receipt.');
	}
	const [test] = evidence.buildSelfTests;
	closedRecord(test, ['id', 'status', 'commandSha256', 'outputSha256'], 'macOS compile self-test');
	if (test.id !== 'os-audio-codec-ctest' || test.status !== 'passed') {
		throw new Error('The macOS native handoff is missing its passing OS codec test.');
	}
	digestValue(test.commandSha256, 'macOS compile self-test command');
	digestValue(test.outputSha256, 'macOS compile self-test output');
	return deepFreeze(evidence);
}

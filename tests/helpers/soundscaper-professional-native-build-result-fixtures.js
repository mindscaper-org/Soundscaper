/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';

import {
	requiredSoundscaperProfessionalNativeSelfTestIds, soundscaperProfessionalNativeSourceIdsForTarget,
} from '../../scripts/lib/soundscaper-professional-native-build-result.mjs';
import { createSoundscaperProfessionalNativeToolchainReceipt } from '../../scripts/lib/soundscaper-professional-native-toolchain.mjs';

export function soundscaperProfessionalNativeBuildSelfTestsFixture(target) {
	const candidateExecuted = new Set([
		'm5f2-malformed-frame', 'm5a1-malformed-frame', 'launcher-refusal',
		'delivery-filesystem-protocol',
		'closure-recursive-inspection', 'closure-symlink-refusal',
		'closure-ambient-dependency-refusal', 'closure-rpath-refusal',
		'closure-undeclared-dependency-refusal', 'closure-runtime-file-limit-refusal',
	]);
	return requiredSoundscaperProfessionalNativeSelfTestIds(target)
		.filter((id) => !candidateExecuted.has(id))
		.map((id) => ({
			id,
			status: 'passed',
			commandSha256: sha256(`command:${id}`),
			outputSha256: sha256(`output:${id}`),
		}));
}

export function soundscaperProfessionalNativeSourceAuthenticationFixture(target) {
	return {
		schemaVersion: 1,
		status: 'authenticated',
		sources: soundscaperProfessionalNativeSourceIdsForTarget(target).map((id, index) => ({
			id,
			authenticationStatus: 'authenticated',
			archiveEvidence: { byteLength: index + 1, sha256: sha256(`archive:${index}`) },
			extractedTreeEvidence: {
				algorithm: 'framescaper-portable-source-tree-sha256-v1',
				fileCount: index + 1,
				sha256: sha256(`tree:${index}`),
			},
		})),
	};
}

export function soundscaperProfessionalNativeToolchainFixture(target) {
	const [platform, architecture] = target.split('-');
	const systemName = platform === 'linux' ? 'Linux' : platform === 'mac' ? 'Darwin' : 'Windows';
	const systemProcessor = architecture === 'x64' ? 'x86_64' : 'arm64';
	const generator = platform === 'win' ? 'Visual Studio 17 2022' : 'Ninja';
	const generatorPlatform = platform === 'win' ? architecture === 'x64' ? 'x64' : 'ARM64' : '';
	const identity = {
		cmakeVersion: '4.2.1', generator, generatorPlatform, systemName, systemProcessor,
		osxArchitectures: platform === 'mac' ? 'arm64' : '',
		cCompiler: { id: platform === 'win' ? 'MSVC' : 'Clang', version: '19.44.1' },
		cxxCompiler: { id: platform === 'win' ? 'MSVC' : 'Clang', version: '19.44.1' },
	};
	return createSoundscaperProfessionalNativeToolchainReceipt({
		target, professional: identity, isolation: structuredClone(identity),
		osAudioCodec: platform === 'linux' ? null : {
			cmake: '4.2.1', cxxCompilerId: platform === 'win' ? 'MSVC' : 'Clang',
			cxxCompilerVersion: '19.44.1', generator, systemName, systemProcessor,
		},
	});
}

function sha256(value) {
	return createHash('sha256').update(value).digest('hex');
}

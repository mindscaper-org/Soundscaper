/* SPDX-License-Identifier: AGPL-3.0-only */

import { ORBITAMP_SOURCE_IDS } from '../desktop/bundled-native-plugins.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { create as createTar } from 'tar';

import {
	MILESTONE_5_NATIVE_SOURCE_IDS,
	auditMilestone5NativeSourceAcquisitions,
	auditMilestone5NativeSourceAcquisitionsForProducts,
	authenticateMilestone5NativeSourceInput,
	isAuditedMilestone5NativeSourceAcquisitions,
	readMilestone5NativeSourceAcquisitions,
	removeMilestone5NativeSourceSnapshot,
	requireMilestone5NativeSource,
	snapshotMilestone5NativeSourceInput,
	verifyMilestone5NativeSourceInput,
} from '../scripts/lib/milestone-5-native-source-acquisitions.mjs';
import { collectExtractedSourceTree } from '../native/framescaper-media-host/build/source-authentication.mjs';

const repositoryRoot = resolve(import.meta.dirname, '..');
const EXPECTED_PINS = {
	'orbit-amp': ['0.10.1', '950abb97a3e80e2ccb71a9578f6ccd490eea92cb', 100652664,
		'e7fe94b8fe85264c338be7ba6cb4734729a001da1e6cfc050e7b58616af23adb'],
	'orbit-juce': ['8.0.17-security', 'dabd5ad13cd869cba41046947fffc8e5ce5cd662', 22909946,
		'302949ee39f8fce798ee2bbd30445f8f31a4ecf4643463c68c54882020e16c13'],
	'orbit-core': ['0.62.0', '8b6a7a9f6c22ff526bbd97aaf6abfb9ce1c2616d', 1979807,
		'c0c7301c6e66a0fb48de5749892d7028ec64a9734ce71947e98a688132115b0a'],
	'orbit-guitar': ['0.8.0', '4024077e79e917c8b31e5c7529af37165394228b', 662368,
		'cae81da6fae2fdf2fd4cd842ad24498682cca154c780b64932dc95546490828c'],
	'orbit-appkit': ['0.23.0', '6c9e22b0ec544166ca629b38283642d22bd07234', 1868915,
		'b2a38b6d237496a6e6d0cd091ffde62d522ff9ff30b860d4296214cfdcfe94c2'],
	'orbit-cab-ir': ['0.4.0', '8bb3fe88d87b2b6abc8df63ed3e736a43c76caa2', 17050427,
		'01b3bfc98ef76f847999b8de4ceaf9707afc9d541cd5f12d8a788b7d758adcc0'],
	'orbit-nam-core': ['0.5.4', '1f42f88535884450104b8711d7595019afa0495b', 794185,
		'ac10cdabb0a7408e660d5cc403d1260c966bc839b5b5bb71511b663ca6e4a0cf'],
	'orbit-eigen': ['5.0.1', 'bc3b39870ecb690a623a3f49149a358b95c5781d', 2969440,
		'5f6557d1aca6e959a4b955c55f2935261fd30de59c0c79e35bc6d5cbe1de22d1'],
	'orbit-namz': ['5.0.0', '717ca2dc34cc712075abc77c613c507ee8bc8727', 254528,
		'3962e07c672f1bddc77fb587a8842fb921fcc6544068372297c0213471e82bc1'],
	'orbit-toml': ['0.3.0', '6a80df63e3df2950c8d7150f7d525badbdf39e25', 969868,
		'ae3cebcfc231de8075b06a9a7c915e3d71f1d326172785776b57aaa541f6b8eb'],
	'orbit-webp': ['1.6.0', '4fa21912338357f89e4fd51cf2368325b59e9bd9', 3834766,
		'923f3382a47a2af185c3240c954cf004428b237bd7317413a95146d01eb4b94b'],
	'orbit-json': ['3.11.3', '9cca280a4d0ccf0c08f47a99aa71d1b0e52f8d03', 8054631,
		'0dbc5e40a01ff142e7e68c03e85247a4dcede2f592d12d3677dee3664d17975a'],
	'orbit-clap-extensions': ['6bde108329ff', '6bde108329ff9fc24404b79b8b397261a75cf6a8', 72162,
		'23e4594ecb5f76b1b121d2746c0e68e9e484134e495d8e0a894f8f5a0a9c54ae'],
	'orbit-clap': ['29ffcc273be7', '29ffcc273be7c7c651f6c9953b99e69700e2387a', 2354035,
		'f8c9aaf318b00e989111630b4cf1118b235bec2059904c3cd1806e71b8e37ff0'],
	'orbit-clap-helpers': ['a61bcdf0ecc2', 'a61bcdf0ecc2c8db1e80bfe8bf9cb7e8d9fd2bbc', 43714,
		'48d24c9ad5e22b36040c500198a979aa25d2d7005d76f98a9edbbee0b86a102d'],
	'surge-xt': ['1.3.4', 'f7b97c682ade0b87da85ca5968b63d5c7c98e68d', 319327963,
		'd4b8f595a0595205ddd63eacadd23a0be33df46affc83afe9eafff7018990d55'],
	dexed: ['1.1.0', 'fea2f0f0f2c397799f59b27eb11c038cd34b22c5', 42889987,
		'894a83f89e68ef551d43581b9f0d211fa2f3f9f243d872138ac997c50ead6040'],
	'electron-node-api-headers': ['45.2.3', null, 350118,
		'5300f8e7965734f7cc1aec0c89ce8c0b68644129b858fb0a530ebbd9cd4a4284'],
	juce: ['9.0.1', 'e18f7f506c0b96f2c738a0bcd7fe6467a5005ad8', 23609832,
		'1c43b675dcf3c99889fed6f68317873048b15449455974e22859275f17b2e69b'],
	clap: ['1.2.4', '00113aabdccf69c2e27ac269c35b369770e8fa73', 2351103,
		'0f937070e51d3ead11316e757995662a3ea846f81573e720b8e8f7fb63a03a35'],
	fst: ['0.177.0', '30f49e6fe97cb822eaadcc6e1ae9941d004bff54', 128915,
		'68851e19cdd81350cac3f102bc1a691ae3a14f80ea6b736cd4a1dafcb06a1898'],
	'vst3-sdk': ['3.8.0_build_66', '9fad9770f2ae8542ab1a548a68c1ad1ac690abe0', 325954,
		'121e1063962aea6e02817fec6bd3066162e22f262904c00b4be4e8a1fb3f826b'],
	'vamp-plugin-sdk': ['2.10.0', '67adfc2bf9486912a0fce5123cf54360ea2678bc', 313354,
		'aeaf3762a44b148cebb10cde82f577317ffc9df2720e5445c3df85f3739ff75f'],
	'ara-api': ['2.3.0', '65ec5c43b943a48cb5446f448a0492db6af8534b', 1903668,
		'cb4b2af9899095180186383bb1ca564e303bc51d5791b707c575282f263e796e'],
	'ara-library': ['2.3.0', 'd18a6a5e489816316be84a9de0eaf7307bc1abe4', 2030466,
		'691b673d02db79d749b1032125bce1d15200cf76ff180b0541bf1df4830c81cf'],
	'asio-sdk': ['2.3.4', null, 8910208,
		'd5ebf0c20dd2c5f43771fd0c1418f4b361bf52434ee670097cfa6b3a335e2eca'],
	'ladspa-sdk': ['1.17', null, 71053,
		'27d24f279e4b81bd17ecbdcc38e4c42991bb388826c0b200067ce0eb59d3da5b'],
	lv2: ['1.18.10', '0bcde338db1c63bbc503b4d1f6d7b55ed43154af', 299434,
		'38d515cf1cb95d6f7d0191b8e383cbd95975a1ccec082d4e729eece7ec6a0c3e'],
	x264: ['stable-b35605ac', 'b35605ace3ddf7c1a5d67a2eb553f034aef41d55', 1040327,
		'cd71a7515b0e9a012e1ac9b1f8415bebcaf6fc97d4db32286642ac4c0fbe24f9'],
	x265: ['4.2', 'e444744c03978c1fb4e037168967020cf2648427', 1833442,
		'40b1ea0453e0309f0eba934e0ddf533f8f6295966679e8894e8f1c1c8d5e1210'],
	libvpx: ['1.16.0', '1024874c5919305883187e2953de8fcb4c3d7fa6', 5635379,
		'7a479a3c66b9f5d5542a4c6a1b7d3768a983b1e5c14c60a9396edc9b649e015c'],
	'svt-av1': ['4.2.0', '9292ec8e32bce26f781f277ec8739b53426c4300', 11070537,
		'c7b13c4a84bd3751aa35fcc72be13e6875467e7c2216879251a486e5b1e4e740'],
	libopus: ['1.6', 'a8b13e40d751c7b40833b94fc9437c5c3439da89', 36317446,
		'b7637334527201fdfd6dd6a02e67aceffb0e5e60155bbd89175647a80301c92c'],
	zlib: ['1.3.1', '51b7f2abdade71cd9bb0e7a373ef2610ec6f9daf', 1512791,
		'9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23'],
};
const EXPECTED_LICENSE_SELECTIONS = {
	'orbit-amp': 'AGPL-3.0-only',
	'orbit-juce': 'AGPL-3.0-only',
	'orbit-core': 'AGPL-3.0-or-later',
	'orbit-guitar': 'AGPL-3.0-or-later',
	'orbit-appkit': 'AGPL-3.0-or-later',
	'orbit-cab-ir': 'AGPL-3.0-or-later',
	'orbit-nam-core': 'MIT',
	'orbit-eigen': 'MPL-2.0',
	'orbit-namz': 'MIT',
	'orbit-toml': 'MIT',
	'orbit-webp': 'BSD-3-Clause',
	'orbit-json': 'MIT',
	'orbit-clap-extensions': 'MIT',
	'orbit-clap': 'MIT',
	'orbit-clap-helpers': 'MIT',
	'surge-xt': 'GPL-3.0-or-later', dexed: 'GPL-3.0-or-later',
	'electron-node-api-headers': 'MIT',
	juce: 'AGPL-3.0-only',
	clap: 'MIT',
	'vst3-sdk': 'MIT',
	fst: 'GPL-3.0-or-later',
	'vamp-plugin-sdk': 'BSD-3-Clause',
	'ara-api': 'Apache-2.0', 'ara-library': 'Apache-2.0',
	'asio-sdk': 'GPL-3.0-only',
	'ladspa-sdk': 'LGPL-2.1-or-later',
	lv2: 'ISC',
	x264: 'GPL-2.0-or-later',
	x265: 'GPL-2.0-or-later',
	libvpx: 'BSD-3-Clause', 'svt-av1': 'BSD-3-Clause-Clear',
	libopus: 'BSD-3-Clause',
	zlib: 'Zlib',
};

test('milestone-5 source packet pins and test-enables every native dependency', () => {
	const register = readMilestone5NativeSourceAcquisitions(repositoryRoot);

	assert.equal(register.schemaVersion, 1);
	assert.deepEqual(register.sources.map(({ id }) => id), MILESTONE_5_NATIVE_SOURCE_IDS);
	assert.equal(new Set(register.sources.map(({ id }) => id)).size, register.sources.length);
	for (const source of register.sources) {
		assert.deepEqual([
			source.version, source.git.commit, source.archive.byteLength, source.archive.sha256,
		], EXPECTED_PINS[source.id], source.id);
		assert.equal(source.licenseSelection, EXPECTED_LICENSE_SELECTIONS[source.id], source.id);
		assert.equal(source.authenticationStatus, 'pinned-metadata');
		assert.match(source.archive.url, /^https:\/\//u, source.id);
		assert.match(source.archive.fileName, /\.(?:tar\.gz|zip)$/u, source.id);
		assert.equal(source.extractedTree.algorithm, 'framescaper-portable-source-tree-sha256-v1');
		assert.ok(source.extractedTree.fileCount > 0, source.id);
		assert.match(source.extractedTree.sha256, /^[a-f\d]{64}$/u, source.id);
		assert.equal(source.activationStatus, 'accepted', source.id);
		assert.equal(source.blockedBy, null, `${source.id} is test-enabled and cannot still name a blocker`);
		assert.ok(source.license.length > 0, source.id);
		assert.ok(source.uses.length > 0, source.id);
	}

	assert.equal(requireMilestone5NativeSource(register, 'juce').version, '9.0.1');
	assert.deepEqual(requireMilestone5NativeSource(register, 'juce').uses, [
		'native-audio-backends', 'vst3-host', 'vst2-host', 'audio-unit-host', 'lv2-host', 'ladspa-effect-host',
	]);
	assert.equal(requireMilestone5NativeSource(register, 'electron-node-api-headers').version, '45.2.3');
	assert.equal(requireMilestone5NativeSource(register, 'clap').version, '1.2.4');
	assert.equal(requireMilestone5NativeSource(register, 'vst3-sdk').version, '3.8.0_build_66');
	assert.equal(requireMilestone5NativeSource(register, 'asio-sdk').version, '2.3.4');
	assert.equal(requireMilestone5NativeSource(register, 'lv2').version, '1.18.10');
	assert.equal(requireMilestone5NativeSource(register, 'x265').version, '4.2');
	assert.equal(requireMilestone5NativeSource(register, 'libvpx').version, '1.16.0');
	assert.equal(requireMilestone5NativeSource(register, 'libopus').version, '1.6');
	assert.equal(requireMilestone5NativeSource(register, 'zlib').version, '1.3.1');

	assert.deepEqual(register.delegatedSources.map(({ id }) => id), [
		'boost-multiprecision',
		'ffmpeg',
		'ffmpeg-external-libraries',
		'openfx',
		'pipewire-public-headers',
	]);
	for (const source of register.delegatedSources) {
		assert.ok(readFileSync(join(repositoryRoot, source.manifestPath)).byteLength > 0, source.id);
	}
});

test('an absent source cache is not materialized and cannot inherit checked-in authentication prose', () => {
	const audit = auditMilestone5NativeSourceAcquisitions(repositoryRoot, null);
	assert.equal(isAuditedMilestone5NativeSourceAcquisitions(audit), true);
	assert.equal(isAuditedMilestone5NativeSourceAcquisitions(structuredClone(audit)), false);
	assert.equal(audit.status, 'not-materialized');
	assert.equal(audit.cacheRoot, null);
	assert.ok(audit.sources.every(({ authenticationStatus, authenticationBlockedBy }) => (
		authenticationStatus === 'not-materialized' && authenticationBlockedBy.length > 0
	)));
});

test('Soundscaper source audit excludes every deferred Framescaper native input', () => {
	const audit = auditMilestone5NativeSourceAcquisitionsForProducts(
		repositoryRoot,
		['soundscaper'],
		null,
	);
	assert.deepEqual(audit.sources.map(({ id }) => id), [
		'surge-xt', 'dexed', ...ORBITAMP_SOURCE_IDS, 'electron-node-api-headers', 'juce', 'clap', 'vst3-sdk', 'fst', 'vamp-plugin-sdk', 'ara-api', 'ara-library',
		'asio-sdk', 'ladspa-sdk', 'lv2',
	]);
	assert.deepEqual(audit.delegatedSources, []);
	assert.deepEqual(Object.keys(audit.inputDigests), [
		'config/milestone-5-native-source-acquisitions.json',
	]);
	assert.ok(!audit.sources.some(({ id }) => [
		'x264', 'x265', 'libvpx', 'svt-av1', 'libopus', 'zlib',
	].includes(id)));
});

test('source authentication binds one exact archive and extracted tree and rechecks mutable inputs', (context) => {
	const root = mkdtempSync(join(tmpdir(), 'soundscaper-m5-source-witness-'));
	try {
		const sourceRoot = join(root, 'source');
		mkdirSync(join(sourceRoot, 'include'), { recursive: true });
		writeFileSync(join(sourceRoot, 'README.md'), 'fixture source\n');
		writeFileSync(join(sourceRoot, 'include/api.h'), 'fixture api\n');
		const tree = collectExtractedSourceTree(sourceRoot);
		const archiveName = 'juce-fixture.tar.gz';
		const archivePath = join(root, archiveName);
		createTar({ cwd: root, file: archivePath, gzip: true, sync: true }, ['source']);
		const archiveBytes = readFileSync(archivePath);
		const register = structuredClone(readMilestone5NativeSourceAcquisitions(repositoryRoot));
		const juce = register.sources.find(({ id }) => id === 'juce');
		juce.archive.fileName = archiveName;
		juce.archive.byteLength = archiveBytes.byteLength;
		juce.archive.sha256 = sha256(archiveBytes);
		juce.extractedTree = {
			algorithm: tree.algorithm,
			fileCount: tree.fileCount,
			sha256: tree.sha256,
		};
		const manifestPath = join(root, 'register.json');
		writeFileSync(manifestPath, `${JSON.stringify(register, null, 2)}\n`);
		const witness = authenticateMilestone5NativeSourceInput({
			repositoryRoot,
			manifestPath,
			sourceId: 'juce',
			archivePath,
			sourceRoot,
		});
		assert.equal(witness.id, 'juce');
		assert.equal(witness.archive.sha256, sha256(archiveBytes));
		const verified = verifyMilestone5NativeSourceInput(witness);
		assert.equal(verified.extractedTree.sha256, tree.sha256);
		assert.equal(verified.archiveExtraction, witness.archiveExtraction);
		const allocate = context.mock.method(Buffer, 'allocUnsafe');
		const snapshot = snapshotMilestone5NativeSourceInput(witness, {
			snapshotRoot: join(root, 'auditor-snapshot'),
		});
		allocate.mock.restore();
		assert.equal(snapshot.extractedTree.root, join(root, 'auditor-snapshot'));
		const verifiedSnapshot = verifyMilestone5NativeSourceInput(snapshot);
		assert.equal(verifiedSnapshot.extractedTree.sha256, tree.sha256);
		assert.equal(verifiedSnapshot.archiveExtraction, snapshot.archiveExtraction);
		const changedArchive = Buffer.from(archiveBytes);
		changedArchive[changedArchive.length - 1] ^= 0xff;
		writeFileSync(archivePath, changedArchive);
		assert.throws(() => verifyMilestone5NativeSourceInput(snapshot), /archive bytes drifted/iu);
		writeFileSync(archivePath, archiveBytes);
		writeFileSync(join(sourceRoot, 'include/api.h'), 'mutable cache changed\n');
		assert.equal(verifyMilestone5NativeSourceInput(snapshot).extractedTree.sha256, tree.sha256);
		chmodSync(join(snapshot.extractedTree.root, 'include/api.h'), 0o600);
		writeFileSync(join(snapshot.extractedTree.root, 'include/api.h'), 'snapshot tampered\n');
		assert.throws(() => verifyMilestone5NativeSourceInput(snapshot), /changed after authentication/iu);
		removeMilestone5NativeSourceSnapshot(snapshot);
		assert.ok(allocate.mock.calls.filter(({ arguments: [size] }) => size >= 1024 * 1024).length <= 4,
			'the archive, source tree, copy and snapshot reads use one buffer each');
		writeFileSync(join(sourceRoot, 'include/api.h'), 'fixture api\n');
		assert.throws(
			() => verifyMilestone5NativeSourceInput(structuredClone(witness)),
			/authenticated in-process witness/iu,
		);
		const foreignRoot = join(root, 'foreign');
		const foreignSource = join(foreignRoot, 'source');
		mkdirSync(foreignSource, { recursive: true });
		writeFileSync(join(foreignSource, 'foreign.txt'), 'different pinned tree\n');
		const foreignArchive = join(foreignRoot, archiveName);
		createTar({ cwd: foreignRoot, file: foreignArchive, gzip: true, sync: true }, ['source']);
		const foreignBytes = readFileSync(foreignArchive);
		juce.archive.byteLength = foreignBytes.byteLength;
		juce.archive.sha256 = sha256(foreignBytes);
		writeFileSync(manifestPath, `${JSON.stringify(register, null, 2)}\n`);
		assert.throws(() => authenticateMilestone5NativeSourceInput({
			repositoryRoot,
			manifestPath,
			sourceId: 'juce',
			archivePath: foreignArchive,
			sourceRoot,
		}), /archive extraction drifted/iu);
		writeFileSync(join(sourceRoot, 'include/api.h'), 'changed api\n');
		assert.throws(() => verifyMilestone5NativeSourceInput(witness), /changed after authentication/iu);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('source packet rejects duplicate, missing, malformed, or activated source records', () => {
	const register = readMilestone5NativeSourceAcquisitions(repositoryRoot);
	for (const mutate of [
		(value) => value.sources.pop(),
		(value) => value.sources.push(structuredClone(value.sources[0])),
		(value) => { value.sources[0].archive.sha256 = '0'.repeat(63); },
		(value) => { value.sources[0].authenticationStatus = 'authenticated'; },
		(value) => { value.sources.find(({ id }) => id === 'x264').archive.sha256 = '0'.repeat(64); },
		(value) => { value.sources[0].activationStatus = 'enabled'; },
		(value) => { value.delegatedSources[0].manifestPath = '../outside.json'; },
	]) {
		const root = mkdtempSync(join(tmpdir(), 'soundscaper-m5-sources-'));
		try {
			const changed = structuredClone(register);
			mutate(changed);
			writeFileSync(join(root, 'register.json'), `${JSON.stringify(changed)}\n`);
			assert.throws(
				() => readMilestone5NativeSourceAcquisitions(root, 'register.json'),
				/Error/u,
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}
	assert.throws(() => requireMilestone5NativeSource(register, 'not-a-source'), /not pinned/u);
});

test('every pinned archive URL can actually satisfy its byte-exact pin', () => {
	// A Gitiles `+archive` tarball is generated per request and its gzip
	// container is not reproducible, so byteLength/sha256 recorded from one
	// fetch never match the next one and the source can never authenticate —
	// which is how the libvpx row sat permanently unauthenticatable while its
	// extracted-tree identity was correct all along. Pin such upstreams to a
	// byte-stable mirror instead.
	const register = readMilestone5NativeSourceAcquisitions(repositoryRoot);
	const delegated = JSON.parse(readFileSync(
		resolve(repositoryRoot, 'native/framescaper-media-host/build/ffmpeg-9.0.1-external-sources.json'),
		'utf8',
	));
	const pinned = [
		...register.sources.map(({ id, archive }) => [id, archive.url]),
		...delegated.libraries.map(({ id, url }) => [`ffmpeg-external:${id}`, url]),
	];
	for (const [id, url] of pinned) {
		assert.equal(
			/\/\+archive\//u.test(url), false,
			`${id} is pinned to an on-demand Gitiles archive, whose bytes differ per fetch: ${url}`,
		);
	}
});

test('x264 uses the byte-identical GitHub mirror for unattended downloads', () => {
	const register = readMilestone5NativeSourceAcquisitions(repositoryRoot);
	const source = requireMilestone5NativeSource(register, 'x264');
	assert.equal(source.archive.url, `https://codeload.github.com/mirror/x264/tar.gz/${source.git.commit}`);
});

test('both zlib provisioners use the official release asset', () => {
	const register = readMilestone5NativeSourceAcquisitions(repositoryRoot);
	const source = requireMilestone5NativeSource(register, 'zlib');
	const delegated = JSON.parse(readFileSync(
		resolve(repositoryRoot, 'native/framescaper-media-host/build/ffmpeg-9.0.1-external-sources.json'),
		'utf8',
	));
	assert.equal(source.archive.url, `https://github.com/madler/zlib/releases/download/${source.git.tag}/${source.archive.fileName}`);
	assert.equal(delegated.libraries.find(({ id }) => id === 'zlib').url, source.archive.url);
});

function sha256(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

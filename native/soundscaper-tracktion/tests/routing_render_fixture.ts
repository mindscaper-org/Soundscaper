/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { createTracktionOfflineRender, type TracktionAiDenoiseHost } from '../../../desktop/tracktion-offline-effects.ts';
import type { SoundscaperProject } from '../../../src/soundscaper/editor-project-validation.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

export async function renderLegacyRouting(project: SoundscaperProject, source: Readonly<{ id: string; frameCount: number; channelCount: number }>,
	start: number, end: number, { useLegacyMonoProperty = false, wave = wavFixture(source.frameCount, source.channelCount === 1 ? 1 : 2),
		additionalWaves = new Map<string, Buffer>(), denoise }: {
		useLegacyMonoProperty?: boolean; wave?: Buffer; additionalWaves?: Map<string, Buffer>; denoise?: TracktionAiDenoiseHost;
	} = {}): Promise<Buffer> {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const { edit, media } = buildLegacyTracktionEdit(project, { desktopHosted: denoise !== undefined });
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-assignments-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		const xml = useLegacyMonoProperty ? edit.replace('soundscaperChannelMap="FF"', 'soundscaperMonoRoute="fold"') : edit;
		if (useLegacyMonoProperty) assert.notEqual(xml, edit);
		await Promise.all([writeFile(join(projectDirectory, item.path), wave), writeFile(join(projectDirectory, 'project.tracktionedit'), xml),
			...[...additionalWaves].map(([id, bytes]) => {
				const item = media.get(id);
				assert.ok(item);
				return writeFile(join(projectDirectory, item.path), bytes);
			})]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' },
			scope => createTracktionOfflineRender(undefined, undefined, scope, denoise));
		try {
			const asset = 'a'.repeat(32);
			await peer.request({ kind: 'renderPcm', revision: 0, start, end, asset });
			const pcm = waveData(await readFile(join(output, `${asset}.wav`)));
			assert.equal(pcm.length, (end - start) * Math.max(2, project.masterChannels) * 4);
			return pcm;
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
}

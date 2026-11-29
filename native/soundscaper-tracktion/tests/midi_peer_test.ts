/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { TracktionProjectService } from '../../../desktop/tracktion-project-service.ts';
import { assertTone, legacyMidiArchive } from './midi_fixture.ts';
import { waveData } from './wave_fixture.ts';

test('Tracktion renders, edits, saves and archives an inline MIDI clip without WAV media', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-midi-'));
	const projectDirectory = join(root, 'Edit');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	const editPath = join(projectDirectory, 'project.tracktionedit');
	const options = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' } as const;
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(editPath, `<EDIT soundscaperProjectSampleRate="48000" alwaysUseRelativePaths="1">
			<TRACK id="10" name="Oscillator">
				<PLUGIN type="4osc" id="11" enabled="1"/>
				<PLUGIN type="volume" id="12" enabled="1"/>
				<MIDICLIP id="13" name="Native notes" start="0.125" length="0.75" offset="0">
					<SEQUENCE ver="1" channelNumber="1"><NOTE p="69" b="0.25" l="0.75" v="100" c="0"/></SEQUENCE>
				</MIDICLIP>
			</TRACK>
		</EDIT>`);
		const first = launchTracktionPeer(options);
		try {
			const [track] = (await first.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			const [clip] = (await first.request({ kind: 'clips', revision: 0, trackId: track.id, offset: 0 })).clips;
			assert.ok(clip);
			assert.deepEqual([clip.name, clip.start, clip.end], ['Native notes', 6_000, 42_000]);
			const moved = await first.request({ kind: 'moveClip', revision: 0, clipId: clip.id, trackId: track.id, start: 12_000 });
			assert.equal(moved.placedClip?.clip.start, 12_000);
			await first.request({ kind: 'save', revision: 1 });
		} finally { await first.close(); }

		const reopened = launchTracktionPeer(options);
		try {
			const render = '11'.repeat(16);
			await reopened.request({ kind: 'render', revision: 0, asset: render });
			const pcm = waveData(await readFile(join(output, `${render}.wav`)));
			assert.equal(pcm.length, 48_000 * 4);
			assertTone(pcm, 24_000, 4_800, 440);
			assert.ok(pcm.subarray(0, 16_000 * 4).every((byte) => byte === 0), 'The MIDI note onset moves with the clip.');

			const archive = '22'.repeat(16);
			await reopened.request({ kind: 'archive', revision: 0, asset: archive });
			const files = unzipSync(await readFile(join(output, `${archive}.zip`)));
			assert.deepEqual(Object.keys(files).sort(), ['project.tracktionedit', 'project_info.json']);
			assert.match(new TextDecoder().decode(files['project.tracktionedit']), /<NOTE\b[^>]+\bp="69"/u);
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion opens legacy MIDI as native notes even when the archived PCM is silent', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-legacy-midi-'));
	const projects = join(root, 'Projects');
	let selected = join(root, 'MIDI session.sscape');
	const output = join(root, 'mix.wav');
	const owner = {};
	const service = new TracktionProjectService({
		scratchRoot: join(root, 'scratch'), isOwnerCurrent: (caller) => caller === owner,
		chooseCreateDirectory: async () => projects, chooseOpenProject: async () => selected,
		chooseWave: async () => null, chooseExport: async () => output,
		startPeer: async (options) => launchTracktionPeer({ ...options, executable }),
	});
	try {
		await mkdir(projects);
		const legacy = await legacyMidiArchive();
		await writeFile(selected, Buffer.from(await legacy.arrayBuffer()));
		const opened = await service.request(owner, { kind: 'open' });
		assert.ok(opened && 'sessionId' in opened);
		const [track] = opened.project.tracks;
		assert.ok(track);
		assert.equal(track.name, 'Legacy keys');
		const listed = await service.request(owner, { kind: 'clips', sessionId: opened.sessionId, trackId: track.id, revision: 0, offset: 0 });
		assert.ok(listed && 'clips' in listed && listed.clips[0]);
		const [{ start, end, sourceOffset }] = listed.clips;
		assert.deepEqual([start, end, sourceOffset], [12_000, 42_000, 6_000]);
		const folder = join(projects, opened.name);
		assert.deepEqual(await readdir(join(folder, 'media')), [], 'A MIDI-only project has no generated WAV dependency.');
		const edit = await readFile(join(folder, 'project.tracktionedit'), 'utf8');
		assert.match(edit, /<SEQUENCE\b[^>]+\bchannelNumber="2"/u);
		await service.request(owner, { kind: 'render', sessionId: opened.sessionId, revision: 0 });
		const pcm = waveData(await readFile(output));
		assert.equal(pcm.length, 42_000 * 4);
		assert.ok(pcm.subarray(0, 17_000 * 4).every((byte) => byte === 0), 'The trimmed source offset preserves the note onset.');
		assertTone(pcm, 19_200, 4_800, 440);

		selected = join(root, 'Compound meter.sscape');
		await writeFile(selected, Buffer.from(await (await legacyMidiArchive({ compoundMeter: true })).arrayBuffer()));
		const compound = await service.request(owner, { kind: 'open' });
		assert.ok(compound && 'sessionId' in compound);
		await service.request(owner, { kind: 'render', sessionId: compound.sessionId, revision: 0 });
		const compoundPcm = waveData(await readFile(output));
		assert.equal(compoundPcm.length, pcm.length);
		assert.ok(compoundPcm.subarray(0, 17_000 * 4).every((byte) => byte === 0));
		assertTone(compoundPcm, 19_200, 4_800, 440);

		selected = join(root, 'MIDI expression.sscape');
		await writeFile(selected, Buffer.from(await (await legacyMidiArchive({ pitchBend: true })).arrayBuffer()));
		const expressive = await service.request(owner, { kind: 'open' });
		assert.ok(expressive && 'sessionId' in expressive);
		await service.request(owner, { kind: 'render', sessionId: expressive.sessionId, revision: 0 });
		const bent = waveData(await readFile(output));
		assertTone(bent, 19_200, 4_800, 440);
		assertTone(bent, 25_200, 4_800, 493.88);

		selected = join(root, 'Changing time.sscape');
		await writeFile(selected, Buffer.from(await (await legacyMidiArchive({ timingChanges: true })).arrayBuffer()));
		const changing = await service.request(owner, { kind: 'open' });
		assert.ok(changing && 'sessionId' in changing);
		await service.request(owner, { kind: 'render', sessionId: changing.sessionId, revision: 0 });
		const changed = waveData(await readFile(output));
		assert.equal(changed.length, pcm.length);
		assert.ok(changed.subarray(0, 17_900 * 4).every(byte => byte === 0));
		assertTone(changed, 19_200, 4_800, 440);
		assert.ok(changed.subarray(32_000 * 4, 35_900 * 4).every(byte => byte === 0));
		assertTone(changed, 37_200, 2_400, 880);
	} finally {
		try { await service.dispose(); }
		finally { await rm(root, { recursive: true, force: true }); }
	}
});

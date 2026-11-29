/* SPDX-License-Identifier: AGPL-3.0-only */

import { multichannelRackProject } from '../../native/soundscaper-tracktion/tests/multichannel_rack_fixture.ts';
import type { AudioSourceLeaf } from '../../src/common/editor/project-media-types.ts';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import type { SoundscaperProject } from '../../src/soundscaper/editor-project-validation.ts';

export async function multichannelRackArchive(scenario: Parameters<typeof multichannelRackProject>[0], active = true) {
	const fixture = multichannelRackProject(scenario, active);
	return { ...fixture, file: await tracktionAudioFixtureArchive(fixture.project, [fixture], scenario.label) };
}

export async function tracktionAudioFixtureArchive(project: SoundscaperProject, takes: readonly {
	readonly source: AudioSourceLeaf; readonly pcm: readonly Float32Array<ArrayBuffer>[];
}[], title: string) {
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		for (const { source, pcm } of takes) {
			const writer = await store.beginSourceWrite(source.storageKey, source);
			for (let frame = 0; frame < source.frameCount; frame += source.chunkFrames) {
				await writer.write(pcm.map(plane => plane.subarray(frame, frame + source.chunkFrames)));
			}
			await writer.commit();
		}
		const { blob } = await exportScapeProject(project, store);
		if (!blob) throw new Error('The multichannel test project did not produce an archive.');
		return { name: `${title}.sscape`, mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) };
	} finally {
		await store.close();
	}
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readTracktionLiveEdit } from '../src/soundscaper/tracktion-editor-edit.ts';

test('Tracktion plays materialized assistance sources while retaining their authored provenance', () => {
	for (const key of ['org.soundscaper.local-assistance-audio-v1', 'org.soundscaper.local-assistance-tts-v1']) {
		const opaqueExtensions = { [key]: { version: 1, model: 'local-assistance' } };
		const project = createSoundscaperProject({ sampleRate: 48_000,
			sources: [{ id: 'derived', sampleRate: 24_000, frameCount: 12_000, channelCount: 1, opaqueExtensions }],
			tracks: [{ id: 'speech', type: 'audio', clipIds: ['speech-clip'] }],
			clips: [{ id: 'speech-clip', sourceId: 'derived', durationFrames: 24_000, sourceDurationFrames: 12_000 }],
		});
		const playable = readTracktionLiveEdit(project, { desktopHosted: true });
		assert.ok(playable);
		assert.match(playable.liveEdit.xml, /<AUDIOCLIP [^>]*\blength="0\.5"/u);
		assert.deepEqual(playable.project.sources[0]?.opaqueExtensions, opaqueExtensions);
		assert.doesNotMatch(playable.liveEdit.xml, /local-assistance/u);
	}
});

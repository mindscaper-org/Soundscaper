/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { MEDIA_EXPORT_FORMATS } from '../src/common/editor/media-export.js';
import {
	DEFAULT_PLATFORM_IMAGE_SEQUENCE_COMPANION_AUDIO_V1,
	PLATFORM_IMAGE_SEQUENCE_COMPANION_AUDIO_FORMATS_V1,
	snapshotPlatformImageSequenceCompanionAudioChoiceV1,
} from '../src/common/editor/platform-image-sequence-companion-audio.ts';

/**
 * The companion format allowlist is separate from the catalog, but each
 * admitted format must accept the sample formats its encoder can write.
 */
test('companion sample-format admission mirrors the export catalog exactly', () => {
	const sampleFormats = [...new Set(Object.values(MEDIA_EXPORT_FORMATS).flatMap(({ sampleFormats }) => sampleFormats)), 'unsupported'];
	for (const formatId of PLATFORM_IMAGE_SEQUENCE_COMPANION_AUDIO_FORMATS_V1) {
		const catalog = MEDIA_EXPORT_FORMATS[formatId];
		const supported = new Set<string>(catalog.sampleFormats);
		for (const sampleFormat of sampleFormats) {
			const admitted = (() => {
				try {
					snapshotPlatformImageSequenceCompanionAudioChoiceV1({ formatId, sampleFormat });
					return true;
				} catch { return false; }
			})();
			assert.equal(
				admitted,
				supported.has(sampleFormat),
				`${formatId}/${sampleFormat}`,
			);
		}
		// A compressed format's fixed encoder input policy stays null; a PCM
		// format's omitted choice resolves to the catalog default.
		const defaulted = snapshotPlatformImageSequenceCompanionAudioChoiceV1({ formatId });
		assert.equal(
			defaulted.sampleFormat,
			catalog.sampleFormats.length === 0 ? null : catalog.defaults.sampleFormat,
			formatId,
		);
	}
});

test('the deterministic default stays broadcast WAV at 24-bit', () => {
	assert.deepEqual(
		snapshotPlatformImageSequenceCompanionAudioChoiceV1(),
		DEFAULT_PLATFORM_IMAGE_SEQUENCE_COMPANION_AUDIO_V1,
	);
});

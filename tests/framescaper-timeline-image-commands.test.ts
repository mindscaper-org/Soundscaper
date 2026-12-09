/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { FRAMESCAPER_IMAGE_ASSET_MIME_TYPE } from
	'../src/common/editor/timeline-image-model.ts';
import {
	applyFramescaperProjectCommandTimelineImage,
} from '../src/framescaper/editor-project-timeline-image-commands.ts';
import {
	prepareFramescaperVideoTransitionAllocationsTimelineImage,
} from '../src/framescaper/editor-project-timeline-image-transition-allocation.ts';
import {
	createFramescaperProjectTimelineImage,
} from '../src/framescaper/editor-project-timeline-image.ts';
import {
	FRAMESCAPER_TIMELINE_IMAGE_PROJECT_RUNTIME_PROFILE as PROFILE,
} from '../src/framescaper/editor-domain-runtime-profile.ts';
import { framescaperV20Options } from './helpers/framescaper-model-fixture.ts';

const NOW = '2026-08-31T12:00:00.000Z';

test('selection/set can select a timeline image stripped from the inherited foundation', () => {
	const selected = applyFramescaperProjectCommandTimelineImage(PROFILE, imageProject(), {
		type: 'selection/set', startFrame: 0, endFrame: 0,
		clipIds: ['image-clip'], trackIds: ['video-track'],
	}, { now: NOW });

	assert.deepEqual(selected.selection.clipIds, ['image-clip']);
});

test('nested inherited batches retain their final timeline image selection', () => {
	const selected = applyFramescaperProjectCommandTimelineImage(PROFILE, imageProject(), {
		type: 'batch',
		commands: [{
			type: 'batch',
			commands: [{
				type: 'selection/set', startFrame: 0, endFrame: 0,
				clipIds: ['image-clip'], trackIds: ['video-track'],
			}],
		}],
	}, { now: NOW });

	assert.deepEqual(selected.selection.clipIds, ['image-clip']);
});

test('renaming a track bypasses picture editing scans during allocation and commit', () => {
	const project = imageProject();
	const command = {
		type: 'batch' as const,
		commands: [{ type: 'batch' as const, commands: [{
			type: 'track/update' as const, trackId: 'video-track', changes: { name: 'Picture cut' },
		}] }],
	};
	const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'filter')!;
	const filter = Array.prototype.filter;
	let pictureScans = 0;
	Object.defineProperty(Array.prototype, 'filter', {
		...descriptor,
		value(this: unknown[], ...args: Parameters<typeof filter>): unknown[] {
			if (this === project.clips) pictureScans += 1;
			return filter.apply(this, args);
		},
	});
	try {
		const prepared = prepareFramescaperVideoTransitionAllocationsTimelineImage(
			PROFILE, project, command, () => { throw new Error('Track rename requires no allocated ID.'); },
		);
		const updated = applyFramescaperProjectCommandTimelineImage(PROFILE, project, prepared, { now: NOW });
		assert.equal(updated.tracks.find(track => track.id === 'video-track')?.name, 'Picture cut');
		assert.deepEqual(updated.clips, project.clips);
	} finally {
		Object.defineProperty(Array.prototype, 'filter', descriptor);
	}
	assert.equal(pictureScans, 0);
});

function imageProject() {
	let project = createFramescaperProjectTimelineImage(
		PROFILE,
		framescaperV20Options() as never,
	);
	project = applyFramescaperProjectCommandTimelineImage(PROFILE, project, {
		type: 'image-source/set', sourceId: 'image-source', expectedSource: null,
		source: {
			schemaVersion: 1, kind: 'image', id: 'image-source', name: 'Image',
			mimeType: FRAMESCAPER_IMAGE_ASSET_MIME_TYPE, storageKey: 'image-source',
			contentSha256: '11'.repeat(32), assetByteLength: 4_096,
			original: {
				fileName: 'image.png', mimeType: 'image/png', recognizedFormat: 'png',
				byteLength: 128, sha256: '22'.repeat(32),
			},
			canonical: {
				width: 640, height: 360, hasAlpha: true, frameCount: 1,
				durationTicks: '1000000', timingMode: 'fallback',
			},
			conversionReceiptSha256: '33'.repeat(32),
		},
	}, { now: NOW });
	return applyFramescaperProjectCommandTimelineImage(PROFILE, project, {
		type: 'image-clip/set', clipId: 'image-clip', expectedClip: null,
		expectedPlacement: null,
		clip: {
			schemaVersion: 1, kind: 'image', id: 'image-clip', sourceId: 'image-source',
			sequenceId: 'main-sequence', sequenceStartFrame: 0, sequenceFrameCount: 10,
			sourceStartTicks: '0',
		},
		placement: { scope: 'timeline', trackId: 'video-track' },
	}, { now: NOW });
}

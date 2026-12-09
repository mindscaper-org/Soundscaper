/* SPDX-License-Identifier: AGPL-3.0-only */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMotionscaperProject } from '../src/motionscaper/editor-project.ts';
import { createMotionscaperRevision } from '../src/common/editor/motion-project-revision.ts';
import { createMotionCompositionOffer } from '../src/common/editor/motion-link-protocol.ts';
import { createAudioSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { createFramescaperCompositionSource } from '../src/framescaper/editor-composition-link-source.ts';
import { createFramescaperSuccessorRuntime } from '../src/framescaper/editor-project-successor-runtime.ts';
import { framescaperSuccessorPortableAssets } from '../src/framescaper/editor-project-successor-portable-assets.ts';
import { imageFixture, imageClip } from './helpers/framescaper-timeline-image-preview-fixture.ts';
function fixture() {
	const runtime = createFramescaperSuccessorRuntime({ line: 'successor' });
	const revision = createMotionscaperRevision(createMotionscaperProject({ id: 'motion', title: 'Scene', compositionId: 'main', durationFrames: 3 }));
	const linked = createFramescaperCompositionSource({ sourceId: 'linked', offer: createMotionCompositionOffer('main', revision), sampleRate: 48000 });
	const clip = { kind: 'video', id: 'clip', sourceId: 'linked', title: 'Scene', sequenceId: 'seq', sequenceStartFrame: 0, sequenceFrameCount: 3, sourceInFrame: 0, sourceFrameCount: 3, retimeMap: null };
	const project = { ...runtime.createProject({ sources: [linked.source], clips: [clip], projectBin: { clips: [{ ...clip, id: 'bin' }] }, tracks: [createVideoTrack({ id: 'track', clipIds: ['clip'] })], sequences: [{ id: 'seq', rate: revision.project.compositions[0]!.frameRate, trackIds: ['track'] }], primarySequenceId: 'seq' }), compositionLinks: [linked.link] };
	return { runtime, project, linked };
}
test('M10 unrelated image and track edits preserve linked source authority across normalized field order', () => {
	const { runtime, project } = fixture(); const image = imageFixture('image', 4, 2);
	const reordered = { ...project, sources: project.sources.map(source => Object.fromEntries(Object.entries(source).reverse())) };
	const result = runtime.applyCommand(reordered, { type: 'batch', commands: [
		{ type: 'track/add', sequenceId: 'seq', track: createVideoTrack({ id: 'images', clipIds: [] }) },
		{ type: 'image-source/set', sourceId: image.source.id, expectedSource: null, source: image.source },
		{ type: 'image-clip/set', clipId: 'image-clip', expectedClip: null, expectedPlacement: null, clip: imageClip('image-clip', image.source.id, { sequenceId: 'seq', sequenceFrameCount: 3 }), placement: { scope: 'timeline', trackId: 'images' } },
	] });
	assert.deepEqual(result.sources.find(source => source.id === 'linked'), project.sources[0]); assert.deepEqual(result.compositionLinks, project.compositionLinks);
	assert.ok(result.clips.some(clip => clip.id === 'image-clip')); assert.equal(result.revision, 1);
});
test('M10 actual virtual source metadata changes still require explicit conform or detach', () => {
	const { runtime, project } = fixture();
	assert.throws(() => runtime.applyCommand(project, { type: 'source/update', sourceId: 'linked', changes: { name: 'Changed source' } }), /conform or detach/u);
	assert.equal(project.sources[0]!.name, 'Scene');
});
test('portable asset planning avoids authenticating the same saved scene for each ordinary source', (context) => {
	const { project, linked } = fixture();
	const ordinary = Array.from({ length: 32 }, (_, index) => createAudioSource({
		id: `audio-${index}`, storageKey: `audio-${index}`, sampleRate: 48000, frameCount: 48, channelCount: 1,
	}));
	const mixed = { ...project, sources: [...ordinary, ...project.sources] };
	const retainedJson = JSON.stringify(project.compositionLinks[0]!.snapshot.project);
	const encode = TextEncoder.prototype.encode;
	let sceneEncodes = 0;
	context.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, input?: string) {
		if (input === retainedJson) sceneEncodes++;
		return encode.call(this, input);
	});
	const plan = framescaperSuccessorPortableAssets(mixed);
	assert.deepEqual(plan.ordinary.sources.map(({ id }) => id), ordinary.map(({ id }) => id));
	assert.deepEqual([...plan.virtual], ['linked']);
	assert.equal(plan.timing.size, 1);
	assert.equal([...plan.timing.values()][0]!.expectedSha256, linked.timing.reference.sha256);
	assert.ok(sceneEncodes <= 8, `unexpected saved-scene authentication count: ${sceneEncodes}`);
	const forged = { ...mixed, sources: [...ordinary, { ...project.sources[0], width: linked.source.width + 1 }] };
	assert.throws(() => framescaperSuccessorPortableAssets(forged), /descriptor differs.*width/iu);
});

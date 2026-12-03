import test from 'node:test';
import assert from 'node:assert/strict';

import {
	VIDEO_EXPORT_DIALOG_FORMATS,
	createExportDialogRequest,
	isVideoExportDialogFormat,
} from '../src/common/editor/ui/export-dialog-model.js';

import { projectHasTimelineVideo } from '../src/common/editor/ui/timeline-media-presence.ts';
import {
	PLATFORM_DELIVERY_PRESETS,
	resolvePlatformDeliveryAvailability,
} from '../src/common/editor/platform-delivery-presets.ts';
import { isVideoExportRequestFormat } from '../src/common/editor/video-export-request-format.ts';

test('a stated legacy-video canvas does not carry conflicting automatic width and height', () => {
	const request = createExportDialogRequest({
		format: 'video-dv', range: 'project', canvasWidth: '720', canvasHeight: '576',
	});
	assert.deepEqual(request.canvas, { size: { width: 720, height: 576 }, frameRate: { num: 25, den: 1 } });
});

test('PAL DV ignores unsupported geometry and audio layout left over from another format', () => {
	const request = createExportDialogRequest({
		format: 'video-dv', range: 'project', canvasWidth: '1920', canvasHeight: '1080',
		canvasFrameRate: '60', canvasMaximumFrameRate: 30, canvasMaximumWidth: 1280,
		canvasBackgroundColor: '#ffffff', videoAudioLayout: 'mono',
	});
	assert.deepEqual(request.canvas, {
		size: { width: 720, height: 576 }, frameRate: { num: 25, den: 1 }, backgroundColor: '#ffffff',
	});
	assert.equal(request.audioLayout, 'stereo');
});

test('a picture-only DV request carries no audio layout from the previous format', () => {
	const request = createExportDialogRequest({
		format: 'video-dv', range: 'project', includeAudio: false, videoAudioLayout: 'mono',
	});
	assert.equal(request.includeAudio, false);
	assert.equal(Object.hasOwn(request, 'audioLayout'), false);
});

test('video export formats apply when a maintained visual clip is assigned to a timeline video track', () => {
	const project = {
		clips: [
			{ id: 'timeline-video', kind: 'video' },
			{ id: 'timeline-audio', kind: 'audio' },
		],
		tracks: [
			{ id: 'video-track', type: 'video', clipIds: ['timeline-video'] },
			{ id: 'audio-track', type: 'audio', clipIds: ['timeline-audio'] },
		],
		projectBin: {
			clips: [{ id: 'bin-video', kind: 'video' }],
		},
	};
	assert.equal(projectHasTimelineVideo(project), true);
	for (const kind of ['still', 'generator', 'image']) {
		assert.equal(projectHasTimelineVideo({
			clips: [{ id: `timeline-${kind}`, kind }],
			tracks: [{ id: 'video-track', type: 'video', clipIds: [`timeline-${kind}`] }],
		}), true);
	}
	assert.equal(projectHasTimelineVideo({
		...project,
		tracks: [{ id: 'video-track', type: 'video', clipIds: [] }],
	}), false);
	assert.equal(projectHasTimelineVideo({
		clips: [],
		tracks: [],
		projectBin: project.projectBin,
	}), false);
	const framescaperFormats = [
		'video-h261', 'video-h263', 'video-h263plus', 'video-flv1', 'video-mpeg1',
		'video-mpeg2-program', 'video-mjpeg-avi', 'video-dv', 'video-jpeg2000', 'video-rv10', 'video-rv20',
		'video-mpeg4-visual', 'video-wmv7', 'video-wmv8', 'video-cineform',
	];
	assert.deepEqual(VIDEO_EXPORT_DIALOG_FORMATS.map(({ id }) => id), ['video-mp4', 'video-webm', ...framescaperFormats, 'video-mov']);
	assert.deepEqual(VIDEO_EXPORT_DIALOG_FORMATS.filter(({ productId }) => productId === 'framescaper').map(({ id }) => id),
		framescaperFormats);
	assert.equal(isVideoExportDialogFormat('video-mp4'), true);
	assert.equal(isVideoExportDialogFormat('mp4'), false);
});

test('video export requests use the single mixed video path without audio encoder settings', () => {
	const request = createExportDialogRequest({
		mode: 'stems',
		range: 'selection',
		format: 'video-webm',
		sampleFormat: 'int24',
		bitRate: '320',
		sampleRate: '96000',
		dither: 'triangular',
		customArguments: '-custom',
		includeTail: true,
	}, {
		metadata: { title: 'Video' },
		channelMapping: 'stereo',
	});
	assert.deepEqual(request, {
		mode: 'mix',
		range: 'selection',
		format: 'video-webm',
		metadata: { title: 'Video' },
	});
});

test('audio export request settings remain unchanged', () => {
	const request = createExportDialogRequest({
		mode: 'stems',
		range: 'loop',
		format: 'mp3',
		sampleFormat: 'int24',
		bitRate: '192',
		quality: '5',
		compressionLevel: '5',
		sampleRate: '48000',
		dither: 'triangular',
		customExtension: '',
		customMimeType: 'application/octet-stream',
		customArguments: ' -id3v2_version\n 3 ',
		includeTail: true,
	}, {
		metadata: { artist: 'Soundscaper' },
		channelMapping: 'stereo',
	});
	assert.deepEqual(request, {
		mode: 'stems',
		range: 'loop',
		format: 'mp3',
		sampleFormat: 'int24',
		bitDepth: 24,
		floatingPoint: false,
		bitRate: 192,
		bitRateMode: 'preset',
		bitRatePreset: 2,
		vbrQuality: 2,
		averageBitRate: 192,
		quality: undefined,
		compressionLevel: undefined,
		sampleRate: 48_000,
		channelMapping: 'stereo',
		dither: 'triangular',
		metadata: { artist: 'Soundscaper' },
		extension: '',
		mimeType: 'application/octet-stream',
		customArguments: ['-id3v2_version', '3'],
		includeTail: true,
	});
});

test('Broadcast WAV requests carry structured BEXT metadata without changing ordinary WAV requests', () => {
	const settings = {
		mode: 'mix',
		range: 'project',
		format: 'bwf',
		sampleFormat: 'int24',
		bitRate: '192',
		quality: '5',
		compressionLevel: '5',
		sampleRate: '48000',
		dither: 'triangular',
		customExtension: '',
		customMimeType: 'application/octet-stream',
		customArguments: '',
		includeTail: true,
	};
	const bext = {
		version: 2,
		description: 'News mix',
		originator: 'Soundscaper',
		originatorReference: '',
		originationDate: '2026-07-28',
		originationTime: '20:10:00',
		timeReference: '9007199254740993',
		umid: '',
		loudnessValue: -23,
		loudnessRange: null,
		maxTruePeakLevel: null,
		maxMomentaryLoudness: null,
		maxShortTermLoudness: null,
		codingHistory: '',
	};

	assert.deepEqual(createExportDialogRequest(settings, { bext, metadata: {}, channelMapping: 'stereo' }).bext, bext);
	const bw64 = createExportDialogRequest({ ...settings, mode: 'stems', format: 'bw64' }, {
		adm: { mode: 'authored' },
		bext,
		metadata: {},
		channelMapping: 'preserve',
	});
	assert.equal(bw64.mode, 'mix');
	assert.deepEqual(bw64.bext, bext);
	assert.deepEqual(bw64.adm, { mode: 'authored' });
	assert.equal(createExportDialogRequest({ ...settings, format: 'wav' }, { bext, metadata: {}, channelMapping: 'stereo' }).bext, undefined);
});

test('a video request states a tier only when the dialog asked for one', () => {
	const settings = {
		mode: 'mix', range: 'project', format: 'video-mp4',
		canvasWidth: '', canvasHeight: '', canvasFit: 'contain',
		canvasFrameRate: '', canvasBackgroundColor: '', videoQuality: 'balanced',
	};

	// An untouched dialog must produce the request it always produced, so the
	// delivery it names stays byte-identical.
	assert.equal(Object.hasOwn(createExportDialogRequest(settings, { metadata: {} }), 'quality'), false);
	assert.equal(createExportDialogRequest({ ...settings, videoQuality: 'high' }, { metadata: {} }).quality, 'high');
});

test('a delivery target keeps the request in the dialog format namespace', () => {
	const settings = {
		mode: 'mix', range: 'project', format: 'video-mp4',
		canvasWidth: '', canvasHeight: '', canvasFit: 'contain',
		canvasFrameRate: '', canvasBackgroundColor: '', videoQuality: 'balanced',
	};

	// The export router decides audio versus video from the `video-` prefix, and a
	// target that carried its bare plan format through stripped it — every target
	// then exported an audio file instead of the delivery it named.
	for (const preset of PLATFORM_DELIVERY_PRESETS) {
		if (!resolvePlatformDeliveryAvailability(preset).available) continue;
		const request = createExportDialogRequest({ ...settings, deliveryTarget: preset.id }, { metadata: {} });
		assert.equal(
			isVideoExportRequestFormat(request.format),
			true,
			`${preset.id} must stay a video request, not ${String(request.format)}`,
		);
		assert.equal(isVideoExportDialogFormat(request.format), true, `${preset.id} names a dialog video format`);
	}
});

test('a stated canvas field refines the delivery target rather than replacing it', () => {
	const settings = {
		mode: 'mix', range: 'project', format: 'video-mp4',
		canvasWidth: '', canvasHeight: '', canvasFit: 'cover',
		canvasFrameRate: '', canvasBackgroundColor: '', videoQuality: 'balanced',
		deliveryTarget: 'web-vertical-1080',
	};
	const request = (patch) => createExportDialogRequest({ ...settings, ...patch }, { metadata: {} });

	// The dialog's canvas record used to replace the target's whole canvas, so
	// stating any one field dropped the target's geometry and the delivery went
	// out at the automatic canvas while the report still named the target.
	assert.deepEqual(request({}).canvas, { size: { width: 1_080, height: 1_920 }, fit: 'cover' });
	assert.deepEqual(request({ canvasBackgroundColor: '#112233' }).canvas, {
		size: { width: 1_080, height: 1_920 }, fit: 'cover', backgroundColor: '#112233',
	});
	assert.deepEqual(request({ canvasFrameRate: '25' }).canvas, {
		size: { width: 1_080, height: 1_920 }, fit: 'cover', frameRate: 25,
	});
	// A field the dialog does state still wins over the target's.
	assert.deepEqual(request({ canvasWidth: '720', canvasHeight: '1280' }).canvas, {
		size: { width: 720, height: 1_280 }, fit: 'cover',
	});
});

test('the broadcast frame rates the dialog offers are delivered exactly', () => {
	const settings = {
		mode: 'mix', range: 'project', format: 'video-mp4',
		canvasWidth: '', canvasHeight: '', canvasFit: 'contain',
		canvasBackgroundColor: '', videoQuality: 'balanced', deliveryTarget: '',
	};
	const rate = (canvasFrameRate) => createExportDialogRequest(
		{ ...settings, canvasFrameRate }, { metadata: {} },
	).canvas.frameRate;

	// 29.97 names 30000/1001. Passing the truncated decimal through gave 2997/100
	// instead — a rate no broadcast delivery uses, in the milestone whose encode
	// tier exists to keep the exact rational.
	assert.deepEqual(rate('29.97'), { num: 30_000, den: 1_001 });
	assert.deepEqual(rate('23.976'), { num: 24_000, den: 1_001 });
	assert.deepEqual(rate('59.94'), { num: 60_000, den: 1_001 });
	// A whole rate is still the whole number it says, and an unlisted one is
	// still whatever the operator typed.
	assert.equal(rate('25'), 25);
	assert.equal(rate('48'), 48);
	assert.equal(rate('12.5'), 12.5);
});

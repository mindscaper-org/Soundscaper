/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { installReactTestDom } from './helpers/react-test-dom.ts';
import { useProjectBinItems, useProjectBinSources, useProjectBinWaveformPath, useProjectBinTransformBadges,
	useProjectBinDuration, useProjectBinInstanceCount, useProjectBinMediaTiming } from '../src/common/editor/ui/workspace/useProjectBinPresentation.ts';
import { projectBinWaveformPath, projectBinTransformBadges, formatProjectBinDuration } from '../src/common/editor/ui/workspace/project-bin-model.ts';
import ProjectBinCard from '../src/common/editor/ui/workspace/ProjectBinCard.jsx';
import { useProjectBinSourceProperties } from '../src/common/editor/ui/workspace/use-project-bin-source-properties.jsx';
import { ENGLISH_COPY } from '../src/common/i18n/catalogs.js';

void test('bin grouping, source joins, PCM paths, badges, durations and instance scans survive preview publications', async () => {
	const dom = installReactTestDom();
	const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const previous = globals.IS_REACT_ACT_ENVIRONMENT; globals.IS_REACT_ACT_ENVIRONMENT = true;
	let groupingReads = 0, sourceReads = 0, pcmReads = 0, badgeReads = 0, instanceCalls = 0, timingReads = 0, formatterCalls = 0;
	const numberFormat = Intl.NumberFormat;
	Intl.NumberFormat = new Proxy(numberFormat, { construct(target, argumentsList, newTarget) { formatterCalls++; return Reflect.construct(target, argumentsList, newTarget) as Intl.NumberFormat; } });
	const clip = { id: 'clip', sourceId: 'source', kind: 'audio', durationFrames: 48000,
		get binItemId() { groupingReads++; return 'item'; }, get gain() { badgeReads++; return 0.5; } };
	const clips = [clip]; const sources = [{ get id() { sourceReads++; return 'source'; }, frameCount: 48000 }];
	const samples = new Float32Array(48000).fill(0.5);
	const buffer = { length: samples.length, numberOfChannels: 1, getChannelData() { pcmReads++; return samples; } };
	const visual = { buffer }; const copy = { projectBinTransformGain: 'gain' };
	const count = () => { instanceCalls++; return 2; }; const timelineClips = [clip];
	let project = { sampleRate: 48000, primarySequenceId: 'main', sequences: [{ id: 'main', rate: { num: 25, den: 1 }, startTimecode: { hours: 0, minutes: 0, seconds: 0, frames: 0 } }] };
	const visualClip = { kind: 'generator', get sequenceFrameCount() { timingReads++; return 100; } };
	let result: readonly unknown[] = []; let durationFrames = 48000;
	function Harness({ revision }: { revision: number }) {
		const items = useProjectBinItems(clips); const joined = useProjectBinSources(items, sources);
		result = [items, joined, useProjectBinWaveformPath(visual, clip), useProjectBinTransformBadges(items[0]!.clips, joined.itemSources.get('item')!, copy),
			useProjectBinDuration(durationFrames, 48000, 'en'), useProjectBinInstanceCount(count, 'clip', timelineClips, clips), useProjectBinMediaTiming(project, null, null, visualClip).visualDuration];
		return <span>{revision}</span>;
	}
	const { createRoot } = await import('react-dom/client'); const root = createRoot(dom.container as unknown as Element);
	try {
		await act(async () => root.render(<Harness revision={0} />));
		const first = result; const work = { groupingReads, sourceReads, pcmReads, badgeReads, instanceCalls, timingReads, formatterCalls };
		for (let revision = 1; revision <= 30; revision++) await act(async () => root.render(<Harness revision={revision} />));
		assert.deepEqual({ groupingReads, sourceReads, pcmReads, badgeReads, instanceCalls, timingReads, formatterCalls }, work);
		assert.equal(result[0], first[0]); assert.equal(result[1], first[1]); assert.equal(result[3], first[3]);
		assert.equal(result[2], projectBinWaveformPath(visual, clip));
		assert.deepEqual(result[3], projectBinTransformBadges(clip, sources[0], copy));
		assert.equal(result[4], formatProjectBinDuration(48000, 48000, 'en')); assert.equal(result[5], 2);
		assert.equal(result[6], 192000);
		durationFrames = 96000; await act(async () => root.render(<Harness revision={31} />));
		assert.equal(result[4], formatProjectBinDuration(96000, 48000, 'en'));
		project = { ...project, sequences: [{ ...project.sequences[0]!, rate: { num: 50, den: 1 } }] };
		await act(async () => root.render(<Harness revision={32} />)); assert.equal(result[6], 96000);
	} finally { await act(async () => root.unmount()); Intl.NumberFormat = numberFormat; globals.IS_REACT_ACT_ENVIRONMENT = previous; dom.restore(); }
});

void test('preview publications keep settled card content while polling current visual availability', async () => {
	const dom = installReactTestDom();
	const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const previous = globals.IS_REACT_ACT_ENVIRONMENT; globals.IS_REACT_ACT_ENVIRONMENT = true;
	const react = Object.getOwnPropertyDescriptor(globalThis, 'React');
	Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
	const { createRoot } = await import('react-dom/client');
	const root = createRoot(dom.container as unknown as Element);
	let reads = 0, formatReads = 0, available = true;
	const clip = { id: 'clip', kind: 'audio', sourceId: 'source', durationFrames: 48_000 };
	const source = { id: 'source', channelCount: 1, get mimeType() { formatReads++; return 'audio/wav'; } };
	const controller = { actions: { projectBin: {
		getVisualData: () => { reads++; return { available }; }, instanceCount: () => 0,
	} } };
	const props = { clip, source, sources: [source], itemClips: [clip], controller,
		project: { id: 'project', sampleRate: 48_000 }, copy: ENGLISH_COPY, locale: 'en',
		mutationBlocked: false, missing: false, selectedMediaTrack: null,
		run: () => undefined, onOpenMenu: () => undefined, onDragEnd: () => undefined,
	};
	try {
		await act(async () => root.render(<ProjectBinCard {...props} preview={null} />));
		const settledReads = formatReads;
		const priorReads = reads;
		for (const positionFrame of [1, 2, 3]) {
			await act(async () => root.render(<ProjectBinCard {...props} preview={{ clipId: 'other', state: 'playing', positionFrame }} />));
		}
		assert.equal(formatReads, settledReads);
		assert.equal(reads, priorReads + 3);
		available = false;
		await act(async () => root.render(<ProjectBinCard {...props} preview={null} />));
		assert.equal(dom.one('[data-project-bin-item="clip"]').getAttribute('data-unavailable'), 'true');
	} finally {
		await act(async () => root.unmount()); globals.IS_REACT_ACT_ENVIRONMENT = previous; dom.restore();
		if (react) Object.defineProperty(globalThis, 'React', react);
		else Reflect.deleteProperty(globalThis, 'React');
	}
});

void test('open bin Source properties reuses the panel source index on unrelated updates', async () => {
	const dom = installReactTestDom();
	const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const previous = globals.IS_REACT_ACT_ENVIRONMENT; globals.IS_REACT_ACT_ENVIRONMENT = true;
	const { createRoot } = await import('react-dom/client');
	const root = createRoot(dom.container as unknown as Element);
	let sourceIdReads = 0;
	const sources = Array.from({ length: 1_201 }, (_, index) => ({
		get id() { sourceIdReads++; return `source-${index}`; },
		kind: 'video', name: `Camera ${index}.webm`, width: 1280, height: 720,
		frameRate: { num: 30, den: 1 }, sourceFrameCount: 300, videoCodec: 'vp8', audioCodec: null,
	}));
	let project = { id: 'frames', sources };
	const sourceId = 'source-1200';
	const clip = { id: 'camera', sourceId, kind: 'video' };
	const controller = { actions: { video: { reprobeSource: () => Promise.resolve(undefined) } } };
	let openProperties: (() => void) | undefined;
	let menuOpen = true;
	function Harness({ position }: { position: number }) {
		const items = useProjectBinItems(undefined);
		const { sourceById } = useProjectBinSources(items, project.sources);
		const properties = useProjectBinSourceProperties({ projectId: project.id, sourceById,
			controller, copy: ENGLISH_COPY, disabled: false, overlayTarget: null });
		if (menuOpen) openProperties = properties.menuItem(clip, { x: 10, y: 20 }, () => undefined)?.props.onClick;
		return <div data-position={position}>{properties.flyout}</div>;
	}
	try {
		await act(async () => root.render(<Harness position={0} />));
		assert.ok(openProperties);
		await act(async () => openProperties?.());
		menuOpen = false;
		const observed = sourceIdReads;
		for (let position = 1; position <= 32; position++) await act(async () => root.render(<Harness position={position} />));
		assert.equal(sourceIdReads - observed, 0);
		assert.match(dom.one(`[data-source-properties="${sourceId}"]`).textContent, /Camera 1200\.webm/u);
		project = { ...project, sources: [...sources.slice(0, -1), { ...sources[1_200]!, name: 'Updated camera.webm' }] };
		await act(async () => root.render(<Harness position={33} />));
		assert.match(dom.one(`[data-source-properties="${sourceId}"]`).textContent, /Updated camera\.webm/u);
		project = { ...project, sources: sources.slice(0, -1) };
		await act(async () => root.render(<Harness position={34} />));
		assert.equal(dom.find(`[data-source-properties="${sourceId}"]`), null);
	} finally {
		await act(async () => root.unmount()); globals.IS_REACT_ACT_ENVIRONMENT = previous; dom.restore();
	}
});

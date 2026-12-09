/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ENGLISH_COPY } from '../src/common/i18n/catalogs.js';
import WorkspacePanelContent from '../src/common/editor/ui/workspace/WorkspacePanelContent.jsx';

test('a restored labels panel waits for its project and then uses the real project sample rate', (context) => {
	const priorReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
	Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
	context.after(() => {
		if (priorReact) Object.defineProperty(globalThis, 'React', priorReact);
		else Reflect.deleteProperty(globalThis, 'React');
	});
	let actions = 0;
	const project = { id: 'restored-project', sampleRate: 96_000,
		tracks: [{ id: 'labels-track', type: 'label', name: 'Captions', labels: [{ id: 'cue', title: 'Caption', startFrame: 24_000, endFrame: 168_000 }] }] };
	const props = {
		panelId: 'labels', controller: { getTelemetrySnapshot: () => { actions++; throw new Error('Unexpected project action while rendering.'); } },
		snapshot: { project: null as typeof project | null, productId: 'soundscaper', capabilities: {}, readOnly: false, selectedTrackId: 'labels-track' },
		copy: { ...ENGLISH_COPY, loading: 'Loading project' },
		locale: 'en', fileService: undefined,
		playbackMeterSettings: undefined, run: () => { actions++; throw new Error('Unexpected rendering action.'); },
		showArmControls: false, displayAudioSupported: false, onOpenEffects: undefined, effectsPanelTarget: undefined,
		onEffectWindowChange: undefined, blocked: false,
	};
	// Bridge only this fixture's labels branch; keep rendering the production component.
	const LabelsWorkspace = WorkspacePanelContent as unknown as (properties: typeof props) => React.ReactNode;
	const waiting = renderToStaticMarkup(<LabelsWorkspace {...props} />);
	assert.match(waiting, /role="status"/u); assert.match(waiting, /Loading project/u);
	assert.doesNotMatch(waiting, /button|data-labels-panel-list/u);
	const restored = renderToStaticMarkup(<LabelsWorkspace {...props} snapshot={{ ...props.snapshot, project }} />);
	assert.match(restored, /data-labels-panel-list/u);
	assert.match(restored, /data-label-id="cue" data-track-id="labels-track"/u);
	assert.match(restored, /aria-label="Label title: Captions"/u);
	assert.match(restored, /aria-label="Time selection for Caption \(0\.250–1\.750 s\)"/u);
	assert.equal(actions, 0);
});

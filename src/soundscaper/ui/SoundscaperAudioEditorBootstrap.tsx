/* SPDX-License-Identifier: AGPL-3.0-only */

import { Suspense, useState } from 'react';
import { createPortal } from 'react-dom';

import { usePrivacyPolicySurface } from '../../common/editor/ui/use-privacy-policy-surface.ts';
import { lazyEditorModule } from '../../common/offline/lazy-module.tsx';
import { createTracktionWebBridge } from '../tracktion-web-bridge.ts';
import { TracktionEditor } from './TracktionEditor.tsx';
import './tracktion-editor.css';

type SiteCopy = Readonly<Record<string, unknown>>;
type SoundscaperBootstrapProps = Readonly<{ locale?: string; fallbackCopy?: SiteCopy }>;
type CapturePolicyDocument = Document & Readonly<{ featurePolicy?: { allowsFeature(feature: 'microphone'): boolean } }>;

const PrivacyPolicyRoute = lazyEditorModule(() => import('../../common/editor/ui/PrivacyPolicyRoute.tsx'));

export default function SoundscaperAudioEditorBootstrap({ locale = 'en', fallbackCopy }: SoundscaperBootstrapProps) {
	if (!window.crossOriginIsolated) {
		return <p role="alert">Soundscaper requires a cross-origin isolated page to run its audio engine.</p>;
	}

	return <>
		<SoundscaperWebEditor />
		{fallbackCopy && document.documentElement.dataset.embedded !== 'true' && <SoundscaperPolicySurface locale={locale} copy={fallbackCopy} />}
	</>;
}

function SoundscaperWebEditor() {
	const [bridge] = useState(() => createTracktionWebBridge(() => new Worker('/tracktion/tracktion-project-worker.js')));
	const { featurePolicy } = document as CapturePolicyDocument;
	const recordingInput = typeof navigator.mediaDevices?.getUserMedia === 'function' && featurePolicy?.allowsFeature('microphone') !== false;
	return <TracktionEditor bridge={bridge} recordingInput={recordingInput} />;
}

function SoundscaperPolicySurface({ locale, copy }: Readonly<{ locale: string; copy: SiteCopy }>) {
	const [surface, setSurface] = useState<string | null>(null);
	usePrivacyPolicySurface('soundscaper', null, setSurface);
	return surface === 'privacy-policy' && createPortal(<Suspense fallback={null}>
		<PrivacyPolicyRoute locale={locale} copy={copy} onClose={() => setSurface(null)} />
	</Suspense>, document.body);
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { Suspense } from 'react';

import { createAudioEditorController } from '../../common/editor/app.js';
import { createAudioEditorFileService } from '../../common/editor/file-service.js';
import { BoundAudioEditorApp } from '../../common/editor/ui/AudioEditorApp.jsx';
import { snapshotBootstrapCopyFields } from '../../common/editor/ui/audio-editor-bootstrap-copy-snapshot.ts';
import {
	AudioEditorWebBootstrap, createAudioEditorWebRuntimeLifecycle,
	type AudioEditorWebBootstrapConfiguration, type AudioEditorWebRuntime,
} from '../../common/editor/ui/audio-editor-web-bootstrap.tsx';
import { bundledCatalogForLocale, resolveCatalog } from '../../common/i18n/runtime.js';
import { EditorStartupProgress } from '../../common/site/EditorStartupProgress.tsx';
import { createSoundscaperPlaybackProjectService } from '../editor-project-playback.ts';
import { createSoundscaperProjectRuntimeSelection } from '../editor-project-runtime-selection.ts';
import { createSoundscaperScapeNativeRuntime } from '../editor-scape-native.ts';
import { createTracktionEditorEngine } from '../tracktion-editor-engine.ts';
import { createTracktionEditorPlayback } from '../tracktion-editor-playback.ts';

type Copy = Readonly<Record<string, string>>;
type Presentation = Readonly<{ locale: string; copy: Copy }>;
type Runtime = AudioEditorWebRuntime<ReturnType<typeof createAudioEditorController>, ReturnType<typeof createAudioEditorFileService>>;

const lifecycle = createAudioEditorWebRuntimeLifecycle({
	createFileService: createAudioEditorFileService,
	async createEnvironment(fileService) {
		const runtime = createSoundscaperProjectRuntimeSelection();
		const store = runtime.createProjectStore({
			linkedOriginalPort: fileService.linkedOriginalPort,
			linkedVideoOriginalPort: fileService.linkedVideoOriginalPort,
		});
		try { await store.ready(); }
		catch (error) { await store.close(); throw error; }
		return { runtime, store, close: () => store.close() };
	},
	createController({ runtime, store }, presentation: Presentation, fileService, monoConfirmation, sizeConfirmation) {
		return createAudioEditorController(null, {
			productId: 'soundscaper', headless: true, ...presentation, fileService, store,
			projectRuntime: runtime, sessionController: runtime.createSessionController(), acquireProjectLock: runtime.acquireProjectLock,
			playbackProjectService: createSoundscaperPlaybackProjectService(), scapeProjectRuntime: createSoundscaperScapeNativeRuntime(),
			confirmMonoConversion: monoConfirmation.confirm, confirmFileSizeWarning: sizeConfirmation.confirm,
			playbackEngineFactory: (options = {}) => createTracktionEditorEngine(options, createTracktionEditorPlayback(store)),
			async renderProductAudioMix(...args) {
				const { createTracktionAudioMixRenderer } = await import('../tracktion-editor-render.ts');
				return await createTracktionAudioMixRenderer(store)(...args);
			},
		});
	},
	constructionCleanupMessage: 'Soundscaper startup and cleanup both failed.',
	controllerAndEnvironmentDisposalMessage: 'Soundscaper editor cleanup failed.',
	controllerAndEnvironmentDisposalCause: true,
	exactRuntimeMessage: 'A Soundscaper editor runtime is required.',
});

function snapshotCopy(value: unknown): Copy {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Soundscaper editor copy requires a record.');
	return snapshotBootstrapCopyFields(value as Record<string, unknown>, 'Soundscaper editor copy',
		'own enumerable data property', new Set(Object.keys(bundledCatalogForLocale('en')))) as Copy;
}
const configuration: AudioEditorWebBootstrapConfiguration<Runtime> = {
	snapshotFallbackCopy: snapshotCopy,
	bundledEnglishCopy: () => snapshotCopy(bundledCatalogForLocale('en')),
	loadLocalizedCopy: (locale, signal) => resolveCatalog(locale, { signal }),
	snapshotLocalizedCopy: snapshotCopy,
	createRuntimeWhenReady: (presentation) => lifecycle.createWhenReady(Promise.resolve(presentation).then(({ locale, copy }) => ({ locale, copy: snapshotCopy(copy) }))),
	renderEditor: ({ locale, copy, initialSurface, runtime, fallbackCopy }) => <Suspense fallback={<EditorStartupProgress copy={fallbackCopy} locale={locale} />}>
		<BoundAudioEditorApp productId="soundscaper" locale={locale} copy={copy} initialSurface={initialSurface}
			controller={runtime.controller} fileService={runtime.fileService}
			projectForRuntimeConsumers={lifecycle.projectForRuntimeConsumers(runtime)}
			assistanceSearchSource={lifecycle.assistanceSearchSource(runtime)}
			monoConversionConfirmation={lifecycle.monoConversionConfirmation(runtime)}
			fileSizeWarningConfirmation={lifecycle.fileSizeWarningConfirmation(runtime)} crossProductHandoffAvailable />
	</Suspense>,
	reportRuntimeDisposalFailure: (error) => console.error('Soundscaper could not close the editor runtime.', error),
	failureFallback: 'Soundscaper failed: {message}',
	loadingFallback: 'Loading project',
};

export default function SoundscaperAudioEditorBootstrap({ locale = 'en', fallbackCopy = {}, initialSurface }: {
	readonly locale?: string;
	readonly fallbackCopy?: Readonly<Record<string, unknown>>;
	readonly initialSurface?: string;
}) {
	return <AudioEditorWebBootstrap configuration={configuration} locale={locale} fallbackCopy={fallbackCopy}
		{...(initialSurface === undefined ? {} : { initialSurface })} />;
}

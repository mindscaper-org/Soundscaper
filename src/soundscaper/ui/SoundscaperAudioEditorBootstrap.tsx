/* SPDX-License-Identifier: AGPL-3.0-only */

import { Suspense } from 'react';

import { createAudioEditorController } from '../../common/editor/app.js';
import { createSoundscaperPersistentDeliveryControllerComposition, type SoundscaperPersistentDeliveryControllerRuntime } from '../../common/editor/controller/export/soundscaper-persistent-delivery-controller-composition.ts';
import type { SoundscaperPersistentDeliveryExportRuntime } from '../../common/editor/controller/export/soundscaper-persistent-delivery-runtime-binding.ts';
import type { RecordingHardwareInput } from '../../common/editor/controller/recording/recording-capture-pool-binding.ts';
import type { EnginePublicApi } from '../../common/editor/engine/public-api.ts';
import { createAudioEditorFileService } from '../../common/editor/file-service.js';
import type { TracktionMidiInstrumentBridge } from '../../common/editor/tracktion-midi-instrument-contract.ts';
import { BoundAudioEditorApp } from '../../common/editor/ui/AudioEditorApp.jsx';
import { snapshotBootstrapCopyFields } from '../../common/editor/ui/audio-editor-bootstrap-copy-snapshot.ts';
import {
	AudioEditorWebBootstrap, createAudioEditorWebRuntimeLifecycle,
	type AudioEditorWebBootstrapConfiguration, type AudioEditorWebRuntime,
} from '../../common/editor/ui/audio-editor-web-bootstrap.tsx';
import { bundledCatalogForLocale, resolveCatalog } from '../../common/i18n/runtime.js';
import { EditorStartupProgress } from '../../common/site/EditorStartupProgress.tsx';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../editor-audio-track-freeze-playback.ts';
import { createDesktopMacroFileBatchBinding } from '../desktop-macro-file-batch.ts';
import { createSoundscaperProjectFeatureCompatibilityService } from '../editor-project-feature-compatibility.ts';
import { createSoundscaperPlaybackProjectService } from '../editor-project-playback.ts';
import { createSoundscaperEphemeralProjectStore } from '../editor-project-store.ts';
import { hasSoundscaperProjectOpenRecovery, withSoundscaperProjectRecovery } from '../editor-project-recovery-binding.ts';
import { createSoundscaperScapeNativeRuntime } from '../editor-scape-native.ts';
import { renderTracktionMidiArchiveSource } from '../tracktion-midi-archive-source.ts';
import { createTracktionEditorEngine } from '../tracktion-editor-engine.ts';
import { withTracktionEditorWorkflows } from '../tracktion-editor-workflows.ts';
import { createTracktionEditorPlayback, createTracktionEditorRenderers } from '../tracktion-editor-playback.ts';
import { createTracktionEditorProjectEnvironment } from '../tracktion-editor-project-environment.ts';
import type { TracktionDesktopLiveInput } from '../tracktion-live-input-contract.ts';
import type { TracktionEffectAuthoringBridge, TracktionSavedEffectAvailability } from '../tracktion-effect-contract.ts';
import { createTracktionSavedEffectAdmission } from '../tracktion-saved-effect-admission.ts';

type Copy = Readonly<Record<string, string>>;
type Presentation = Readonly<{ locale: string; copy: Copy }>;
type Runtime = AudioEditorWebRuntime<ReturnType<typeof withTracktionEditorWorkflows>, ReturnType<typeof createAudioEditorFileService>>;

const lifecycle = createAudioEditorWebRuntimeLifecycle({
	createFileService() {
		const desktop = globalThis as typeof globalThis & {
			soundscaperLinkedMediaDesktop?: object;
			soundscaperTracktionModels?: object;
			soundscaperTracktionMcp?: object;
			soundscaperTracktionShell?: object;
		};
		return createAudioEditorFileService({ linkedMediaBridge: desktop.soundscaperLinkedMediaDesktop, assistanceBridge: desktop.soundscaperTracktionModels,
			...((typeof __SCAPE_DESKTOP_RENDERER__ === 'undefined' || __SCAPE_DESKTOP_RENDERER__)
				? { mcpBridge: desktop.soundscaperTracktionMcp, hostBridge: desktop.soundscaperTracktionShell } : {}) });
	},
	createEnvironment(fileService) {
		return createTracktionEditorProjectEnvironment({
			linkedOriginalPort: fileService.linkedOriginalPort,
			linkedVideoOriginalPort: fileService.linkedVideoOriginalPort,
		});
	},
	createController({ runtime, store, desktopProjectLibrary }, presentation: Presentation, fileService, monoConfirmation, sizeConfirmation) {
		desktopProjectLibrary?.setFileSizeWarningConfirmation(sizeConfirmation.confirm);
		const { soundscaperTracktion } = globalThis as typeof globalThis & { soundscaperTracktion?:
			TracktionDesktopLiveInput & TracktionSavedEffectAvailability & { readonly effectAuthoring?: TracktionEffectAuthoringBridge } };
		let engine: EnginePublicApi;
		let recordingInput: RecordingHardwareInput | undefined;
		const renderSavedNativePlugins = soundscaperTracktion != null && 'beginRenderArchive' in soundscaperTracktion
			&& typeof soundscaperTracktion.beginRenderArchive === 'function';
		const effectBridge = typeof soundscaperTracktion?.checkSavedPlaybackEffects === 'function' ? soundscaperTracktion : undefined;
		const savedEffects = createTracktionSavedEffectAdmission(effectBridge);
		const compatibility = createSoundscaperProjectFeatureCompatibilityService(effectBridge && savedEffects.available);
		const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService({ renderSavedNativePlugins, compatibility,
			...(effectBridge && { prepareProjectForActivation: savedEffects.prepare }) }), store);
		const tracktion = createTracktionEditorPlayback(store);
		const renderers = createTracktionEditorRenderers(store);
		const { renderTimeline, openTimelineRenderStream } = renderers;
		const deliveryBridge = desktopProjectLibrary && (globalThis as typeof globalThis & {
			soundscaperTracktionDelivery?: SoundscaperPersistentDeliveryControllerRuntime['bridge'];
		}).soundscaperTracktionDelivery;
		let deliveryExport: SoundscaperPersistentDeliveryExportRuntime | undefined;
		const controller = createAudioEditorController(null, {
			productId: 'soundscaper', headless: true, ...presentation, fileService, store,
			projectRuntime: runtime, sessionController: runtime.createSessionController(), acquireProjectLock: runtime.acquireProjectLock,
			playbackProjectService: playback, scapeProjectRuntime: createSoundscaperScapeNativeRuntime({ compatibility,
				renderGeneratedMidi: renderTracktionMidiArchiveSource,
				...(effectBridge && { prepareCompatibility: savedEffects.prepare }) }),
			async adaptAudacityProject(project, routing) {
				const { importSoundscaperAudacityProject } = await import('../editor-audacity-project-import.ts');
				return importSoundscaperAudacityProject(project, routing);
			},
			confirmMonoConversion: monoConfirmation.confirm, confirmFileSizeWarning: sizeConfirmation.confirm,
			onProjectOpenFailure: (projectId, error) => hasSoundscaperProjectOpenRecovery(store, projectId, error),
			playbackEngineFactory: (options = {}) => engine = createTracktionEditorEngine({
				...options, ...renderers,
				async cutPreviewRenderer(request) {
					const { createTracktionCutPreviewRenderer } = await import('../tracktion-editor-render.ts');
					return await createTracktionCutPreviewRenderer(store)(request);
				},
				async preparedSpeedRenderer(request) {
					const { createTracktionPreparedSpeedRenderer } = await import('../tracktion-editor-render.ts');
					return await createTracktionPreparedSpeedRenderer(store)(request);
				},
			}, tracktion),
			audioPreviewEngineFactory: (options = {}) => createTracktionEditorEngine({ ...options, ...renderers }, tracktion.audition),
			engineFactory: (options = {}) => createTracktionEditorEngine({ ...options, ...renderers }, tracktion.audition),
			...(soundscaperTracktion?.openCapture && { recordingHardwareInput: {
				async request(options) {
					const { createTracktionDesktopRecordingInput } = await import('../tracktion-desktop-recording-input.ts');
					recordingInput ??= createTracktionDesktopRecordingInput(() => engine);
					if (!recordingInput) throw new Error('The native Tracktion capture host is unavailable.');
					return await recordingInput.request(options);
				},
				release(stream) { recordingInput?.release(stream); },
			} }),
			renderProductAudioMix: renderTimeline,
			openProductAudioMixStream: openTimelineRenderStream,
			frequencyWaveformMidi: { rendererId: 'tracktion-4osc-v1', render: renderTracktionMidiArchiveSource },
			async openProductSpectrogramPcm(...request) {
				const { openTracktionSpectrogramPcm } = await import('../tracktion-spectrogram-render.ts');
				return await openTracktionSpectrogramPcm(store, ...request);
			},
			async readProductSourceAudio(source, range) {
				const { readTracktionSourceAudio } = await import('../tracktion-source-editor-audio.ts');
				return await readTracktionSourceAudio(store, source, range);
			},
			...(deliveryBridge && { bindSoundscaperPersistentDeliveryRuntime: runtime => { deliveryExport = runtime; } }),
		});
		const delivery = deliveryBridge && deliveryExport && createSoundscaperPersistentDeliveryControllerComposition({
			...deliveryExport, bridge: deliveryBridge, productId: 'soundscaper', subscribe: controller.subscribe,
			onBackgroundError: error => console.error('Soundscaper delivery queue could not refresh.', error),
		});
		const authoringBridge = soundscaperTracktion?.effectAuthoring;
		const batch = createDesktopMacroFileBatchBinding(controller, {
			...presentation, fileService, confirmMonoConversion: monoConfirmation.confirm, confirmFileSizeWarning: sizeConfirmation.confirm,
		}, options => createAudioEditorController(null, { ...options, productId: 'soundscaper', headless: true }), () => {
			const batchStore = createSoundscaperEphemeralProjectStore();
			const batchPlayback = createTracktionEditorPlayback(batchStore);
			const batchRenderers = createTracktionEditorRenderers(batchStore);
			const audition = (options = {}) => createTracktionEditorEngine({ ...options, ...batchRenderers }, batchPlayback.audition);
			return {
				store: batchStore, projectRuntime: runtime, sessionController: runtime.createSessionController(),
				playbackProjectService: createSoundscaperPlaybackProjectService(),
				playbackEngineFactory: (options = {}) => createTracktionEditorEngine({ ...options, ...batchRenderers }, batchPlayback),
				engineFactory: audition, audioPreviewEngineFactory: audition,
				renderProductAudioMix: batchRenderers.renderTimeline, openProductAudioMixStream: batchRenderers.openTimelineRenderStream,
			};
		});
		const instruments = (typeof __SCAPE_DESKTOP_RENDERER__ === 'undefined' || __SCAPE_DESKTOP_RENDERER__)
			? (globalThis as typeof globalThis & { soundscaperTracktionMidiInstrument?: TracktionMidiInstrumentBridge }).soundscaperTracktionMidiInstrument : undefined;
		return withTracktionEditorWorkflows(withSoundscaperProjectRecovery(controller, store), store, playback,
			desktopProjectLibrary && effectBridge && authoringBridge
				? { bridge: authoringBridge, library: desktopProjectLibrary, admission: savedEffects } : undefined, batch ?? undefined, delivery ?? undefined, instruments);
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

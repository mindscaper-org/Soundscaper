/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ControllerOptions } from '../common/editor/controller/composition/controller-options.ts';
import { EditorDisposedError } from '../common/editor/controller/shared/lifecycle.ts';
import { createSoundscaperEditorCore } from './editor-core.ts';
import { importSoundscaperAudacityProject } from './editor-audacity-project-import.ts';
import type { DawprojectImportRoutingContext } from '../common/editor/dawproject-import-structure.ts';
import {
	embedSoundscaperNativePluginStatesInAup4,
	recoverSoundscaperNativePluginStatesFromAup4,
	type SoundscaperAup4NativePluginStateStore,
} from './editor-native-plugin-state-aup4.ts';
import {
	createSoundscaperAudioFreezeActions,
	type SoundscaperAudioFreezeActionBinding,
	type SoundscaperAudioFreezeActions,
} from './editor-audio-track-freeze-actions.ts';
import {
	createSoundscaperAutomationControllerBinding,
	type SoundscaperAutomationControllerActions,
	type SoundscaperAutomationControllerBinding,
} from './editor-automation-controller.ts';
import {
	assertSoundscaperEditorProjectEnvironment,
	type SoundscaperEditorProjectEnvironment,
} from './editor-project-environment.ts';
import { validateSoundscaperProject } from './editor-project-validation.ts';
import { bindSoundscaperProjectRecovery, hasSoundscaperProjectOpenRecovery } from './editor-project-recovery-binding.ts';
import { createSoundscaperScapeNativeRuntime } from './editor-scape-native.ts';
import {
	createSoundscaperNativePluginActions,
	type SoundscaperNativePluginActions,
} from './editor-native-plugin-actions.ts';
import {
	quiesceNativePluginState,
	type NativePluginStateQuiescencePurpose,
} from '../common/editor/native-plugin-state-quiescence.ts';
import { createSoundscaperVideoExportStrategy } from './video-export-strategy.ts';
import {
	createSoundscaperPersistentDeliveryControllerComposition,
	type SoundscaperPersistentDeliveryControllerRuntime,
} from '../common/editor/controller/export/soundscaper-persistent-delivery-controller-composition.ts';
import type {
	SoundscaperPersistentDeliveryExportRuntime,
} from '../common/editor/controller/export/soundscaper-persistent-delivery-runtime-binding.ts';
import { createDesktopMacroFileBatchBinding, type DesktopMacroFileBatchAction } from './desktop-macro-file-batch.ts';
import { assertSoundscaperDesktopProjectTitleLength } from './editor-project-copy-title.ts';
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';
import { requireRecordValue as actionRecord } from '../common/foundation/required-value.ts';

const PRESENTATION_FIELDS = [
	'locale', 'copy', 'fileService', 'confirmMonoConversion', 'confirmFileSizeWarning',
] as const;

export interface SoundscaperAudioEditorControllerPresentation {
	readonly locale?: string;
	readonly copy?: ControllerOptions['copy'];
	readonly fileService?: ControllerOptions['fileService'];
	readonly confirmFileSizeWarning?: ControllerOptions['confirmFileSizeWarning'];
	readonly confirmMonoConversion?: ControllerOptions['confirmMonoConversion'];
}

type CommonAudioEditorController = ReturnType<typeof createSoundscaperEditorCore>;

export type SoundscaperAudioEditorController = CommonAudioEditorController & {
	readonly actions: CommonAudioEditorController['actions'] & {
		readonly macros: CommonAudioEditorController['actions']['macros'] & Readonly<{ applyToFiles?: DesktopMacroFileBatchAction }>;
		readonly project: CommonAudioEditorController['actions']['project'] & Readonly<{ recovery: ReturnType<typeof bindSoundscaperProjectRecovery> }>;
		readonly audioAutomation: Readonly<SoundscaperAutomationControllerActions>;
		readonly audioFreeze: Readonly<SoundscaperAudioFreezeActions>;
		readonly nativePlugins: Readonly<SoundscaperNativePluginActions>;
	};
};

/** Bind the common editor implementation to baseline product authority. */
export function createSoundscaperAudioEditorController(
	environmentValue: SoundscaperEditorProjectEnvironment | unknown,
	presentationValue: SoundscaperAudioEditorControllerPresentation | unknown = {},
): SoundscaperAudioEditorController {
	const environment = assertSoundscaperEditorProjectEnvironment(environmentValue);
	const presentation = snapshotPresentation(presentationValue);
	environment.desktopProjectLibrary?.setFileSizeWarningConfirmation(presentation.confirmFileSizeWarning);
	const scapeProjectRuntime = createSoundscaperScapeNativeRuntime();
	const productVideoExportStrategy = createSoundscaperVideoExportStrategy(environment.runtime);
	const nativePluginStateStore = environment.controllerStore as
		SoundscaperAup4NativePluginStateStore;
	let productController: SoundscaperAudioEditorController | null = null;
	let persistentDeliveryExportRuntime: SoundscaperPersistentDeliveryExportRuntime | null = null;
	const quiesce = (purpose: NativePluginStateQuiescencePurpose): Promise<void> => {
		if (productController === null) {
			return Promise.reject(new Error('Soundscaper native plug-in state authority is not ready.'));
		}
		return quiesceNativePluginState(productController, purpose);
	};
	const delegate = createSoundscaperEditorCore({
		store: environment.controllerStore,
		sessionController: environment.runtime.createSessionController(),
		acquireProjectLock: environment.runtime.acquireProjectLock,
		projectRuntime: environment.runtime,
		playbackProjectService: environment.playback,
		createProjectIfAbsent: (project, publicationOptions) => environment.createProjectIfAbsent(project, { ...publicationOptions, confirmFileSizeWarning: publicationOptions?.confirmFileSizeWarning ?? presentation.confirmFileSizeWarning }),
		onProjectOpenFailure: (projectId, error) => hasSoundscaperProjectOpenRecovery(environment.controllerStore, projectId, error),
		adaptAudacityProject: async (value: unknown, context?: DawprojectImportRoutingContext) => recoverSoundscaperNativePluginStatesFromAup4(
			importSoundscaperAudacityProject(value, context),
			nativePluginStateStore,
		),
		prepareProjectSnapshot: (purpose: NativePluginStateQuiescencePurpose) => quiesce(purpose),
		prepareProjectForExport: (purpose: NativePluginStateQuiescencePurpose) => quiesce(purpose),
		bindSoundscaperPersistentDeliveryRuntime: (
			runtime: SoundscaperPersistentDeliveryExportRuntime,
		) => { persistentDeliveryExportRuntime = runtime; },
		prepareAudacityProjectExport: async (project: unknown) => {
			await quiesce('aup4-save');
			const current = productController?.project;
			if (!current || typeof current !== 'object'
				|| (current as { id?: unknown }).id !== (project as { id?: unknown } | null)?.id) {
				throw new Error('The active project changed during native plug-in state capture.');
			}
			return embedSoundscaperNativePluginStatesInAup4(current, nativePluginStateStore);
		},
		scapeProjectRuntime,
		...(!!productVideoExportStrategy && { productVideoExportStrategy }),
		...presentation,
	});
	if (persistentDeliveryExportRuntime === null) {
		throw new Error('The common editor did not bind the Soundscaper delivery export runtime.');
	}
	const persistentDelivery = createSoundscaperPersistentDeliveryControllerComposition({
		productId: 'soundscaper',
		bridge: persistentDeliveryBridge(presentation.fileService),
		...(persistentDeliveryExportRuntime as SoundscaperPersistentDeliveryExportRuntime),
		saveProjectFile: delegate.actions.project.saveFile,
		subscribe: (listener) => delegate.subscribe(listener),
	});
	const automation = createSoundscaperAutomationControllerBinding(delegate, {
		validateProject: validateSoundscaperProject,
	});
	const freeze = createSoundscaperAudioFreezeActions(environment, delegate, {
		validateProject: validateSoundscaperProject,
		prepareProject: () => quiesce('track-freeze'),
		prepareTimePitchCaches: (project, signal) => delegate.prepareCommittedTimePitchCaches(project, signal),
		sourceResolver: delegate.clipTimePitchCache.createEngineSourceResolver(),
	});
	productController = createControllerFacade(
		delegate, automation, freeze, createSoundscaperNativePluginActions(delegate), persistentDelivery,
		bindSoundscaperProjectRecovery(environment.controllerStore, (project) => delegate.actions.project.open(project), delegate),
		presentation, environment.desktopProjectLibrary !== null,
	);
	return productController;
}

function createControllerFacade(
	delegate: CommonAudioEditorController,
	automation: Readonly<SoundscaperAutomationControllerBinding>,
	freeze: Readonly<SoundscaperAudioFreezeActionBinding>,
	nativePlugins: Readonly<SoundscaperNativePluginActions>,
	persistentDelivery: ReturnType<typeof createSoundscaperPersistentDeliveryControllerComposition>,
	recovery: ReturnType<typeof bindSoundscaperProjectRecovery>,
	presentation: SoundscaperAudioEditorControllerPresentation,
	managedProjects: boolean,
): SoundscaperAudioEditorController {
	const batch = createDesktopMacroFileBatchBinding(delegate, presentation);
	let disposal: Promise<void> | null = null;
	let shutdownStarted = false;
	const assertActive = () => { if (shutdownStarted) throw new EditorDisposedError(); };
	const beginDisposal = () => { shutdownStarted = true; batch?.cancel(); delegate.beginDisposal(); };
	const actions = decorateActions(delegate, automation, freeze, nativePlugins, persistentDelivery, recovery, assertActive, batch, managedProjects);
	const descriptors = Object.getOwnPropertyDescriptors(delegate);
	const { actions: actionsDescriptor, beginDisposal: beginDisposalDescriptor, dispose: disposeDescriptor } = descriptors;
	if (!actionsDescriptor || !Object.hasOwn(actionsDescriptor, 'value')
		|| !beginDisposalDescriptor || !Object.hasOwn(beginDisposalDescriptor, 'value')
		|| !disposeDescriptor || !Object.hasOwn(disposeDescriptor, 'value')) {
		throw new TypeError('The common editor controller has unsupported action or disposal descriptors.');
	}
	descriptors.actions = { ...actionsDescriptor, value: actions };
	descriptors.beginDisposal = { ...beginDisposalDescriptor, value: beginDisposal };
	descriptors.dispose = {
		...disposeDescriptor,
		value: () => {
			if (disposal === null) {
				let resolve!: () => void;
				let reject!: (reason: unknown) => void;
				disposal = new Promise((onResolve, onReject) => {
					resolve = onResolve;
					reject = onReject;
				});
				let beginFailed = false;
				let beginFailure: unknown;
				try { beginDisposal(); }
				catch (error) { beginFailed = true; beginFailure = error; }
				void Promise.resolve(batch?.drain()).then(() => disposeControllerBindings(delegate, automation, freeze, persistentDelivery)).then(
					() => { if (beginFailed) reject(beginFailure); else resolve(); },
					(error: unknown) => {
						if (beginFailed) reject(new AggregateError(
							[beginFailure, error], 'Soundscaper controller disposal failed.', { cause: beginFailure },
						));
						else reject(error);
					},
				);
			}
			return disposal;
		},
	};
	return Object.freeze(Object.create(
		Object.getPrototypeOf(delegate),
		descriptors,
	)) as SoundscaperAudioEditorController;
}

function decorateActions(
	delegate: CommonAudioEditorController,
	automation: Readonly<SoundscaperAutomationControllerBinding>,
	freeze: Readonly<SoundscaperAudioFreezeActionBinding>,
	nativePlugins: Readonly<SoundscaperNativePluginActions>,
	persistentDelivery: ReturnType<typeof createSoundscaperPersistentDeliveryControllerComposition>,
	recovery: ReturnType<typeof bindSoundscaperProjectRecovery>,
	assertActive: () => void,
	batch: ReturnType<typeof createDesktopMacroFileBatchBinding>,
	managedProjects: boolean,
): SoundscaperAudioEditorController['actions'] {
	const actionsValue = delegate.actions;
	const actions = actionRecord(actionsValue, 'common editor actions');
	const descriptors = Object.getOwnPropertyDescriptors(actions);
	if (batch) descriptors.macros = replacementDescriptor(descriptors.macros,
		Object.freeze({ ...actionsValue.macros, applyToFiles: (request: Parameters<DesktopMacroFileBatchAction>[0]) => { assertActive(); return batch.applyToFiles(request); } }), 'macro actions');
	const openStoredProject = (
		projectId: string | null,
		open: () => Promise<unknown>,
		options?: Parameters<typeof actionsValue.project.openById>[1],
	) => {
		assertActive();
		if (projectId === null) return open();
		if (projectId !== delegate.project?.id || options?.adoptSessionRevision === true
			|| delegate.getSnapshot().projectActivationPending) {
			automation.actions.resetProject();
			return open();
		}
		// Selecting the active project can leave its document and automation untouched.
		const opening = open();
		if (!delegate.getSnapshot().projectActivationPending) return opening;
		try { automation.actions.resetProject(); }
		catch (error) {
			return opening.then(() => { throw error; }, (openError: unknown) => {
				throw new AggregateError([error, openError], 'Project activation and automation reset failed.');
			});
		}
		return opening;
	};
	const openById = (...args: Parameters<typeof actionsValue.project.openById>) =>
		openStoredProject(args[0], () => actionsValue.project.openById(...args), args[1]);
	const openRecent = (projectId: string | null = null) =>
		openStoredProject(projectId, () => actionsValue.project.openRecent(projectId));
	const renameManagedProject = async (value: unknown) => {
		assertActive();
		if (typeof value === 'string' && !delegate.getSnapshot().readOnly) {
			assertSoundscaperDesktopProjectTitleLength(value.trim());
		}
		return actionsValue.project.rename(value);
	};
	descriptors.project = replacementDescriptor(
		descriptors.project,
		Object.freeze({ ...lifecycleActions(actions.project, [
			'create', 'open', 'close',
		], (name, [projectId, closeOptions]) => {
			assertActive();
			if (name === 'close') {
				if (projectId !== undefined && projectId !== delegate.project?.id) return;
				const discard = (closeOptions as Parameters<typeof actionsValue.project.close>[1])?.discard;
				const { active, gestureActive } = automation.actions.getSnapshot();
				// A prompt can leave the tab open. An idle arm resets when the active tab actually changes.
				if (!discard && !active && !gestureActive) return;
			}
			automation.actions.resetProject();
		}), openById, openRecent, ...(managedProjects && { rename: renameManagedProject }),
			recovery: guardProductActions(recovery, assertActive) }),
		'project actions',
	);
	descriptors.edit = replacementDescriptor(
		descriptors.edit,
		lifecycleActions(actions.edit, ['undo', 'redo', 'execute'], (name, args) => {
			const operation = name === 'execute' ? args[0] : name;
			if (operation !== 'undo' && operation !== 'redo') return;
			assertActive();
			const { history } = delegate.getSnapshot();
			if (operation === 'undo' ? history?.canUndo : history?.canRedo) automation.actions.resetProject();
		}),
		'edit actions',
	);
	descriptors.audioAutomation = immutableDataDescriptor(guardProductActions(automation.actions, assertActive, ['getSnapshot']));
	descriptors.audioFreeze = immutableDataDescriptor(guardProductActions(freeze.actions, assertActive, ['getStatus']));
	descriptors.nativePlugins = immutableDataDescriptor(guardProductActions(nativePlugins, assertActive));
	if (persistentDelivery) descriptors.export = replacementDescriptor(
		descriptors.export,
		persistentDeliveryExportActions(actions.export, persistentDelivery.queue, assertActive),
		'export actions',
	);
	return Object.freeze(Object.create(
		Object.getPrototypeOf(actions),
		descriptors,
	)) as SoundscaperAudioEditorController['actions'];
}

function lifecycleActions(
	value: unknown,
	methodNames: readonly string[],
	beforeAction: (name: string, args: readonly unknown[]) => void,
): Readonly<Record<string, unknown>> {
	const actions = actionRecord(value, 'controller lifecycle actions');
	const descriptors = Object.getOwnPropertyDescriptors(actions);
	for (const name of methodNames) {
		const descriptor = descriptors[name];
		if (!descriptor || !Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'function') {
			throw new TypeError(`The common editor controller requires lifecycle action ${name}.`);
		}
		const operation = descriptor.value as (...args: unknown[]) => unknown;
		descriptors[name] = {
			...descriptor,
			value: (...args: unknown[]) => {
				beforeAction(name, args);
				return Reflect.apply(operation, actions, args);
			},
		};
	}
	return Object.freeze(Object.create(Object.getPrototypeOf(actions), descriptors));
}

async function disposeControllerBindings(
	delegate: CommonAudioEditorController,
	automation: Readonly<SoundscaperAutomationControllerBinding>,
	freeze: Readonly<SoundscaperAudioFreezeActionBinding>,
	persistentDelivery: ReturnType<typeof createSoundscaperPersistentDeliveryControllerComposition>,
) {
	const failures: unknown[] = [];
	try { automation.dispose(); } catch (error) { failures.push(error); }
	const freezeCleanup = Promise.resolve().then(() => freeze.dispose()).then(
		() => null,
		(error: unknown) => ({ error }),
	);
	try { await persistentDelivery?.dispose(); } catch (error) { failures.push(error); delegate.blockStoreClose(); }
	const freezeFailure = await freezeCleanup;
	if (freezeFailure) { failures.push(freezeFailure.error); delegate.blockStoreClose(); }
	try { await delegate.dispose(); } catch (error) { failures.push(error); }
	if (failures.length === 1) throw failures[0];
	if (failures.length > 1) {
		throw new AggregateError(failures, 'Soundscaper baseline controller disposal failed.', {
			cause: failures[0],
		});
	}
}

function persistentDeliveryExportActions(
	value: unknown,
	queue: unknown,
	assertActive: () => void,
): Readonly<Record<string, unknown>> {
	const actions = actionRecord(value, 'common export actions');
	const descriptors = Object.getOwnPropertyDescriptors(actions);
	descriptors.queue = replacementDescriptor(
		descriptors.queue,
		guardProductActions(actionRecord(queue, 'delivery queue actions'), assertActive, ['list']),
		'delivery queue actions',
	);
	return Object.freeze(Object.create(Object.getPrototypeOf(actions), descriptors));
}

function guardProductActions<Actions extends object>(
	actions: Actions,
	assertActive: () => void,
	readMethods: readonly string[] = [],
): Actions {
	const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(actions);
	for (const [name, descriptor] of Object.entries(descriptors)) {
		if (!Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'function'
			|| readMethods.includes(name)) continue;
		const operation = descriptor.value as (...args: unknown[]) => unknown;
		descriptors[name] = {
			...descriptor,
			value: (...args: unknown[]) => {
				assertActive();
				return Reflect.apply(operation, actions, args);
			},
		};
	}
	return Object.freeze(Object.create(Object.getPrototypeOf(actions), descriptors)) as Actions;
}

function persistentDeliveryBridge(
	fileService: unknown,
): SoundscaperPersistentDeliveryControllerRuntime['bridge'] {
	if (!isNonArrayObject(fileService)) return null;
	const service = fileService as Readonly<{ isDesktop?: unknown; bridge?: unknown }>;
	if (service.isDesktop !== true || !service.bridge || typeof service.bridge !== 'object') return null;
	const bridge = (service.bridge as Readonly<{ persistentDelivery?: unknown }>).persistentDelivery;
	return bridge && typeof bridge === 'object'
		? bridge as SoundscaperPersistentDeliveryControllerRuntime['bridge'] : null;
}

function replacementDescriptor(
	descriptor: PropertyDescriptor | undefined,
	value: unknown,
	name: string,
): PropertyDescriptor {
	if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
		throw new TypeError(`The common editor controller requires ${name}.`);
	}
	return { ...descriptor, value };
}

function immutableDataDescriptor(value: unknown): PropertyDescriptor {
	return { configurable: false, enumerable: true, writable: false, value };
}

function snapshotPresentation(value: unknown): SoundscaperAudioEditorControllerPresentation {
	if (!isNonArrayObject(value)) {
		throw new TypeError('Soundscaper baseline controller presentation must be a plain record.');
	}
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) {
		throw new TypeError('Soundscaper baseline controller presentation must be a plain record.');
	}
	const keys = Reflect.ownKeys(value);
	if (keys.some((key) => typeof key !== 'string' || !PRESENTATION_FIELDS.includes(
		key as (typeof PRESENTATION_FIELDS)[number],
	))) {
		throw new TypeError('Soundscaper baseline controller presentation contains an unsupported authority option.');
	}
	const output: Record<string, unknown> = {};
	for (const key of PRESENTATION_FIELDS) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (!descriptor) continue;
		if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
			throw new TypeError(`Soundscaper baseline controller presentation ${key} must be an own data property.`);
		}
		output[key] = descriptor.value;
	}
	if (output.locale !== undefined && typeof output.locale !== 'string') {
		throw new TypeError('Soundscaper baseline controller locale must be a string.');
	}
	if (output.copy !== undefined && (
		!output.copy || typeof output.copy !== 'object' || Array.isArray(output.copy)
	)) {
		throw new TypeError('Soundscaper baseline controller copy must be an object.');
	}
	if (output.copy !== undefined) {
		for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(output.copy))) {
			if (!Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'string') {
				throw new TypeError('Controller copy entries must be strings in data properties.');
			}
		}
	}
	if (output.confirmMonoConversion !== undefined
		&& typeof output.confirmMonoConversion !== 'function') {
		throw new TypeError('Soundscaper mono conversion confirmation must be a function.');
	}
	if (output.confirmFileSizeWarning !== undefined && typeof output.confirmFileSizeWarning !== 'function') {
		throw new TypeError('Soundscaper file size confirmation must be a function.');
	}
	return output;
}

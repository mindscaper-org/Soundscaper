/* SPDX-License-Identifier: AGPL-3.0-only */

import { createSoundscaperNativeServicesMenuItems } from '../common/editor/ui/soundscaper-native-services-menu.ts';
import { createSoundscaperWorkflowApplicationMenuItems } from '../common/editor/ui/soundscaper-workflow-application-menu.ts';
import { appendParallelStackProcessingMenu } from '../common/editor/ui/parallel-stack-menu.ts';
import { createAraApplicationMenuItems } from '../common/editor/ui/ara-application-menu.ts';
import { resolveVampAnalysisSelection } from '../common/editor/vamp-analysis-selection.ts';

const EMPTY_ITEMS = Object.freeze([]);

export { createLinkedAudioRecoveryMenuItems as createFramescaperEditControlMenuItems }
	from '../common/editor/ui/linked-audio-recovery-menu-model.ts';

export function createFramescaperVideoTrimApplicationMenuItems() {
	return EMPTY_ITEMS;
}

export function createFramescaperVideoFinishingMenuItems() {
	return EMPTY_ITEMS;
}

export function createApplicationMenuProductItems({
	productId, capabilities = {}, project, snapshot = {}, durationFrames = 0, editBlocked, copy, actions,
}) {
	const workflowRuntime = actions.soundscaperWorkflow || null;
	const run = actions.run || ((operation) => operation());
	const readOnly = snapshot.readOnly === true;
	const workflows = createSoundscaperWorkflowApplicationMenuItems({
		productId,
		capabilities: workflowRuntime ? capabilities : {},
		project,
		selectedTrackId: snapshot.selectedTrackId ?? null,
		freezeStatus: workflowRuntime?.freezeStatus,
		freezeActionsAvailable: workflowRuntime?.freezeActionsAvailable === true,
		editingBlocked: editBlocked,
		readOnly,
		copy,
	}, {
		openMasteringSequences: () => workflowRuntime?.openMasteringSequences?.(),
		freeze: (operation, trackId) => run(() => workflowRuntime?.freeze(operation, trackId)),
	});
	const nativeRuntime = actions.soundscaperNativeServices || null;
	const nativeSnapshot = nativeRuntime?.snapshot ?? null;
	const canEditNativeSelection = productId === 'soundscaper' && nativeSnapshot !== null && !editBlocked && !readOnly;
	const nativeServices = createSoundscaperNativeServicesMenuItems({
		productId,
		runtimeAvailable: nativeRuntime !== null,
		snapshot: nativeSnapshot,
		analyzerRuntimeAvailable: nativeRuntime?.vampAnalyzerAvailable,
		effectTargetAvailable: canEditNativeSelection && Boolean(project?.tracks?.some(track => track.type === 'audio' && track.id === snapshot.selectedTrackId)),
		analyzerSelectionAvailable: canEditNativeSelection && nativeRuntime?.vampAnalyzerAvailable !== false
			&& Boolean(resolveVampAnalysisSelection(project, snapshot.selectedClipId ?? null, durationFrames)),
		editingBlocked: editBlocked,
		readOnly,
		copy,
	}, { open: (surface, stablePluginId) => nativeRuntime?.open(surface, stablePluginId) });
	const araItems = createAraApplicationMenuItems({ productId, project, available: Boolean(actions.araClipEditing),
		selectedClipId: snapshot.selectedClipId, editingBlocked: editBlocked, readOnly, copy },
		() => actions.araClipEditing?.open());
	return Object.freeze({
		...workflows,
		tracks: workflows.tracks,
		generate: EMPTY_ITEMS,
		effect: Object.freeze([...workflows.effect, ...nativeServices.effect, ...araItems]),
		analyze: Object.freeze([...workflows.analyze, ...nativeServices.analyze]),
		mixer: workflows.mixer,
		tools: Object.freeze([...workflows.tools, ...appendParallelStackProcessingMenu(nativeServices.tools,
			actions.parallelStackProcessing ? { ...actions.parallelStackProcessing, productId, copy } : null,
			(patch) => actions.parallelStackProcessing?.change(patch))]),
		fileImport: actions.importLinkedAudio ? Object.freeze([{
			id: 'import-linked-audio', label: copy.projectBinLinkAudio, preserveLabel: true,
			disabled: editBlocked || readOnly, onClick: actions.importLinkedAudio,
		}]) : EMPTY_ITEMS,
		fileExport: EMPTY_ITEMS,
		view: EMPTY_ITEMS,
	});
}

export function extendApplicationMenuProductPanelItems(panelId, item, productItems) {
	if (panelId !== 'mixer' || !productItems.mixer.length) return [item];
	return [item, ...productItems.mixer];
}

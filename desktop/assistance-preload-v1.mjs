/* SPDX-License-Identifier: AGPL-3.0-only */

import { safeInteger, strictBoolean, subscribePreloadEvent } from './preload-wire-validations.mjs';
import {
	assistanceWorkflowCustodyHandle,
	assistanceWorkflowProducerIpcRequest,
	assistanceWorkflowProducerRequest,
	assistanceWorkflowReservationRequest,
} from './assistance-preload-transfer-validation.mjs';
import {
	assistanceOperationCancellation,
	assistanceOperationId,
	assistanceOperationJob,
	assistanceOperationModels,
	assistanceOperationOutcome,
	assistanceOperationProgress,
	assistanceOperationRequest,
	assistanceOutputClaim,
	assistanceOutputReservation,
	assistanceOutputReservationRequest,
} from './assistance-preload-operation-validation.mjs';
import {
	assistanceCancellation,
	assistanceGarbageCollection,
	assistanceModel,
	assistanceModelId,
	assistanceNotices,
	assistanceProgress,
	assistanceReconciliation,
	assistanceRelocation,
	assistanceSemanticSearchAuthority,
	assistanceSemanticSearchAuthorization,
	assistanceSemanticSearchQuery,
	assistanceSemanticSearchQueryResult,
	assistanceSemanticSearchSession,
	assistanceStatus,
} from './assistance-preload-model-validation.mjs';
import {
	assistanceWorkflowCancellation,
	assistanceWorkflowJob,
	assistanceWorkflowOutcome,
	assistanceWorkflowProgress,
	assistanceWorkflowRequest,
} from './assistance-preload-workflow-validation.mjs';
import { createAssistancePreloadTransfers } from './assistance-preload-transfers.mjs';

const CHANNELS = Object.freeze({
	listAssistanceModels: 'soundscaper:v1:assistance:list',
	installAssistanceModel: 'soundscaper:v1:assistance:install',
	installPreseededAssistanceModel: 'soundscaper:v1:assistance:install-preseeded',
	cancelAssistanceModelInstall: 'soundscaper:v1:assistance:install:cancel',
	reconcileAssistanceModels: 'soundscaper:v1:assistance:reconcile',
	collectAssistanceModelGarbage: 'soundscaper:v1:assistance:garbage-collect',
	listAssistanceModelNotices: 'soundscaper:v1:assistance:notices',
	relocateAssistanceModels: 'soundscaper:v1:assistance:relocate',
	removeAssistanceModel: 'soundscaper:v1:assistance:remove',
	assistanceInstallProgress: 'soundscaper:v1:event:assistance-progress',
	assistanceOperationModels: 'soundscaper:v1:assistance:operation:models',
	assistanceOperationCreate: 'soundscaper:v1:assistance:operation:create',
	assistanceOperationStage: 'soundscaper:v1:assistance:operation:stage',
	assistanceOperationInputPort: 'soundscaper:v1:assistance:operation:input-port',
	assistanceOperationReserve: 'soundscaper:v1:assistance:operation:reserve',
	assistanceOperationRun: 'soundscaper:v1:assistance:operation:run',
	assistanceOperationCancel: 'soundscaper:v1:assistance:operation:cancel',
	assistanceOperationReadOutput: 'soundscaper:v1:assistance:operation:read-output',
	assistanceOperationOutputPort: 'soundscaper:v1:assistance:operation:output-port',
	assistanceOperationRelease: 'soundscaper:v1:assistance:operation:release',
	assistanceOperationProgress: 'soundscaper:v1:event:assistance-operation-progress',
	assistanceWorkflowCreate: 'soundscaper:v1:assistance:workflow:create',
	assistanceWorkflowStage: 'soundscaper:v1:assistance:workflow:stage',
	assistanceWorkflowInputPort: 'soundscaper:v1:assistance:workflow:input-port',
	assistanceWorkflowReserve: 'soundscaper:v1:assistance:workflow:reserve',
	assistanceWorkflowBindProducer: 'soundscaper:v1:assistance:workflow:bind-producer',
	assistanceWorkflowRun: 'soundscaper:v1:assistance:workflow:run',
	assistanceWorkflowCancel: 'soundscaper:v1:assistance:workflow:cancel',
	assistanceWorkflowReadOutput: 'soundscaper:v1:assistance:workflow:read-output',
	assistanceWorkflowOutputPort: 'soundscaper:v1:assistance:workflow:output-port',
	assistanceWorkflowRelease: 'soundscaper:v1:assistance:workflow:release',
	assistanceWorkflowProgress: 'soundscaper:v1:event:assistance-workflow-progress',
	assistanceSemanticSearchOpen: 'soundscaper:v1:assistance:semantic-search:open',
	assistanceSemanticSearchAuthorize: 'soundscaper:v1:assistance:semantic-search:authorize',
	assistanceSemanticSearchRevoke: 'soundscaper:v1:assistance:semantic-search:revoke',
	assistanceSemanticSearchQuery: 'soundscaper:v1:assistance:semantic-search:query',
	assistanceSemanticSearchCancelQuery: 'soundscaper:v1:assistance:semantic-search:cancel-query',
});

export function createAssistancePreloadV1(ipcRenderer, createVideoKeying) {
	const subscribe = (channel, listener, read) => subscribePreloadEvent(ipcRenderer, channel, listener, read);

	const {
		stageAssistanceWorkflowInput,
		readAssistanceWorkflowOutput,
		stageAssistanceOperationInput,
		readAssistanceOperationOutput,
	} = createAssistancePreloadTransfers(ipcRenderer, CHANNELS);

	return Object.freeze({
		listAssistanceModels: () => ipcRenderer.invoke(CHANNELS.listAssistanceModels).then(assistanceStatus),
		installAssistanceModel: (modelId) =>
			ipcRenderer.invoke(CHANNELS.installAssistanceModel, assistanceModelId(modelId)).then(assistanceModel),
		cancelAssistanceModelInstall: (modelId) =>
			ipcRenderer
				.invoke(CHANNELS.cancelAssistanceModelInstall, assistanceModelId(modelId))
				.then(assistanceCancellation),
		installPreseededAssistanceModel: (modelId) =>
			ipcRenderer
				.invoke(CHANNELS.installPreseededAssistanceModel, assistanceModelId(modelId))
				.then((value) => (value === null ? null : assistanceModel(value))),
		reconcileAssistanceModels: () =>
			ipcRenderer.invoke(CHANNELS.reconcileAssistanceModels).then(assistanceReconciliation),
		collectAssistanceModelGarbage: () =>
			ipcRenderer.invoke(CHANNELS.collectAssistanceModelGarbage).then(assistanceGarbageCollection),
		listAssistanceModelNotices: () => ipcRenderer.invoke(CHANNELS.listAssistanceModelNotices).then(assistanceNotices),
		relocateAssistanceModels: () =>
			ipcRenderer
				.invoke(CHANNELS.relocateAssistanceModels)
				.then((value) => (value === null ? null : assistanceRelocation)),
		removeAssistanceModel: (modelId) =>
			ipcRenderer.invoke(CHANNELS.removeAssistanceModel, assistanceModelId(modelId)).then(safeInteger),
		onAssistanceInstallProgress: (listener) =>
			subscribe(CHANNELS.assistanceInstallProgress, listener, assistanceProgress),
		localAssistance: Object.freeze({
			...(createVideoKeying && {
				videoKeying: createVideoKeying({
					invoke: (channel, value) => ipcRenderer.invoke(channel, value),
					claim: assistanceOutputClaim,
				}),
			}),
			models: () => ipcRenderer.invoke(CHANNELS.assistanceOperationModels).then(assistanceOperationModels),
			createJob: () => ipcRenderer.invoke(CHANNELS.assistanceOperationCreate).then(assistanceOperationJob),
			stageInput: stageAssistanceOperationInput,
			reserveOutput: (value) =>
				Promise.resolve()
					.then(() => assistanceOutputReservationRequest(value))
					.then((request) => ipcRenderer.invoke(CHANNELS.assistanceOperationReserve, request))
					.then(assistanceOutputReservation),
			run: (value) =>
				Promise.resolve()
					.then(() => assistanceOperationRequest(value))
					.then((request) =>
						ipcRenderer
							.invoke(CHANNELS.assistanceOperationRun, request)
							.then((outcome) => assistanceOperationOutcome(outcome, request)),
					),
			cancel: (jobId) =>
				Promise.resolve()
					.then(() => assistanceOperationId(jobId))
					.then((id) => ipcRenderer.invoke(CHANNELS.assistanceOperationCancel, id))
					.then(assistanceOperationCancellation),
			readOutput: readAssistanceOperationOutput,
			release: (jobId) =>
				Promise.resolve()
					.then(() => assistanceOperationId(jobId))
					.then((id) => ipcRenderer.invoke(CHANNELS.assistanceOperationRelease, id))
					.then((value) => strictBoolean(value, 'Assistance operation release must be boolean')),
			onProgress: (listener) =>
				subscribe(CHANNELS.assistanceOperationProgress, listener, assistanceOperationProgress),
			semanticSearch: Object.freeze({
				open: (value) =>
					Promise.resolve()
						.then(() => assistanceSemanticSearchAuthority(value))
						.then((request) => ipcRenderer.invoke(CHANNELS.assistanceSemanticSearchOpen, request))
						.then(assistanceSemanticSearchSession),
				authorize: (value) =>
					Promise.resolve()
						.then(() => assistanceSemanticSearchAuthorization(value))
						.then((request) => ipcRenderer.invoke(CHANNELS.assistanceSemanticSearchAuthorize, request))
						.then(assistanceSemanticSearchSession),
				revoke: (sessionId) =>
					Promise.resolve()
						.then(() => assistanceOperationId(sessionId))
						.then((id) => ipcRenderer.invoke(CHANNELS.assistanceSemanticSearchRevoke, id))
						.then((value) => strictBoolean(value, 'Assistance semantic-search revocation must be boolean')),
				query: (value) =>
					Promise.resolve()
						.then(() => assistanceSemanticSearchQuery(value))
						.then((request) => ipcRenderer.invoke(CHANNELS.assistanceSemanticSearchQuery, request))
						.then(assistanceSemanticSearchQueryResult),
				cancelQuery: (queryId) =>
					Promise.resolve()
						.then(() => assistanceOperationId(queryId))
						.then((id) => ipcRenderer.invoke(CHANNELS.assistanceSemanticSearchCancelQuery, id))
						.then((value) => strictBoolean(value, 'Assistance semantic-search query cancellation must be boolean')),
			}),
			workflow: Object.freeze({
				createJob: () => ipcRenderer.invoke(CHANNELS.assistanceWorkflowCreate).then(assistanceWorkflowJob),
				run: (value) =>
					Promise.resolve()
						.then(() => assistanceWorkflowRequest(value))
						.then((request) =>
							ipcRenderer
								.invoke(CHANNELS.assistanceWorkflowRun, request)
								.then((outcome) => assistanceWorkflowOutcome(outcome, request)),
						),
				cancel: (jobId) =>
					Promise.resolve()
						.then(() => assistanceOperationId(jobId))
						.then((id) => ipcRenderer.invoke(CHANNELS.assistanceWorkflowCancel, id))
						.then(assistanceWorkflowCancellation),
				readOutput: readAssistanceWorkflowOutput,
				onProgress: (listener) =>
					subscribe(CHANNELS.assistanceWorkflowProgress, listener, assistanceWorkflowProgress),
				custody: Object.freeze({
					stageInput: stageAssistanceWorkflowInput,
					reserveOutput: (value) =>
						Promise.resolve()
							.then(() => assistanceWorkflowReservationRequest(value))
							.then((request) =>
								ipcRenderer
									.invoke(CHANNELS.assistanceWorkflowReserve, request)
									.then((result) => assistanceWorkflowCustodyHandle(result, request, 'output')),
							),
					bindProducer: (value) =>
						Promise.resolve()
							.then(() => assistanceWorkflowProducerRequest(value))
							.then((request) =>
								ipcRenderer
									.invoke(CHANNELS.assistanceWorkflowBindProducer, assistanceWorkflowProducerIpcRequest(request))
									.then((result) => assistanceWorkflowCustodyHandle(result, request, 'input')),
							),
					release: (jobId) =>
						Promise.resolve()
							.then(() => assistanceOperationId(jobId))
							.then((id) => ipcRenderer.invoke(CHANNELS.assistanceWorkflowRelease, id))
							.then((value) => strictBoolean(value, 'Assistance workflow release must be boolean')),
				}),
			}),
		}),
	});
}

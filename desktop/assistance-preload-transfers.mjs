/* SPDX-License-Identifier: AGPL-3.0-only */

import { binary, nativeRecord, nativeRenderInputPortReply } from './preload-wire-validations.mjs';
import {
	assistanceInputOffer,
	assistanceOutputOffer,
	assistanceOutputReadRequest,
	assistanceStageInputRequest,
	assistanceWorkflowCustodyHandle,
	assistanceWorkflowOutputOffer,
	assistanceWorkflowOutputReadRequest,
	assistanceWorkflowStageInputRequest,
} from './assistance-preload-transfer-validation.mjs';
import { assistanceInputClaim } from './assistance-preload-operation-validation.mjs';

export function createAssistancePreloadTransfers(ipcRenderer, CHANNELS) {
	async function stageAssistanceWorkflowInput(value) {
		const request = assistanceWorkflowStageInputRequest(value),
			offer = assistanceInputOffer(
				await ipcRenderer.invoke(CHANNELS.assistanceWorkflowStage, {
					operation: 'prepare',
					jobId: request.jobId,
					workflowId: request.workflowId,
					stageId: request.stageId,
					slotId: request.slotId,
					mediaType: request.mediaType,
					byteLength: request.byteLength,
					sha256: request.sha256,
				}),
				request,
			),
			channel = new MessageChannel(),
			port = channel.port2;
		port.start();
		try {
			ipcRenderer.postMessage(
				CHANNELS.assistanceWorkflowInputPort,
				Object.freeze({ jobId: request.jobId, streamId: offer.streamId, reservation: offer.reservation }),
				[channel.port1],
			);
			let offset = 0,
				sequence = 0;
			while (offset < request.byteLength) {
				const end = Math.min(request.byteLength, offset + offer.reservation.maximumChunkBytes),
					bytes = new Uint8Array(await Blob.prototype.slice.call(request.bytes, offset, end).arrayBuffer()),
					ack = await nativeRenderInputPortReply(
						port,
						Object.freeze({ dataPlaneVersion: 1, type: 'chunk', streamId: offer.streamId, sequence, offset, bytes }),
					);
				if (
					ack?.dataPlaneVersion !== 1 ||
					ack.type !== 'ack' ||
					ack.streamId !== offer.streamId ||
					ack.sequence !== sequence ||
					ack.receivedBytes !== end
				)
					throw new Error('Malformed assistance workflow input acknowledgement');
				offset = end;
				sequence += 1;
			}
			port.postMessage(
				Object.freeze({
					dataPlaneVersion: 1,
					type: 'complete',
					streamId: offer.streamId,
					byteLength: request.byteLength,
					sha256: request.sha256,
				}),
			);
			return assistanceWorkflowCustodyHandle(
				await ipcRenderer.invoke(CHANNELS.assistanceWorkflowStage, {
					operation: 'await',
					jobId: request.jobId,
					streamId: offer.streamId,
				}),
				request,
				'input',
			);
		} finally {
			port.close();
		}
	}

	async function assistanceWorkflowBlobDigest(blob) {
		return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())))
			.map((byte) => byte.toString(16).padStart(2, '0'))
			.join('');
	}

	async function readAssistanceWorkflowOutput(value) {
		const request = assistanceWorkflowOutputReadRequest(value),
			offer = assistanceWorkflowOutputOffer(
				await ipcRenderer.invoke(CHANNELS.assistanceWorkflowReadOutput, request),
				request,
			),
			channel = new MessageChannel(),
			port = channel.port2;
		port.start();
		return new Promise((resolve, reject) => {
			let sequence = 0,
				offset = 0,
				settled = false;
			const chunks = [],
				finish = (error, blob) => {
					if (settled) return;
					settled = true;
					clearTimeout(timeout);
					port.onmessage = null;
					port.onmessageerror = null;
					port.close();
					if (error) reject(error);
					else resolve(blob);
				},
				timeout = setTimeout(() => finish(new Error('Assistance workflow output transfer timed out')), 30000);
			port.onmessageerror = () => finish(new Error('Assistance workflow output MessagePort failed'));
			port.onmessage = (event) => {
				try {
					const message = event.data;
					if (message?.dataPlaneVersion !== 1 || message.streamId !== offer.binding.streamId)
						throw new TypeError('Malformed assistance workflow output message');
					if (message.type === 'cancel')
						return finish(new Error('Assistance workflow output transfer was cancelled'));
					if (message.type === 'chunk') {
						nativeRecord(
							message,
							['dataPlaneVersion', 'type', 'streamId', 'sequence', 'offset', 'bytes'],
							'assistance workflow output chunk',
						);
						const bytes = binary(message.bytes);
						if (
							message.sequence !== sequence ||
							message.offset !== offset ||
							bytes.byteLength < 1 ||
							bytes.byteLength > offer.binding.maximumChunkBytes ||
							offset + bytes.byteLength > offer.binding.byteLength
						)
							throw new TypeError('Malformed assistance workflow output chunk');
						chunks.push(bytes);
						offset += bytes.byteLength;
						port.postMessage(
							Object.freeze({
								dataPlaneVersion: 1,
								type: 'ack',
								streamId: offer.binding.streamId,
								sequence,
								receivedBytes: offset,
							}),
						);
						sequence += 1;
						return;
					}
					nativeRecord(
						message,
						['dataPlaneVersion', 'type', 'streamId', 'byteLength', 'sha256'],
						'assistance workflow output completion',
					);
					if (
						message.type !== 'complete' ||
						message.byteLength !== offer.binding.byteLength ||
						message.sha256 !== offer.binding.sha256 ||
						offset !== offer.binding.byteLength
					)
						throw new TypeError('Malformed assistance workflow output completion');
					port.onmessage = null;
					const blob = new Blob(chunks, { type: offer.mediaType });
					void assistanceWorkflowBlobDigest(blob)
						.then((sha256) => {
							if (sha256 !== offer.binding.sha256) throw new TypeError('Assistance workflow output digest mismatch');
							finish(null, blob);
						})
						.catch((error) => finish(error));
				} catch (error) {
					finish(error);
				}
			};
			try {
				ipcRenderer.postMessage(
					CHANNELS.assistanceWorkflowOutputPort,
					Object.freeze({
						jobId: request.jobId,
						workflowId: request.workflowId,
						workflowClaim: request.claim,
						streamId: offer.binding.streamId,
						binding: offer.binding,
					}),
					[channel.port1],
				);
			} catch (error) {
				finish(error);
			}
		});
	}

	async function stageAssistanceOperationInput(value) {
		const request = assistanceStageInputRequest(value),
			offer = assistanceInputOffer(
				await ipcRenderer.invoke(CHANNELS.assistanceOperationStage, {
					operation: 'prepare',
					jobId: request.jobId,
					role: request.role,
					mediaType: request.mediaType,
					byteLength: request.byteLength,
					sha256: request.sha256,
				}),
				request,
			),
			channel = new MessageChannel(),
			port = channel.port2;
		port.start();
		try {
			ipcRenderer.postMessage(
				CHANNELS.assistanceOperationInputPort,
				Object.freeze({ jobId: request.jobId, streamId: offer.streamId, reservation: offer.reservation }),
				[channel.port1],
			);
			let offset = 0,
				sequence = 0;
			while (offset < request.byteLength) {
				const end = Math.min(request.byteLength, offset + offer.reservation.maximumChunkBytes),
					bytes = new Uint8Array(await Blob.prototype.slice.call(request.bytes, offset, end).arrayBuffer()),
					ack = await nativeRenderInputPortReply(
						port,
						Object.freeze({ dataPlaneVersion: 1, type: 'chunk', streamId: offer.streamId, sequence, offset, bytes }),
					);
				if (
					ack?.dataPlaneVersion !== 1 ||
					ack.type !== 'ack' ||
					ack.streamId !== offer.streamId ||
					ack.sequence !== sequence ||
					ack.receivedBytes !== end
				)
					throw new Error('Malformed assistance input acknowledgement');
				offset = end;
				sequence += 1;
			}
			port.postMessage(
				Object.freeze({
					dataPlaneVersion: 1,
					type: 'complete',
					streamId: offer.streamId,
					byteLength: request.byteLength,
					sha256: request.sha256,
				}),
			);
			return assistanceInputClaim(
				await ipcRenderer.invoke(CHANNELS.assistanceOperationStage, {
					operation: 'await',
					jobId: request.jobId,
					streamId: offer.streamId,
				}),
			);
		} finally {
			port.close();
		}
	}

	async function readAssistanceOperationOutput(value) {
		const request = assistanceOutputReadRequest(value),
			offer = assistanceOutputOffer(
				await ipcRenderer.invoke(CHANNELS.assistanceOperationReadOutput, request),
				request,
			),
			channel = new MessageChannel(),
			port = channel.port2;
		port.start();
		return new Promise((resolve, reject) => {
			let sequence = 0,
				offset = 0,
				settled = false;
			const chunks = [],
				finish = (error, blob) => {
					if (settled) return;
					settled = true;
					clearTimeout(timeout);
					port.onmessage = null;
					port.onmessageerror = null;
					port.close();
					if (error) reject(error);
					else resolve(blob);
				},
				timeout = setTimeout(() => finish(new Error('Assistance output transfer timed out')), 30000);
			port.onmessageerror = () => finish(new Error('Assistance output MessagePort failed'));
			port.onmessage = (event) => {
				try {
					const message = event.data;
					if (message?.dataPlaneVersion !== 1 || message.streamId !== offer.binding.streamId)
						throw new TypeError('Malformed assistance output message');
					if (message.type === 'cancel') return finish(new Error('Assistance output transfer was cancelled'));
					if (message.type === 'chunk') {
						nativeRecord(
							message,
							['dataPlaneVersion', 'type', 'streamId', 'sequence', 'offset', 'bytes'],
							'assistance output chunk',
						);
						const bytes = binary(message.bytes);
						if (
							message.sequence !== sequence ||
							message.offset !== offset ||
							bytes.byteLength < 1 ||
							bytes.byteLength > offer.binding.maximumChunkBytes ||
							offset + bytes.byteLength > offer.binding.byteLength
						)
							throw new TypeError('Malformed assistance output chunk');
						chunks.push(bytes);
						offset += bytes.byteLength;
						port.postMessage(
							Object.freeze({
								dataPlaneVersion: 1,
								type: 'ack',
								streamId: offer.binding.streamId,
								sequence,
								receivedBytes: offset,
							}),
						);
						sequence += 1;
						return;
					}
					nativeRecord(
						message,
						['dataPlaneVersion', 'type', 'streamId', 'byteLength', 'sha256'],
						'assistance output completion',
					);
					if (
						message.type !== 'complete' ||
						message.byteLength !== offer.binding.byteLength ||
						message.sha256 !== offer.binding.sha256 ||
						offset !== offer.binding.byteLength
					)
						throw new TypeError('Malformed assistance output completion');
					finish(null, new Blob(chunks, { type: request.claim.mediaType }));
				} catch (error) {
					finish(error);
				}
			};
			try {
				ipcRenderer.postMessage(
					CHANNELS.assistanceOperationOutputPort,
					Object.freeze({ jobId: request.jobId, streamId: offer.binding.streamId, binding: offer.binding }),
					[channel.port1],
				);
			} catch (error) {
				finish(error);
			}
		});
	}

	return {
		stageAssistanceWorkflowInput,
		readAssistanceWorkflowOutput,
		stageAssistanceOperationInput,
		readAssistanceOperationOutput,
	};
}

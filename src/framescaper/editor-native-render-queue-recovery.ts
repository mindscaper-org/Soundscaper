/* SPDX-License-Identifier: AGPL-3.0-only */

import { findNativeLegacyVideoFormat, NATIVE_LEGACY_VIDEO_FORMATS } from '../common/editor/native-legacy-video-formats.ts';
import type { FramescaperNativeQueueProjection, FramescaperNativeServicesBridge } from '../common/editor/ui/framescaper-native-services-bridge.ts';
import { closedRecord, exactOpaqueId, nonNegativeInteger } from '../common/editor/ui/framescaper-native-services-value-validation.ts';
import {
	FRAMESCAPER_NATIVE_WEBM_CODECS,
	snapshotFramescaperNativeRenderDeliveryRequestNativeMedia,
	type FramescaperNativeRenderDeliveryRequestNativeMedia,
} from './editor-native-project-action-requests.ts';

export interface FramescaperQueueDelivery {
	readonly projectId: string;
	readonly projectRevision: number;
	readonly delivery: FramescaperNativeRenderDeliveryRequestNativeMedia;
}

export interface FramescaperCarrierRecovery {
	readonly jobId: string;
	readonly planFingerprint: string;
	readonly rootGrantId: string;
	readonly sampleDuration: number;
}

export async function recoverFramescaperQueueDelivery(
	bridge: FramescaperNativeServicesBridge,
	job: FramescaperNativeQueueProjection,
	projectRevision: number,
): Promise<Readonly<{ delivery: FramescaperNativeRenderDeliveryRequestNativeMedia; recovery: FramescaperCarrierRecovery | null }>> {
	const prefix = renderDestinationPrefix(job.projectId, projectRevision);
	const suffix = job.relativeDestination.startsWith(prefix) ? job.relativeDestination.slice(prefix.length) : '';
	const metadata = bridge.carrierRecoveryDelivery
		? closedRecord(await bridge.carrierRecoveryDelivery({ jobId: job.jobId }),
			['quality', 'planFingerprint', 'projectRevision', 'rootGrantId', 'sampleDuration'], 'Native carrier recovery') : null;
	if (metadata && (nonNegativeInteger(metadata.projectRevision, 'paused job revision') !== projectRevision
		|| typeof metadata.planFingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(metadata.planFingerprint))) {
		throw new Error('The paused carrier belongs to a different project revision or lost its exact plan identity.');
	}
	const recovery = metadata === null ? null : Object.freeze({ jobId: job.jobId,
		planFingerprint: metadata.planFingerprint as string, rootGrantId: exactOpaqueId(metadata.rootGrantId, 'destination grant id'),
		sampleDuration: nonNegativeInteger(metadata.sampleDuration, 'saved render duration') });
	let delivery: FramescaperNativeRenderDeliveryRequestNativeMedia;
	if (job.taskKind === 'encoded-export') {
		const legacy = NATIVE_LEGACY_VIDEO_FORMATS.find(({ id, format }) => suffix === `-${id}.${format.extension}`);
		const webm = FRAMESCAPER_NATIVE_WEBM_CODECS.find((codec) => suffix === `-${codec}.webm`);
		const intent = legacy ? { kind: 'encoded-legacy-video', format: legacy.id }
			: webm && metadata ? { kind: 'encoded-webm', codec: webm, quality: metadata.quality } : undefined;
		delivery = snapshotFramescaperNativeRenderDeliveryRequestNativeMedia(intent);
	} else if (job.taskKind === 'image-sequence-export') {
		const match = /^-(?<num>[1-9][0-9]{0,6})-(?<den>[1-9][0-9]{0,6})-(?<format>png|tiff|openexr)$/u.exec(suffix);
		if (!match?.groups) throw new Error('The selected nativeMedia image-sequence recovery destination lost its exact delivery intent.');
		delivery = snapshotFramescaperNativeRenderDeliveryRequestNativeMedia({
			kind: 'image-sequence', format: match.groups.format,
			frameRate: { num: Number(match.groups.num), den: Number(match.groups.den) }, preserveAlpha: true,
		});
	} else {
		throw new Error('The selected nativeMedia carrier regeneration has an unsupported queue task.');
	}
	if (job.relativeDestination !== framescaperNativeQueueDestination({ projectId: job.projectId, projectRevision, delivery })) {
		throw new Error('The selected nativeMedia carrier regeneration destination is stale.');
	}
	return Object.freeze({ delivery, recovery });
}

export function framescaperNativeQueueDestination({ projectId, projectRevision, delivery }: FramescaperQueueDelivery): string {
	const prefix = renderDestinationPrefix(projectId, projectRevision);
	if (delivery.kind === 'encoded-legacy-video') {
		const { id, format } = findNativeLegacyVideoFormat(delivery.format)!;
		return `${prefix}-${id}.${format.extension}`;
	}
	return delivery.kind === 'encoded-mov' ? `${prefix}.mov`
		: delivery.kind === 'encoded-webm' ? `${prefix}-${delivery.codec}.webm`
		: `${prefix}-${String(delivery.frameRate.num)}-${String(delivery.frameRate.den)}-${delivery.format}`;
}

function renderDestinationPrefix(projectId: string, projectRevision: number): string {
	return `renders/framescaper-${projectId}-r${String(projectRevision)}`;
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	validateSoundscaperDeliveryDescriptionV1,
	validateSoundscaperDeliveryResultV1,
	type SoundscaperDeliveryDescriptionV1,
	type SoundscaperDeliveryResultV1,
} from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import type { DeliveryReport } from '../src/common/editor/delivery-report.ts';
import type { SoundscaperDeliveryPublicationAttempt } from './soundscaper-delivery-service-contract.ts';

export function exactJournalArtifact(
	artifact: Readonly<{ byteLength: number; sha256: string }> | null,
	journal: Record<string, unknown>,
): boolean {
	return Boolean(artifact && artifact.byteLength === Number(journal.byte_length)
		&& artifact.sha256 === journal.sha256);
}

export function resultFor(
	row: SoundscaperDeliveryPublicationAttempt,
	description: SoundscaperDeliveryDescriptionV1,
	report: DeliveryReport,
): SoundscaperDeliveryResultV1 {
	return validateSoundscaperDeliveryResultV1({
		kind: 'soundscaper-delivery-result', version: 1,
		projectIdentity: description.projectIdentity,
		planFingerprint: description.planFingerprint,
		publication: {
			fileName: row.final_name, byteLength: row.staged_byte_length, sha256: row.staged_sha256,
		},
		report,
	}, description);
}

export function journalResult(journal: Record<string, unknown>): SoundscaperDeliveryResultV1 {
	const description = validateSoundscaperDeliveryDescriptionV1(JSON.parse(String(journal.description_json)));
	const result = validateSoundscaperDeliveryResultV1(JSON.parse(String(journal.result_json)), description);
	const { fileName, byteLength, sha256 } = result.publication;
	if (fileName !== journal.final_name || byteLength !== journal.byte_length || sha256 !== journal.sha256) {
		throw new Error('The saved Soundscaper delivery publication receipt disagrees with its journal.');
	}
	return result;
}

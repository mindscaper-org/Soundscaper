/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { SoundscaperDeliveryService } from '../../desktop/soundscaper-delivery-service.ts';
import type { SoundscaperDeliveryStartOptions } from '../../desktop/soundscaper-delivery-service-contract.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { description } from './soundscaper-delivery-adapter-fixtures.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './soundscaper-delivery-filesystem-fixture.ts';

export function descriptionFor(destinationGrantId: string) {
	return createSoundscaperDeliveryDescriptionV1({
		label: 'Album master', projectIdentity: description().projectIdentity, destinationGrantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', sampleRate: 48_000 },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
}

export function authority(value: ReturnType<typeof descriptionFor>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity,
		planFingerprint: value.planFingerprint,
	});
}

export function admission(...values: ReturnType<typeof descriptionFor>[]) {
	return Object.freeze({
		projectIdentity: values[0]!.projectIdentity,
		planFingerprints: Object.freeze(values.map(({ planFingerprint }) => planFingerprint)),
		saved: true as const, clean: true as const, named: true as const,
	});
}

export function batchDescription(
	destinationGrantId: string,
	batchId: string,
	memberId: string,
	label: string,
) {
	return createSoundscaperDeliveryDescriptionV1({
		label,
		projectIdentity: description().projectIdentity,
		destinationGrantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav' },
			exportPlan: { format: 'wav', memberId, projectRevision: 17 },
			batch: { batchId, memberId, presetId: `preset-${memberId}`, target: { kind: 'project' }, mode: 'mix' },
		}),
	});
}

export async function createFixture(context: TestContext) {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-'));
	const outputRoot = join(root, 'outputs');
	const privateStagingRoot = join(root, 'private-staging');
	await mkdir(outputRoot);
	const filesystem = createSoundscaperDeliveryFilesystemFixture(privateStagingRoot);
	context.after(async () => {
		await rm(root, { recursive: true, force: true });
	});
	return {
		root,
		outputRoot,
		privateStagingRoot,
		filesystem,
		start: (overrides: Partial<SoundscaperDeliveryStartOptions> = {}) => SoundscaperDeliveryService.start({
			databasePath: join(root, 'delivery.sqlite'),
			readProjectIdentity: async (projectId: string) => projectId === 'album-project'
				? { projectId, projectRevision: 17, projectSha256: 'a'.repeat(64) }
				: null,
			filesystem,
			now: () => 1_000,
			...overrides,
		}),
	};
}

export function assertPathless(value: unknown): void {
	const encoded = JSON.stringify(value);
	assert.doesNotMatch(encoded, /rootPath|stagingPath|absolutePath/u);
	assert.doesNotMatch(encoded, /soundscaper-delivery-/u);
}

export async function visibleDeliveryFiles(root: string): Promise<string[]> {
	return readdir(root);
}

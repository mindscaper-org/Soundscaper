/* SPDX-License-Identifier: AGPL-3.0-only */

export async function openTracktionTemporaryPcm(name: string) {
	const { createTemporaryFileSink } = await import('../common/editor/storage/temporary-export-sink.ts');
	return await createTemporaryFileSink(name, {
		temporaryExportClosed: 'The temporary export sink is closed.',
		largeStemsStorageRequired: 'Large exports require file storage.',
		stemArchiveClosed: 'The archive is closed.',
	});
}

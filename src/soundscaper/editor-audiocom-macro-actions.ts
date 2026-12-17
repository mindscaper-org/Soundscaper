/* SPDX-License-Identifier: AGPL-3.0-only */

import type { createAudioEditorController } from '../common/editor/app.js';
import { selectedAudioComServerUrl } from '../common/editor/advanced-preferences.ts';

type Controller = ReturnType<typeof createAudioEditorController>;

/** Use the visible editor's provider in an isolated file batch, without sharing its project. */
export function bindSoundscaperAudiocomMacroActions(controller: Controller, getOrigin = () => selectedAudioComServerUrl(controller.getSnapshot().preferences)) {
	const project = controller.actions.project;
	const captureProjectAssertion = () => {
		const token = controller.captureProjectGeneration();
		const origin = getOrigin();
		return () => {
			controller.assertProjectGeneration(token);
			if (origin !== getOrigin()) throw new DOMException('The audio provider changed.', 'AbortError');
		};
	};
	const load = async (signal: AbortSignal) => {
		const assertCurrent = captureProjectAssertion();
		const { createAudiocomOpenActions } = await import('../common/editor/controller/import/audiocom-project-actions.ts');
		signal.throwIfAborted();
		assertCurrent();
		return createAudiocomOpenActions({ getProject: () => controller.project, getOrigin, captureProjectAssertion,
			openProject: project.openAudacityProject, createProject: project.create, importAudio: project.importFiles, removeProject: project.remove });
	};
	controller.actions.macros.bindCloudProjectActions({
		async openCloudProject(id, snapshot, signal) {
			return (await load(signal)).openCloudProject(id, snapshot, signal);
		},
		async openCloudAudio(id, signal) {
			return (await load(signal)).openCloudAudio(id, signal);
		},
	});
}

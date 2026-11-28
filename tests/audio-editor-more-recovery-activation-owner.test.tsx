/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createStoredProjectOpenActions } from '../src/common/editor/controller/document/stored-project-open-actions.ts';
import ProjectRecoveryDialog from '../src/common/editor/ui/dialogs/ProjectRecoveryDialog.tsx';
import { PROJECT_RECOVERY_COPY_BY_LOCALE } from '../src/common/i18n/editor-project-recovery-copy.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectRecoveryCopy, inspectSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { deferred } from './helpers/async-test-control.ts';
import { installReactTestDom, reactProps } from './helpers/react-test-dom.ts';

test('MP59: dismissed pending File Recovery cannot replace a newer workspace', async context => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const original = createSoundscaperProject({ id: 'recover-pending-original', title: 'Original work' });
	await store.saveProject(original);
	const savedOriginal = await store.loadProject(original.id);
	const before = (await store.listProjectRecoverySummaries()).length;
	const loading = deferred<void>();
	const release = deferred<void>();
	let activeProjectId = original.id;
	let recoveredId: string | undefined;
	const opener = createStoredProjectOpenActions({
		copy: { projectNotFound: 'Project not found' },
		state: { recentProjectIds: [], projects: [] },
		store: { async loadProject(id: string) {
			if (id === recoveredId) {
				loading.resolve();
				await release.promise;
			}
			return store.loadProject(id);
		} },
		sessionTab: () => null,
		switchProject: () => assert.fail('The selected copy is not already open.'),
		getProjectId: () => activeProjectId,
		openProject(project) {
			assert.ok(project && typeof project === 'object' && 'id' in project && typeof project.id === 'string');
			activeProjectId = project.id;
		},
	});
	const dom = installReactTestDom();
	const keyListeners = new Set<EventListenerOrEventListenerObject>();
	const add = document.addEventListener.bind(document);
	const remove = document.removeEventListener.bind(document);
	document.addEventListener = (type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
		if (type === 'keydown' && listener) keyListeners.add(listener);
		if (listener) add(type, listener, options);
	};
	document.removeEventListener = (type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
		if (type === 'keydown' && listener) keyListeners.delete(listener);
		if (listener) remove(type, listener, options);
	};
	const root = createRoot(dom.container as unknown as Element);
	const actGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const prior = actGlobal.IS_REACT_ACT_ENVIRONMENT;
	actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
	let completion: Promise<unknown> | undefined;
	function Surface() {
		const [open, setOpen] = useState(true);
		return open ? <ProjectRecoveryDialog initialProjectId={original.id} copy={{ ...PROJECT_RECOVERY_COPY_BY_LOCALE.en, close: 'Close' }}
			actions={{
				list: () => store.listProjectRecoverySummaries(),
				inspect: (id) => inspectSoundscaperProjectRecovery(store, id),
				recover(inspection, index) {
					completion = createSoundscaperProjectRecoveryCopy(store, inspection, index).then(({ project }) => {
						recoveredId = project.id;
						return opener.openById(project.id);
					});
					return completion;
				},
			}}
			run={operation => operation()} onClose={() => setOpen(false)} /> : null;
	}
	try {
		await act(async () => { root.render(<Surface />); });
		const button = dom.container.querySelectorAll('button').find(value => value.textContent === PROJECT_RECOVERY_COPY_BY_LOCALE.en.projectRecoveryCreate);
		assert.ok(button);
		assert.equal(reactProps(button).disabled, false);
		await act(async () => { reactProps(button).onClick(); await loading.promise; });
		assert.equal((await store.listProjectRecoverySummaries()).length, before + 1);
		await act(async () => {
			let prevented = false;
			const event = { key: 'Escape', get defaultPrevented() { return prevented; }, isComposing: false,
				preventDefault() { prevented = true; } } as KeyboardEvent;
			for (const listener of keyListeners) {
				if (typeof listener === 'function') listener(event);
				else listener.handleEvent(event);
			}
		});
		assert.equal(dom.find('[data-project-recovery-dialog="true"]'), null);
		const newer = createSoundscaperProject({ id: 'newer-workspace', title: 'New workspace after dismissal' });
		await store.saveProject(newer);
		await opener.openById(newer.id);
		release.resolve();
		assert.ok(completion);
		await act(async () => { assert.equal(await completion, null); });
		assert.equal(activeProjectId, newer.id, 'a superseded open cannot activate over the newer workspace');
		assert.ok(recoveredId);
		const beforeRetry = await store.listProjectRecoverySummaries();
		await opener.openById(recoveredId);
		assert.equal(activeProjectId, recoveredId);
		assert.deepEqual(await store.listProjectRecoverySummaries(), beforeRetry);
		assert.deepEqual(await store.loadProject(original.id), savedOriginal);
	} finally {
		release.resolve();
		await completion?.catch(() => undefined);
		await act(async () => root.unmount());
		actGlobal.IS_REACT_ACT_ENVIRONMENT = prior;
		dom.restore();
	}
});

test('MP59: startup recovery can activate a copy when no document is open', async context => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const original = createSoundscaperProject({ id: 'recover-startup-empty' });
	await store.saveProject(original);
	let activeProjectId: string | null = null;
	const inspection = await inspectSoundscaperProjectRecovery(store, original.id);
	const result = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
	const opener = createStoredProjectOpenActions({
		copy: { projectNotFound: 'Project not found' },
		state: { recentProjectIds: [], projects: [] },
		store,
		sessionTab: () => null,
		switchProject: () => assert.fail('No document is open.'),
		getProjectId: () => activeProjectId,
		openProject(project) {
			assert.deepEqual(project, result.project);
			activeProjectId = result.project.id;
		},
	});
	await opener.openById(result.project.id);
	assert.equal(activeProjectId, result.project.id);
});

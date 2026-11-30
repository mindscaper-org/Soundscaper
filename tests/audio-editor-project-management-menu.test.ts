/* SPDX-License-Identifier: AGPL-3.0-only */

import { GERMAN_COPY } from './helpers/translation-catalogs.ts';

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMenuActionFixture } from './helpers/application-menu-fixture.ts';

import createApplicationMenus from '../src/common/editor/ui/application-menus.js';
import { createCurrentAudioEditorProject } from '../src/common/editor/project-current.ts';
import { WORKSPACE_PANEL_IDS } from '../src/common/editor/ui/workspace/workspace-panel-model.ts';
import { ENGLISH_COPY } from '../src/common/i18n/catalogs.js';

interface MenuItem {
	readonly id?: string;
	readonly label?: string;
	readonly disabled?: boolean;
	readonly items?: readonly MenuItem[];
	readonly onClick?: () => unknown;
}

const COMMANDS = [
	['local-projects', 'projectsTitle', 'openProjects'],
	['consolidate-media', 'consolidateMedia', 'consolidateMedia'],
	['trim-media', 'trimMedia', 'trimMedia'],
	['save-archive-manifest', 'saveArchiveManifest', 'saveArchiveManifest'],
	['project-properties', 'metadata', 'openMetadata'],
	['rename-project', 'renameProject', 'renameProject'],
	['duplicate-project', 'duplicateProject', 'duplicateProject'],
	['delete-project', 'deleteProject', 'deleteProject'],
	['clear-data', 'clearData', 'clearData'],
] as const;

const RECOVERY_COMMANDS = [
	['recover-project', 'projectRecoveryMenu', 'openProjectRecovery'],
	['recover-audacity-project', 'recoverAudacityProjectMenu', 'openAudacityRecovery'],
] as const;

function commandsFor(productId: string) {
	return productId === 'soundscaper'
		? [COMMANDS[0], ...RECOVERY_COMMANDS, ...COMMANDS.slice(1)]
		: COMMANDS;
}

test('File groups eleven Soundscaper and nine Framescaper project commands in both locales', () => {
	for (const productId of ['soundscaper', 'framescaper']) {
		for (const locale of ['en', 'de'] as const) {
			const { file, management, copy } = menuFixture({ productId, locale });
			const commands = commandsFor(productId);
			assert.equal(management.label, locale === 'en' ? 'Project management' : 'Projektverwaltung');
			assert.deepEqual(management.items?.filter((item) => item.id).map((item) => item.id),
				commands.map(([id]) => id));
			for (const [id, copyKey] of commands) {
				assert.equal(file.items?.some((item) => item.id === id), false, `${id} remains in File`);
				const label = id === 'project-properties' && locale === 'en'
					? 'Project properties' : copy[copyKey];
				assert.equal(management.items?.find((item) => item.id === id)?.label, label);
			}
			for (const id of ['new-project', 'open-project', 'recent-projects', 'save-project', 'export-audio']) {
				assert.ok(file.items?.some((item) => item.id === id), `${id} stays in File`);
			}
		}
	}
});

test('desktop File menus omit temporary project administration', () => {
	for (const productId of ['soundscaper', 'framescaper']) {
		const { management } = menuFixture({ productId, desktop: true });
		const commandIds = management.items?.map(item => item.id);
		for (const id of ['local-projects', 'duplicate-project', 'delete-project', 'clear-data']) {
			assert.ok(!commandIds?.includes(id), id);
		}
		assert.equal(commandIds?.includes('recover-project'), productId === 'soundscaper');
	}
});

test('Project management preserves every command action', () => {
	for (const productId of ['soundscaper', 'framescaper']) {
		const { management, calls } = menuFixture({ productId, manifest: true });
		const commands = commandsFor(productId);
		for (const [id] of commands) {
			const item = management.items?.find((entry) => entry.id === id);
			assert.equal(item?.disabled, false, id);
			assert.equal(typeof item?.onClick, 'function', id);
			item?.onClick?.();
		}
		assert.deepEqual(calls, commands.map(([, , action]) => action));
	}
});

test('nested commands preserve busy, read-only and archive availability rules', () => {
	const editingCommands = new Set(['consolidate-media', 'trim-media', 'rename-project', 'delete-project']);
	for (const state of [
		{ blocked: false, editBlocked: false, manifest: false },
		{ blocked: false, editBlocked: true, manifest: true },
		{ blocked: true, editBlocked: true, manifest: true },
	]) {
		const { management } = menuFixture(state);
		for (const [id] of commandsFor('soundscaper')) {
			const expected = id === 'save-archive-manifest' ? !state.manifest
				: editingCommands.has(id) ? state.editBlocked : state.blocked;
			assert.equal(management.items?.find((item) => item.id === id)?.disabled, expected, id);
		}
	}
});

function menuFixture({ productId = 'soundscaper', locale = 'en', blocked = false,
	editBlocked = false, manifest = false, desktop = false }: {
	productId?: string; locale?: 'en' | 'de'; blocked?: boolean; editBlocked?: boolean; manifest?: boolean; desktop?: boolean;
} = {}) {
	const calls: string[] = [];
	const copy = locale === 'de' ? GERMAN_COPY : ENGLISH_COPY;
	const project = createCurrentAudioEditorProject();
	const menus = createApplicationMenus({
		productId, aboutLabel: 'About', capabilities: {}, locale, copy, project, desktop,
		snapshot: {
			project, selectedTrackId: null,
			archiveManifest: manifest ? { manifest: { members: [] } } : null,
			preferences: { workspace: {
				activeId: 'editing', custom: [],
				panels: Object.fromEntries(WORKSPACE_PANEL_IDS.map((id) => [id, { visible: false }])),
			}, view: {} },
			history: { canUndo: false, canRedo: false, hasClipboard: false },
			effects: { selectionTypes: [], canRepeatLast: false },
		},
		blocked, editBlocked, handoffBlocked: false, showArmControls: false,
		selectionActive: false, selectedClip: null, durationFrames: 0,
		effectsPanelOpen: false, projectBinEffectivelyOpen: false, uiFlags: {},
		actionRuntime: null,
		actions: createMenuActionFixture({}, (key) => { calls.push(key); }),
	}) as readonly MenuItem[];
	const file = menus.find((menu) => menu.id === 'file');
	assert.ok(file);
	const management = file.items?.find((item) => item.id === 'project-management');
	assert.ok(management, 'File offers Project management');
	calls.length = 0;
	return { file, management, copy, calls };
}

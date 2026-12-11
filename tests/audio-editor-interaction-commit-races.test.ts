/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('new shortcut rows reconcile controlled input during the layout commit', async () => {
	// The row owns its own fields now that a command can hold several bindings,
	// so the reconciliation lives with the editable entries rather than in the
	// preferences dialog that mounts them.
	const source = await readFile(new URL(
		'../src/common/editor/ui/dialogs/ShortcutEditorRow.tsx',
		import.meta.url,
	), 'utf8');
	assert.match(source, /useLayoutEffect\(\(\) => \{\s*setEntries\(drafts\?\.get\(preferenceId\) \?\? localDraft\.current \?\? editableEntries\(persisted\)\);/u);
});

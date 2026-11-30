/* SPDX-License-Identifier: AGPL-3.0-only */
import { resolveSubprojectCopy } from '../../i18n/editor-subproject-copy.ts';

export function createSubprojectMenuItems(productId: string, copy: Readonly<Record<string, string>>,
	blocked: boolean, open: () => unknown, insertFile?: () => unknown, hasLinks = false) {
	if (productId !== 'soundscaper') return [];
	const text = resolveSubprojectCopy(copy);
	const manage = { id: 'subprojects', label: text.title, preserveLabel: true,
		tooltipKey: 'subprojects', disabled: blocked, onClick: open };
	if (!insertFile) return [manage];
	return [{ ...manage, id: 'insert-subproject', tooltipKey: 'insert-subproject',
		label: text.insert, onClick: insertFile }, ...(hasLinks ? [manage] : [])];
}

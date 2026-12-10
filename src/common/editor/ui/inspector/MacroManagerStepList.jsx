/* SPDX-License-Identifier: AGPL-3.0-only */

import { useRef, useState } from 'react';
import { ContextMenu } from '@soundscaper/design-system/ContextMenu';
import { ContextMenuItem } from '@soundscaper/design-system/ContextMenuItem';
import { Icon } from '@soundscaper/design-system/Icon';
import { useComponentCopy } from '@soundscaper/design-system/contexts/ComponentCopyContext';
import EffectPicker from './EffectPicker.jsx';
import { isMacroCommandStep } from '../../macro-command-steps.ts';
import { safeEffectLabel } from './effect-helpers.ts';
import { useMacroStepRemovalFocus } from './useMacroStepRemovalFocus.ts';
import './macro-step-grid.css';

const COLUMN_COUNT = 3;

/** A single tab stop with cell-to-cell navigation for the steps in execution order. */
export default function MacroManagerStepList({
	copy, gridLabel = copy.macroManager, effects, effectTypes, replaceEffectOptions,
	onAddEffect, onRemoveEffect, onReorderEffect, onReplaceEffect, onSelectEffect,
}) {
	const { copy: controls } = useComponentCopy();
	const [anchor, setAnchor] = useState(null);
	const [menu, setMenu] = useState(null);
	const [drag, setDrag] = useState(null);
	const [active, setActive] = useState(null);
	const [moving, setMoving] = useState(null);
	const listRef = useRef(null);
	const captureRemoval = useMacroStepRemovalFocus(listRef, effects);
	const focused = effects.some(effect => effect.id === active?.id) ? active : { id: effects[0]?.id, col: 0 };

	const onGridKey = (event) => {
		const target = event.target;
		if (!(target instanceof HTMLElement) || !target.hasAttribute('data-macro-step-cell')) return;
		const row = Number(target.dataset.macroStepRow);
		const col = Number(target.dataset.macroStepCell);
		const edit = event.ctrlKey || event.metaKey;
		const moveMode = col === COLUMN_COUNT - 1 && moving === effects[row]?.id;
		const vertical = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
		if (event.altKey || event.shiftKey) return;
		if ((moveMode || edit) && vertical) {
			event.preventDefault(); event.stopPropagation();
			onReorderEffect(row, row + vertical);
			return;
		}
		if (moveMode && event.key === 'Escape') {
			event.preventDefault(); event.stopPropagation(); setMoving(null);
			return;
		}
		let nextRow = row + vertical;
		let nextCol = col;
		const readingDirection = event.currentTarget.ownerDocument.dir === 'rtl' ? -1 : 1;
		switch (event.key) {
			case 'ArrowLeft': if (edit) return; nextCol -= readingDirection; break;
			case 'ArrowRight': if (edit) return; nextCol += readingDirection; break;
			case 'Home': nextCol = 0; if (edit) nextRow = 0; break;
			case 'End': nextCol = COLUMN_COUNT - 1; if (edit) nextRow = effects.length - 1; break;
			case 'ArrowUp': case 'ArrowDown': break;
			default: return;
		}
		event.preventDefault(); event.stopPropagation();
		nextRow = Math.max(0, Math.min(effects.length - 1, nextRow));
		nextCol = Math.max(0, Math.min(COLUMN_COUNT - 1, nextCol));
		event.currentTarget.querySelector(`[data-macro-step-row="${nextRow}"][data-macro-step-cell="${nextCol}"]`)?.focus();
	};
	const menuStep = menu && effects.find(effect => effect.id === menu.id);
	return <>
		<div ref={listRef} className="audio-editor-macros-palette__steps" data-macro-steps>
			{effects.length > 0 && <div className="audio-editor-macros-palette__stack" role="grid" aria-label={gridLabel}
				aria-colcount={COLUMN_COUNT} data-macro-effect-stack onKeyDown={onGridKey}
				onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMoving(null); }}
				onDragOver={event => {
					if (!drag) return;
					event.preventDefault(); event.dataTransfer.dropEffect = 'move';
				}}
				onDrop={event => {
					if (!drag) return;
					event.preventDefault(); event.dataTransfer.dropEffect = 'move';
					onReorderEffect(drag.fromIndex, drag.toIndex); setDrag(null);
				}}>
				{effects.map((effect, index) => {
					const label = stepLabel(effect, copy);
					const cell = (col) => ({
						'data-macro-step-row': index, 'data-macro-step-cell': col,
						tabIndex: focused.id === effect.id && focused.col === col ? 0 : -1,
						onFocus: () => {
							setActive({ id: effect.id, col });
							if (col !== COLUMN_COUNT - 1 || moving !== effect.id) setMoving(null);
						},
					});
					return <div key={effect.id} role="row" aria-label={label} draggable
						className={`effect-slot audio-editor-macros-palette__effect${drag?.fromIndex === index ? ' effect-slot--dragging' : ''}`}
						style={drag?.toIndex === index && drag.fromIndex !== index ? { outline: '1px solid var(--accent)' } : undefined}
						onDragStart={event => {
							setDrag({ fromIndex: index, toIndex: index });
							event.dataTransfer.effectAllowed = 'move';
							event.dataTransfer.setData('text/plain', effect.id);
						}}
						onDragOver={event => {
							if (!drag) return;
							event.preventDefault();
							if (drag.toIndex !== index) setDrag({ ...drag, toIndex: index });
						}}
						onDragEnd={() => setDrag(null)}>
						<div role="gridcell"><button {...cell(0)} type="button" className="effect-slot__name-field"
							aria-label={controls.selectEffect} onClick={() => onSelectEffect(effect.id)}>
							<span className="effect-slot__name-text">{label}</span>
						</button></div>
						<div role="gridcell"><button {...cell(1)} type="button" className="effect-slot__settings-button"
							aria-label={controls.effectSettings} aria-haspopup="menu" aria-expanded={menu?.id === effect.id}
							onClick={event => {
								const rect = event.currentTarget.getBoundingClientRect();
								setMenu({ id: effect.id, x: rect.right + 4, y: rect.top, trigger: event.currentTarget });
							}}><Icon name="caret-down" size={16} /></button></div>
						<div role="gridcell"><button {...cell(2)} type="button" aria-pressed={moving === effect.id}
							aria-label={moving === effect.id ? controls.movingEffect : controls.reorderEffect}
							onClick={() => setMoving(current => current === effect.id ? null : effect.id)}>
							<Icon name="gripper" size={16} />
						</button></div>
					</div>;
				})}
			</div>}
			{!effects.length && <p className="audio-editor-panel-hint" data-macro-empty>{copy.macroEmptyHint}</p>}
			<button type="button" className="audio-editor-macros-palette__add-effect" data-macro-add-effect
				onClick={event => setAnchor(event.currentTarget)}><Icon name="plus" size={14} /><span>{copy.addEffect}</span></button>
		</div>
		{menuStep && <ContextMenu isOpen x={menu.x} y={menu.y} ariaLabel={controls.effectSettings} onClose={() => setMenu(null)}>
			<ContextMenuItem label={controls.removeEffect} onClick={() => {
				captureRemoval(menuStep.id, effects.indexOf(menuStep));
				setMenu(null); onRemoveEffect(menuStep.id);
			}} />
			{!isMacroCommandStep(menuStep) && replaceEffectOptions.length > 0 && <>
				<ContextMenuItem isDivider />
				{replaceEffectOptions.map(option => <ContextMenuItem key={option.id} label={option.name} onClick={() => {
					menu.trigger.focus(); setMenu(null); onReplaceEffect(menuStep.id, option.name);
				}} />)}
			</>}
		</ContextMenu>}
		{anchor && <EffectPicker copy={copy} disabled={false} effectTypes={effectTypes} flyout anchor={anchor}
			onClose={() => setAnchor(null)} onChoose={(type) => { onAddEffect(type); setAnchor(null); }} />}
	</>;
}

function stepLabel(step, copy) {
	if (!isMacroCommandStep(step)) return safeEffectLabel(step, copy);
	const params = Object.entries(step.params).map(([name, value]) => `${name} ${String(value)}`).join(', ');
	return params ? `${step.command}: ${params}` : step.command;
}

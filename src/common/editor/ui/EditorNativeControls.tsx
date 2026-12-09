/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ComponentPropsWithRef } from 'react';
import { Button, type ButtonProps } from '@soundscaper/design-system/Button';
import './editor-native-controls.css';

/** Design-system button with native React event and ref types for editor surfaces. */
export function EditorButton({ children, className = '', onClick, ...native }: Omit<ComponentPropsWithRef<'button'>, 'style'>) {
	return <Button {...native} className={`editor-button ${className}`} onClick={onClick as ButtonProps['onClick']}>{children}</Button>;
}

// Keep native form submission, selection, file picking and numeric constraints
// while applying the editor's shared input appearance.
export function EditorInput({ className = '', ...native }: ComponentPropsWithRef<'input'>) {
	return <input {...native} className={`editor-native-field ${className}`} />;
}

export function EditorSelect({ className = '', ...native }: ComponentPropsWithRef<'select'>) {
	return <select {...native} className={`editor-native-field ${className}`} />;
}

export function EditorTextarea({ className = '', ...native }: ComponentPropsWithRef<'textarea'>) {
	return <textarea {...native} className={`editor-native-field ${className}`} />;
}

export function EditorDisclosureTrigger({ className = '', ...native }: ComponentPropsWithRef<'summary'>) {
	return <summary {...native} className={`editor-disclosure-trigger ${className}`} />;
}

export function EditorProgress({ className = '', ...native }: ComponentPropsWithRef<'progress'>) {
	return <progress {...native} className={`editor-native-field ${className}`} />;
}

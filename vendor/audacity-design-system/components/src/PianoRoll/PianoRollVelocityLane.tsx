/* SPDX-License-Identifier: AGPL-3.0-only */
import React, { useMemo, useRef, useState, type PointerEvent } from 'react';
import type { MidiNote } from '@audacity-ui/core';
import { useTheme } from '../ThemeProvider';
import './PianoRollVelocityLane.css';

type VelocityNote = Omit<Pick<MidiNote, 'id' | 'pitch' | 'selected' | 'startTime' | 'velocity'>, 'id'> & { readonly id: string };

interface Props {
  readonly notes: readonly VelocityNote[];
  readonly width: number;
  readonly pixelsPerSecond: number;
  readonly scrollX: number;
  readonly label: string;
  readonly disabled: boolean;
  readonly onSelect: (id: string) => void;
  readonly onChange: (id: string, velocity: number) => void;
}

const MIN_VELOCITY = 1;
const MAX_VELOCITY = 127;
const BAR_WIDTH = 8;

function clampVelocity(value: number): number {
  return Math.max(MIN_VELOCITY, Math.min(MAX_VELOCITY, Math.round(value)));
}

/** Velocity bars share the note grid's horizontal coordinate space. */
export function PianoRollVelocityLane({ notes, width, pixelsPerSecond, scrollX, label, disabled, onSelect, onChange }: Props) {
  const { theme } = useTheme();
  const lane = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; pointerId: number; startY: number; original: number; next: number } | null>(null);
  const [draft, setDraft] = useState<{ id: string; velocity: number } | null>(null);
  const bars = useMemo(() => notes.flatMap(note => {
    const x = note.startTime * pixelsPerSecond - scrollX;
    return x + BAR_WIDTH > 0 && x < width ? [{ note, x }] : [];
  }), [notes, pixelsPerSecond, scrollX, width]);

  const start = (event: PointerEvent<HTMLDivElement>, note: VelocityNote) => {
    if (disabled || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: note.id, pointerId: event.pointerId, startY: event.clientY, original: note.velocity, next: note.velocity };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId || !lane.current || disabled) return;
    const dy = active.startY - event.clientY;
    active.next = dy === 0 ? active.original : clampVelocity(active.original + dy / lane.current.clientHeight * MAX_VELOCITY);
    setDraft({ id: active.id, velocity: active.next });
  };
  const finish = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    drag.current = null;
    setDraft(null);
    if (commit && !disabled && active.next !== active.original) onChange(active.id, active.next);
  };
  return (
    <div ref={lane} className="piano-roll-velocity-lane" role="group" aria-label={label} style={{
      backgroundColor: theme.background.surface.subtle,
      borderColor: theme.border.default,
    }}>
      {bars.map(({ note, x }) => {
        const velocity = draft?.id === note.id ? draft.velocity : note.velocity;
        return <div key={note.id} className="piano-roll-velocity-lane__bar" data-selected={note.selected || undefined}
          role="slider" tabIndex={disabled ? -1 : 0} aria-label={`${label} · ${note.pitch}`} aria-orientation="vertical"
          aria-valuemin={0} aria-valuemax={MAX_VELOCITY} aria-valuenow={velocity} aria-disabled={disabled || undefined}
          style={{ left: x, width: BAR_WIDTH, height: `max(4px, ${velocity / MAX_VELOCITY * 100}%)`, backgroundColor: note.selected ? theme.border.focus : theme.foreground.text.secondary }}
          onFocus={() => { if (!disabled && !note.selected) onSelect(note.id); }}
          onPointerDown={event => start(event, note)} onPointerMove={move}
          onPointerUp={event => finish(event, true)} onPointerCancel={event => finish(event, false)}
          onLostPointerCapture={event => finish(event, false)}
          onKeyDown={event => {
            if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
            const delta = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : 0;
            if (delta === 0 && event.key !== 'Home' && event.key !== 'End') return;
            event.preventDefault();
            event.stopPropagation();
            const next = event.key === 'Home' ? MIN_VELOCITY : event.key === 'End' ? MAX_VELOCITY : clampVelocity(velocity + delta);
            if (next !== velocity) onChange(note.id, next);
          }} />;
      })}
    </div>
  );
}

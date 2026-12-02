/* SPDX-License-Identifier: AGPL-3.0-only */
import type { DropdownOption } from './Dropdown';

export const DROPDOWN_OPTION_HEIGHT = 28;
const VIRTUALIZE_AFTER = 1024;

interface DropdownSearch {
  text: string;
  time: number;
}

export function hasVirtualDropdownOptions(options: readonly DropdownOption[]): boolean {
  return options.length > VIRTUALIZE_AFTER && !options.some(option => option.disabled);
}

export function dropdownOptionWindow(total: number, virtual: boolean, scrollTop: number): [number, number] {
  if (!virtual) return [0, total];
  const first = Math.min(Math.max(0, total - 1), Math.max(0, Math.floor(scrollTop / DROPDOWN_OPTION_HEIGHT) - 2));
  return [first, Math.min(total, first + 14)];
}

export function revealDropdownOption(menu: HTMLDivElement, index: number): number {
  const top = index * DROPDOWN_OPTION_HEIGHT;
  menu.scrollTop = Math.min(top, Math.max(menu.scrollTop, top + DROPDOWN_OPTION_HEIGHT + 8 - menu.clientHeight));
  return menu.scrollTop;
}

export function dropdownKeyboardTarget(options: readonly DropdownOption[], current: number, key: string,
  time: number, search: DropdownSearch): number | undefined {
  switch (key) {
    case 'ArrowDown': return nextEnabledOption(options, current, 1);
    case 'ArrowUp': return nextEnabledOption(options, current, -1);
    case 'Home': return nextEnabledOption(options, -1, 1);
    case 'End': return nextEnabledOption(options, options.length, -1);
    case 'PageDown': return nextEnabledOption(options, Math.min(options.length - 2, current + 7), 1);
    case 'PageUp': return nextEnabledOption(options, Math.max(1, current - 7), -1);
  }
  if (key.length !== 1 || !options.length) return undefined;
  const character = key.toLocaleLowerCase();
  const prefix = time - search.time < 750 && search.text !== character ? search.text + character : character;
  search.text = prefix;
  search.time = time;
  for (let step = prefix.length === 1 ? 1 : 0; step <= options.length; step += 1) {
    const index = (Math.max(0, current) + step) % options.length;
    if (!options[index].disabled && options[index].label.toLocaleLowerCase().startsWith(prefix)) return index;
  }
  return current;
}

function nextEnabledOption(options: readonly DropdownOption[], current: number, direction: 1 | -1): number {
  for (let index = current + direction; index >= 0 && index < options.length; index += direction) {
    if (!options[index].disabled) return index;
  }
  return Math.min(options.length - 1, Math.max(-1, current));
}

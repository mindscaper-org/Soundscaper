import { iconNameToChar } from '../Icon/icon-codes.ts';
import React, { useState, useRef, useEffect, useId, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTheme } from '../ThemeProvider';
import { DROPDOWN_OPTION_HEIGHT, dropdownKeyboardTarget, dropdownOptionWindow, hasVirtualDropdownOptions, revealDropdownOption } from './dropdown-option-navigation';
import '../assets/fonts/musescore-icon.css';
import './Dropdown.css';

export interface DropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
  tooltip?: Readonly<{ id: string; description: string }>;
}

export interface DropdownProps {
  /** Accessible caption for a select-only combobox. */
  ariaLabel?: string;
  /**
   * Available options
   */
  options: DropdownOption[];
  /**
   * Current value
   */
  value?: string;
  /**
   * Placeholder text when no value selected
   */
  placeholder?: string;
  /**
   * Disabled state
   */
  disabled?: boolean;
  /**
   * Change handler
   */
  onChange?: (value: string) => void;
  /**
   * Additional CSS classes
   */
  className?: string;
  /**
   * Width of the dropdown (CSS value)
   */
  width?: string;
  /**
   * Tab index for keyboard navigation
   */
  tabIndex?: number;
}

export const Dropdown: React.FC<DropdownProps> = ({
  options,
  ariaLabel,
  value,
  placeholder = 'Select option',
  disabled = false,
  onChange,
  className = '',
  width,
  tabIndex,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [hoveredIndex, setHoveredIndex] = useState<number>(-1);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const scrollActiveRowRef = useRef(true);
  const menuId = useId();
  const search = useRef({ text: '', time: 0 });
  const [scrollTop, setScrollTop] = useState(0);
  const virtual = hasVirtualDropdownOptions(options);
  const [firstOption, lastOption] = dropdownOptionWindow(options.length, virtual, scrollTop);

  const selectedOption = options.find((opt) => opt.value === value);
  const displayText = selectedOption ? selectedOption.label : placeholder;

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const isClickInsideDropdown = dropdownRef.current?.contains(event.target as Node);
      const isClickInsideMenu = menuRef.current?.contains(event.target as Node);

      if (!isClickInsideDropdown && !isClickInsideMenu) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const handleToggle = () => {
    if (!disabled) {
      search.current.text = '';
      const newIsOpen = !isOpen;
      setIsOpen(newIsOpen);
      if (newIsOpen) {
        scrollActiveRowRef.current = true;
        const selectedIndex = options.findIndex((option) => option.value === value && !option.disabled);
        setHoveredIndex(selectedIndex >= 0 ? selectedIndex : options.findIndex((option) => !option.disabled));
      }
    }
  };

  const handleSelect = (optionValue: string) => {
    if (!options.some((option) => option.value === optionValue && !option.disabled)) return;
    onChange?.(optionValue);
    setIsOpen(false);
    setHoveredIndex(-1);
    // Return focus to trigger button after selection, but only if the dropdown
    // is part of the tab order. When tabIndex={-1} the dropdown is embedded in
    // a composite widget and stealing focus breaks the parent's keyboard handling.
    if (triggerRef.current && tabIndex !== -1) {
      triggerRef.current.focus();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (isOpen) {
        // If dropdown is open and an item is hovered, select it
        if (hoveredIndex >= 0 && hoveredIndex < options.length) {
          handleSelect(options[hoveredIndex].value);
        }
      } else {
        // If dropdown is closed, open it
        handleToggle();
      }
    } else if (e.key === 'Tab' && isOpen) {
      setIsOpen(false);
      setHoveredIndex(-1);
      triggerRef.current?.focus();
    } else if (e.key === 'Escape' && isOpen) {
      // Only handle Escape if dropdown is open
      e.preventDefault();
      e.stopPropagation(); // Prevent Dialog from closing
      setIsOpen(false);
      setHoveredIndex(-1);
      // Return focus to the trigger button
      if (triggerRef.current) {
        triggerRef.current.focus();
      }
    } else if (isOpen) {
      const next = dropdownKeyboardTarget(options, hoveredIndex, e.key, e.timeStamp, search.current);
      if (next === undefined) return;
      e.preventDefault();
      scrollActiveRowRef.current = true;
      setHoveredIndex(next);
    }
    // When dropdown is closed, arrow keys will be handled by parent (TabGroupField)
  };

  // Calculate menu position when dropdown opens and update on scroll
  useEffect(() => {
    const updatePosition = (event?: Event) => {
      if (event?.target === menuRef.current) return;
      if (triggerRef.current) {
        const rect = triggerRef.current.getBoundingClientRect();
        const desiredHeight = Math.min(240, options.reduce((height, option) => height + (option.disabled ? 8 : 28), 10));
        const below = Math.max(0, window.innerHeight - rect.bottom - 12);
        const above = Math.max(0, rect.top - 12);
        const opensAbove = below < desiredHeight && above > below;
        const maxHeight = Math.min(240, opensAbove ? above : below);
        setMenuPosition({
          top: opensAbove ? Math.max(8, rect.top - Math.min(desiredHeight, maxHeight) - 4) : rect.bottom + 4,
          left: Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8)),
          width: Math.min(rect.width, window.innerWidth - 16),
          maxHeight,
        });
      }
    };

    if (isOpen) {
      updatePosition();
      window.addEventListener('scroll', updatePosition, true);
      window.addEventListener('resize', updatePosition);
      return () => {
        window.removeEventListener('scroll', updatePosition, true);
        window.removeEventListener('resize', updatePosition);
      };
    } else {
      setMenuPosition(null);
    }
  }, [isOpen, options]);

  // Focus management: when dropdown opens, focus the menu
  useEffect(() => {
    if (!ariaLabel && isOpen && menuRef.current) {
      menuRef.current.focus();
    }
  }, [ariaLabel, isOpen, menuPosition]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu || !scrollActiveRowRef.current || hoveredIndex < 0) return;
    if (virtual) {
      setScrollTop(revealDropdownOption(menu, hoveredIndex));
    } else {
      menu.querySelector('.dropdown__option--hover')?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [hoveredIndex, menuPosition, virtual]);

  const { theme } = useTheme();

  // Trigger + menu backgrounds come from the input-control token, not a
  // hardcoded white: its light value IS #FFFFFF (so light mode / the website
  // is unchanged) while dark mode gets the dark input surface. Without this,
  // the themed --dropdown-text (light in dark mode) sat on a white box.
  const controlBg = theme.background.control.input.idle;

  const style = {
    '--dropdown-bg': controlBg,
    '--dropdown-border': theme.border.input.idle,
    '--dropdown-border-hover': theme.border.input.hover,
    '--dropdown-border-active': theme.border.focus,
    '--dropdown-text': theme.foreground.text.primary,
    '--dropdown-menu-bg': controlBg,
    '--dropdown-menu-shadow': '0px 10px 30px 0px rgba(20, 21, 26, 0.3)',
    '--dropdown-option-hover-bg': theme.background.surface.hover,
    '--dropdown-option-hover-outline': theme.border.focus,
    ...(width ? { width } : {}),
  } as React.CSSProperties;

  const getStateClass = () => {
    if (disabled) return 'dropdown--disabled';
    if (isOpen) return 'dropdown--active';
    return '';
  };

  return (
    <div
      ref={dropdownRef}
      className={`dropdown ${className}`}
      style={style}
      onKeyDown={handleKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`dropdown__trigger ${getStateClass()}`}
        onClick={handleToggle}
        onBlur={ariaLabel ? () => setIsOpen(false) : undefined}
        disabled={disabled}
        role={ariaLabel ? 'combobox' : undefined}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        aria-activedescendant={ariaLabel && isOpen && hoveredIndex >= firstOption && hoveredIndex < lastOption ? `${menuId}-${hoveredIndex}` : undefined}
        tabIndex={tabIndex}
      >
        <span className="dropdown__text">{displayText}</span>
        <span className="dropdown__icon musescore-icon" aria-hidden="true">{iconNameToChar('SMALL_ARROW_DOWN')}</span>
      </button>

      {isOpen && !disabled && menuPosition && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          className="dropdown__menu"
          role="listbox"
          data-menu-option-tooltips={options.some(option => option.tooltip) ? '' : undefined}
          aria-label={ariaLabel || displayText}
          aria-activedescendant={hoveredIndex >= firstOption && hoveredIndex < lastOption ? `${menuId}-${hoveredIndex}` : undefined}
          tabIndex={-1}
          onScroll={virtual ? event => setScrollTop(event.currentTarget.scrollTop) : undefined}
          style={{
            position: 'fixed',
            top: `${menuPosition.top}px`,
            left: `${menuPosition.left}px`,
            width: `${menuPosition.width}px`,
            maxHeight: `${menuPosition.maxHeight}px`,
            boxSizing: 'border-box',
            '--dropdown-menu-bg': controlBg,
            '--dropdown-border': theme.border.input.idle,
            '--dropdown-menu-shadow': '0px 10px 30px 0px rgba(20, 21, 26, 0.3)',
            '--dropdown-text': theme.foreground.text.primary,
            '--dropdown-option-hover-bg': theme.background.surface.hover,
            '--dropdown-option-hover-outline': theme.border.focus,
          } as React.CSSProperties}
        >
          {virtual && <div aria-hidden="true" style={{ height: firstOption * DROPDOWN_OPTION_HEIGHT }} />}
          {options.slice(firstOption, lastOption).map((option, offset) => {
            const index = firstOption + offset;
            if (option.disabled) {
              // Render separator for disabled items
              return (
                <div
                  key={option.value}
                  className="dropdown__separator"
                  role="separator"
                />
              );
            }
            return (
              <div
                key={option.value}
                id={`${menuId}-${index}`}
                className={`dropdown__option ${
                  option.value === value ? 'dropdown__option--selected' : ''
                } ${hoveredIndex === index ? 'dropdown__option--hover' : ''}`}
                onMouseDown={ariaLabel ? event => event.preventDefault() : undefined}
                onClick={() => handleSelect(option.value)}
                onMouseEnter={() => { scrollActiveRowRef.current = false; setHoveredIndex(index); }}
                onMouseLeave={() => { scrollActiveRowRef.current = false; setHoveredIndex(-1); }}
                role="option"
                data-menu-tooltip-id={option.tooltip?.id}
                data-menu-tooltip-description={option.tooltip?.description}
                aria-selected={option.value === value}
                aria-posinset={virtual ? index + 1 : undefined}
                aria-setsize={virtual ? options.length : undefined}
                style={virtual ? { height: DROPDOWN_OPTION_HEIGHT, boxSizing: 'border-box', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : undefined}
              >
                {option.label}
              </div>
            );
          })}
          {virtual && <div aria-hidden="true" style={{ height: (options.length - lastOption) * DROPDOWN_OPTION_HEIGHT }} />}
        </div>,
        document.body
      )}
    </div>
  );
};

export default Dropdown;

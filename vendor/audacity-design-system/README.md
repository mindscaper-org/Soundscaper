# Vendored Audacity design system

In-tree copy of three packages from
[DilsonsPickles/audacity-design-system](https://github.com/DilsonsPickles/audacity-design-system),
vendored at the commit recorded in [UPSTREAM](UPSTREAM) (muse_framework style: plain copy, no
submodule). The application's Vite build compiles this source directly; there is no separate
build step. `check:notices` verifies that the commit and the tag-or-branch recorded in
`UPSTREAM` match the entry in `THIRD_PARTY_LICENSES.md`; upstream does not tag every release,
so a pin may name a branch and commit rather than a tag.

## How it is wired

- `@soundscaper/design-system/*` → `components/src/*` (the app-owned subpath alias; this is
  what feature code imports)
- `@audacity-ui/components` → `components/src/index.ts` (the package barrel, kept so the tree
  resolves under its own upstream name)
- `@audacity-ui/core` → `core/src/index.ts`
- `@audacity-ui/tokens` → `tokens/src/index.ts`

Aliases are declared in `vite.config.mjs` (`resolve.alias`) and `tsconfig.base.json` (`paths`);
all but the subpath alias are file-targeted. Node-run tests resolve the same aliases through tsx
and stub CSS/asset imports via `scripts/node-style-asset-loader.mjs`.

Upstream renamed the components package from `@dilsonspickles/components` to
`@audacity-ui/components` at the currently pinned commit (the `@dilsonspickles` scope was taken
on npmjs and GitHub Packages needed a token even for public reads).

## Rules

- **No deep subpath imports** of `@audacity-ui/components/...` — that alias is file-targeted
  and does not support them, so they resolve to broken paths. Import an individual module
  through `@soundscaper/design-system/<path>` instead, which is what keeps unused components'
  stylesheets out of the bundle.
- **Unused components' CSS does not ship.** Component modules the app never imports are
  tree-shaken along with their stylesheets. App code that renders a component's markup by
  class name *without* mounting the component must import that component's stylesheet
  directly by relative path (see `TimelineFlyouts.jsx` / `AudioEditorMenuBar.jsx`); the
  cascade-layer plugin still applies to it.
- **Do not import** `components/src/style.css`: it is a stale upstream aggregate covering only
  28 of 127 component stylesheets. Component modules import their own CSS; that is the delivery
  path.
- The vendored `package.json` files are provenance + Node module-typing only; their
  `main`/`module`/`exports` fields point at `dist/` artifacts that do not exist here and are
  bypassed by the file-targeted aliases.
- Design-system CSS is placed in the `design-system` cascade layer at build time by `scripts/postcss-audacity-design-system.mjs`
  (keyed on this directory's path). Selectors stay global, including body portals.
  Application overrides are unlayered; website classes and tokens use `website-`.

## Local deviations from upstream

Icon consumers share the named MuseScore inventory in `components/src/Icon/icon-codes.ts`,
also re-exported by the editor's `audacity-iconcodes.js`. Local names cover the bundled
monitor, grid-view, cloud-download, sparkles and sliders glyphs omitted from the pinned
upstream enum. Literal codepoints stay in that inventory; component mappings keep their
existing glyphs. Covered by `tests/vendored-design-system-icon-map.test.ts`.

Tracked so upstream syncs know what to preserve. Also retain the [selective UI ports](SELECTIVE_UI_PORTS.md).
See the [2026-09-09 override audit](OVERRIDE_AUDIT.md) for the latest comparison of
application overrides and source patches against the pin and upstream master.

1. `"type": "module"` added to all three `package.json`s (upstream omits it; without it Node
   tooling compiles the tree as CommonJS while Vite builds ESM).
2. Ported application patches (formerly `patches/components/`, applied to the compiled dist) —
   one commit per logical change, see `git log -- vendor/audacity-design-system`.
3. React-19 type fixes (upstream types against `@types/react` 18).
4. `/* @__PURE__ */` on **every** `createContext` call in the tree: when a module's exports are
   unused, rolldown otherwise keeps the bare call while dropping its import binding, which
   throws `ReferenceError: createContext is not defined` at boot. The 0.10.1 sync brought three
   new contexts into `PreferencesContext.tsx` and reproduced exactly that failure, so the
   annotation now covers all of them rather than the single call it started as;
   `tests/vendored-design-system-pure-annotations.test.js` fails if a sync adds an unannotated
   one. Upstream-PR candidate.
5. `TrackNew.tsx` renders each clip in `clip.color` rather than the track colour that 0.10.1
   switched to. Upstream made that switch because its own sandbox lets `clip.color` drift away
   from the destination track; the application resolves clip colour before passing clips down
   (`AudioTrackRow.jsx` maps the `'auto'` sentinel to the track colour), so it cannot drift here,
   and upstream's version makes the "Clip color" command have no visible effect. Covered by the
   clip-colour case in `tests/browser/audio-editor-timeline-interactions.spec.js`.
6. `TrackNew.tsx` keeps the Shift+Arrow / Cmd+Shift+Arrow clip-edge trim chords that 0.10.1
   replaced with bracket keys. The application routes those chords through its frame-canonical
   trim path (`clip-focus-trim-keyboard-routing.ts`) and documents them as the clip-focus trim
   shortcut, so the branch is restored *ahead of* the new bracket branch and both work. Covered
   by `tests/browser/audio-editor-canonical-trim-keyboard.spec.js`.

7. `Dialog.tsx` registers its Escape handler on `document` in the **bubble** phase (0.10.1 moved
   it to capture + `stopImmediatePropagation`). In capture the dialog sees Escape before every
   overlay nested inside it, so closing a `Dropdown` opened within a dialog closed the whole
   dialog instead, and `Dropdown.tsx`'s `e.stopPropagation(); // Prevent Dialog from closing`
   became dead code — a React-root listener never sees an event the document already swallowed.
   With two capture-phase overlays open, registration order decided who won. Bubble phase is
   both what v0.9.0 did and what the application's own `AudioEditorDialogShell` does;
   `stopImmediatePropagation` is kept, so the app-level Escape handler still doesn't fire
   alongside the close. `ContextMenu`'s capture registration is deliberately left alone (see
   "Application-side adaptations" below). Covered by
   `tests/vendored-design-system-dialog-escape.test.ts`. Upstream-PR candidate.
8. `ContextMenuItem.tsx` owns the submenu safe-triangle through a `createSafeTriangleTracker`
   instance held in a ref, rather than the per-render `trackSafeTriangleMove` /
   `clearSafeTriangle` closures upstream attaches and detaches. Arming requires
   `submenuOpen === true`, so the armed handler always came from a later render than the one
   the unmount cleanup (`useEffect(..., [])`) captured: `removeEventListener` never matched, and
   every hover-then-close cycle left a live document `mousemove` listener calling
   `setSubmenuOpen` on an unmounted component. A single tracker fixes the identity for the
   item's lifetime. Context menus and submenus also use viewport-bounded scrollports;
   `context-submenu-position.ts` fixes submenus to the live parent row, flips them at the right
   edge, and follows ancestor scrolling so nested flyouts escape a scrolling parent's clip.
   The menu's upstream scale animation is reduced to an opacity fade because a transformed
   ancestor would otherwise make those fixed flyouts local and clipped during entry. Covered by
   `tests/vendored-design-system-context-menu-safe-triangle.test.ts`,
   `tests/context-submenu-position.test.ts`, and
   `tests/browser/audio-editor-menu-scrolling.spec.js`. Upstream-PR candidate.
9. `utils/announce.ts` rounds the time to tenths *before* splitting hours and minutes off.
   Upstream splits first and rounds the seconds remainder afterwards, so the remainder can reach
   60 with nothing to carry into — `formatTimeForA11y(59.97)` announced "60 seconds" and
   `(119.98)` "1 minute 60 seconds". Every clip `aria-label` in `TrackNew` is built from this.
   Covered by `tests/vendored-design-system-announce.test.ts`. Upstream-PR candidate.
10. `TrackControlPanel.tsx` takes a `returnFocus` argument on `commitRename` and passes `false`
    from the rename input's `onBlur`. Upstream sets the focus-return flag unconditionally, and
    because `commitRename` is also the blur handler, ending a rename by clicking another control
    pulled focus straight back to the track-name span, away from the control the user just
    clicked. Keyboard commit and Escape-cancel still return focus. Covered by
    `tests/vendored-design-system-track-control-panel.test.ts`. Upstream-PR candidate.
11. `Clip.css` carries the clip wrapper's resting `z-index: 2` (and the mouse-focus rule resets
    to that level rather than `auto`), and `TrackNew.tsx` no longer writes it inline. Upstream
    added `[data-clip-id]:focus { z-index: 5 }` while the wrapper still got an inline
    `zIndex: … : 2`, which no stylesheet declaration can outrank, so a keyboard-focused clip
    stayed at 2 and a later overlapping sibling painted over its focus ring — exactly what the
    rule exists to prevent. Dragged and raised clips keep their inline `10`. Covered by
    `tests/vendored-design-system-track-new.test.ts`. Upstream-PR candidate.
12. `TrackNew.tsx` scopes the time-selection band through `isTrackInTimeSelectionScope`, which
    treats an **empty** `timeSelection.tracks` array as unscoped. Upstream tests the array for
    truthiness alone, so `tracks: []` excluded every row — contradicting the contract documented
    on the type itself (`core/src/types/index.ts`: "Empty / undefined = consumers fall back to
    selectedTrackIndices, then to their own default scope"). Covered by
    `tests/vendored-design-system-track-new.test.ts`. Upstream-PR candidate.
13. `TrackControlPanel.tsx` arms the drag-to-reorder document listeners from `mousedown` and
    drops them on `mouseup`, instead of keeping them attached for the panel's whole lifetime.
    Upstream's always-on effect makes every pointer move anywhere in the editor run one
    immediately-returning handler per track, and re-attaches whenever the host passes an inline
    `onDragReorderDrop`. The armed-gate shape matches `Clip.tsx` and `ResizablePanel` in this
    same tree. Covered by `tests/vendored-design-system-track-control-panel.test.ts`.
14. `MusescoreIcon.ttf` is updated from Muse Framework commit
    `6fb1f4c1ac19f7e484c3cc044de96f1c604864f4`; `MusescoreIcon.woff2` is generated by
    pinned `wawoff2` 2.0.1. Source, derivative and retained upstream license hashes live in
    `config/musescore-icon-font.json`; CSS loads only WOFF2. Verify the pins and derivation
    with `npm run build:musescore-icon-font -- --check`. Covered by `tests/ui-font-assets.test.js`.
    Upstream-PR candidate.
15. `DialogHeader.tsx` draws the Windows-variant controls itself instead of printing the Segoe
    MDL2 Assets private-use codepoints `\uE8BB` (close) and `\uE922`/`\uE923` (maximize /
    restore), and `DialogHeader.css` no longer sets `font-family: 'Segoe MDL2 Assets'`. That
    font ships only with Windows, so on Linux — and anywhere else it is missing — the close
    button rendered as a missing-glyph box. Close now uses the tree's own bundled
    `Icon name="close"`, and maximize draws a CSS square through
    `.dialog-header__windows-glyph`. Covered by
    `tests/vendored-design-system-dialog-header-controls.test.ts`. Upstream-PR candidate.
16. `EffectSlot.tsx` and `EffectsPanel.tsx` accept a `replaceEffectOptions` prop that replaces
    `EFFECT_REGISTRY` as the source of the caret menu's swap list, plus an
    `onOpenEffectPicker` hook that lets the host bypass that menu and anchor its own picker to
    the slot's settings button. The packaged registry holds three sample effects (Compressor,
    Limiter, Reverb), so every slot in the realtime rack originally offered only those three as
    replacements regardless of what the host actually implements; flattening Soundscaper's
    full catalogue then made that menu too tall for many viewports. The realtime rack now uses
    the hook to share its searchable two-column Add Effect picker, while the Macro Manager can
    still supply its wider registry to the fallback menu. `onChangeEffect` is still destructured
    as `_onChangeEffect`, because upstream removed the "Get effects…" item that used it and left
    the binding unread. Omitting both custom props keeps upstream behaviour. Covered by
    `tests/audio-editor-effect-slot-replace-options.test.tsx`. Upstream-PR candidate.
17. `EffectsPanel.tsx` accepts an `autoFocusOnOpen` prop (default `true`) that gates the
    open-time move of keyboard focus onto the "Add effect" button. The application re-mounts an
    already-open rack whenever the user moves the effects panel to another dock, and the
    unconditional focus pulled focus off the panel menu button the move was made from. Omitting
    the prop keeps upstream behaviour. Covered by
    `tests/audio-editor-effects-panel-dock-move-focus.test.ts`. Upstream-PR candidate.
18. `Checkbox.tsx` and `LabeledCheckbox.tsx` forward `aria-describedby` to the role-bearing
    checkbox so application adapters can associate explanatory copy with the control it
    describes. Omitting the prop keeps upstream behaviour. Covered by
    `tests/audio-editor-mix-render-dialog.test.tsx`. Upstream-PR candidate.
19. `TrackNew.tsx` leaves Shift+Up/Down and modified Home/End unhandled when a clip is
    focused. Those chords belong to the host's imported Audacity shortcut registry (track
    selection and project/selection boundaries); upstream either consumes them as a no-op or
    redirects Home/End into clip-list roving focus before the host can act. Plain Up/Down and
    plain Home/End retain the upstream focus-navigation behaviour. Covered by
    `tests/audio-editor-clip-focus-trim-keyboard-hooks.test.ts`. Upstream-PR candidate.
20. `Icon.tsx` adds `import` at `\uF357` (`IconCode::IMPORT`) beside `export` at
    `\uEF24` (`SHARE_FILE`) and corrects `mixer`, `lock`, `eye` and `midi` to
    `\uEF27`, `\uEF5C`, `\uEF53` and `\uEF98`. Upstream mapped those names to a
    microphone, note slur, folder and desktop monitor. The replacements match
    `framework/ui/view/iconcodes.h` in `musescore/muse_framework` and were checked
    against the bundled font. `rewind`/`forward` reuse the available filled skip glyphs;
    fit/selection zoom mappings are corrected too. Covered by `tests/vendored-design-system-icon-map.test.ts`.
    Upstream-PR candidate.
21. `Clip.tsx` takes a `clipPitchCents` prop and draws `ClipHeader`'s pitch badge from it, and
    `TrackNew.tsx` reads `clip.pitchCents` to supply it. `ClipHeader` has rendered a pitch badge
    since before the vendoring, but nothing upstream ever turns it on — `Clip` forwards only
    `showStretch` / `stretchPercent` — so a clip shifted by Alt+Up / Alt+Down looked exactly like
    an unshifted one. The label follows Audacity's `GetPitchShiftText`
    (`src/tracks/playabletrack/wavetrack/ui/ClipPitchAndSpeedButtonHandle.cpp`): semitones to two
    decimals with the trailing zeros dropped. Audacity puts the direction in the glyph, choosing
    between its `pitchUpIndicator` and `pitchDownIndicator` bitmaps, and this header has a single
    musical note for both, so the sign moves onto the number instead. Omitting the prop keeps
    upstream behaviour. Covered by `tests/vendored-design-system-clip-pitch-badge.test.ts`.
    Upstream-PR candidate.

22. `Checkbox.tsx` sets `aria-disabled` when it is disabled. The element is a `div` with
    `role="checkbox"`, which carries no native disabled state, and upstream conveys the state
    only by dropping the element out of the tab order. That hides it from Tab but tells a
    screen reader nothing, and a host that supplies its own `tabIndex` — a roving group, or the
    application's `PreferenceCheckbox` chain — keeps it focusable and announced as an operable
    checkbox. Covered by `tests/vendored-design-system-control-accessible-state.test.tsx`.
    Upstream-PR candidate.
23. `NumberStepper.tsx` names its increment and decrement arrows (`incrementLabel` /
    `decrementLabel`, defaulting to "Increase value" / "Decrease value") and marks their glyph
    spans `aria-hidden`. The arrows' only content upstream is a MuseScore private-use
    codepoint, which becomes the button's whole accessible name, so a screen reader announces
    the raw glyph. `BpmStepper` in this same tree already labels its own arrows, and
    `DialogHeader` likewise ships English control names. The props exist so a localized host can
    supply its own strings; the application does not pass them yet, so the arrows announce
    English in a German UI. Covered by
    `tests/vendored-design-system-control-accessible-state.test.tsx`. Upstream-PR candidate.

24. `TimeCode` groups frame formats under Video frames and CD frames, matching the
    application's snap menu. It offers film, PAL, NTSC, NTSC drop-frame timecode and CDDA
    formats. Frame clocks count frames before splitting fields and account for audio-sample
    quantization at frame boundaries. NTSC drop-frame omits labels rather than media frames.
    Format definitions and arithmetic live in `time-code-formats.ts` and `time-code-frames.ts`;
    configurable frame-rate labels reflect the supplied rate. Format submenus stay inside
    the viewport, and the host toolbar yields arrow keys to open menus. Covered by
    `tests/audio-editor-frame-timecode.test.tsx` and the grouped timer workflow in
    `tests/browser/audio-editor-dialog-shell.spec.js`.
25. `Button.tsx` accepts and forwards the native `form` attribute. Dialog footers are
    deliberately rendered as siblings of their scrollable form bodies, so a primary
    submitter in the footer otherwise cannot own the form or activate its validation and
    submit path. Omitting the prop keeps upstream behaviour. Covered by
    `tests/audio-editor-video-composition-ui.test.tsx`. Upstream-PR candidate.
26. `TrackFadeHandle.tsx` ports the quick-fade grip glyph and placement from newer upstream
    `TrackNew.tsx` into a focused component. The host supplies the frame-based drag session,
    keyboard edits, and the clip curve overlay, so the grip forwards those events and remains inside
    the clip's overlay. It also keeps both grips reachable when this editor's independent
    fades overlap. Covered by `tests/vendored-design-system-fade-handle.test.tsx` and
    `tests/browser/audio-editor-clip-fades.spec.js`. Its exported `TrackFadeHandleGlyph`
    lets the clip-properties fading drawer reuse the same visual without an interactive grip.
27. `TrackCrossfadeVisual.tsx` ports current upstream's paired white veils, equal-power gain
    curves, and shared intersection handle from `TrackNew.tsx` at
    `4a5bdd07c6e6c400db9fea84b194ac00057623dd`. The host supplies frame-canonical paths and
    commits the handle's two shape exponents, so the drawing stays in lockstep with playback.
    As upstream does, an automatic crossfade consumes an authored fade on the same clip edge
    while retaining that edge's shape exponent, and Alt-drag rolls the two overlap edges together.
    The local host also makes the shared handle an accessible horizontal keyboard slider. The
    painted region is inset and clipped within the clip outlines, while the handle remains a
    track-level sibling. Covered by
    `tests/vendored-design-system-crossfade-visual.test.tsx`,
    `tests/audio-editor-crossfade-visual-geometry.test.ts`, and
    `tests/browser/audio-editor-crossfade-ui.spec.js`.
28. `TrackFadeShapeHandle.tsx` ports the midpoint fade-shape dot from upstream
    `packages/components/src/Track/TrackNew.tsx` at
    `4a5bdd07c6e6c400db9fea84b194ac00057623dd` into a focused button. The host supplies
    its position, shape drag, keyboard edits, and accessible values.
    Covered by `tests/vendored-design-system-fade-shape-handle.test.tsx`.
29. `utils/roseus-colormap.ts` holds the existing Roseus color lookup that previously lived in
    `utils/spectrogram.ts`. The timeline's PFFFT renderer imports this small module directly so
    it can use Audacity's palette without loading the design system's spectrogram analysis or
    `@audacity-ui/core`. `utils/spectrogram.ts` re-exports the function for existing consumers.
    Covered by `tests/audio-editor-pffft-spectrogram.test.js`.
30. `ClipHeader` uses its header text color for the menu glyph and makes the existing
    pitch and speed indicators buttons. `Clip` and `TrackNew` forward localized labels,
    properties actions, and double-click reset actions. Pointer activation waits for a
    possible double-click; keyboard activation opens immediately. `clipSpeedRatio`
    supplies exact playback speed independently of rounded waveform geometry. Unity
    speed is hidden; non-default speeds display one decimal and never round to 100%.
    Covered by `tests/vendored-design-system-clip-pitch-badge.test.ts`,
    `tests/vendored-design-system-clip-badge-interactions.test.tsx`, and
    `tests/browser/audio-editor-clip-indicators.spec.js`.
31. `Knob` and `Slider` accept an explicit `defaultValue` and restore it on double-click
    through their gesture callbacks. `PanKnob` defaults to its center, and
    `TrackControlPanel` forwards the host's default volume. Disabled controls stay
    unchanged. The application supplies parameter, generator, track, and meter defaults.
    `Knob` also accepts `neutralValue` for asymmetric bipolar ranges: the neutral value
    points straight up with no sweep while keyboard and accessible values retain their units.
    Clip pitch percentages use 0 and playback speed uses 1, matching the pan knob's neutral display.
    Covered by `tests/audio-editor-control-default-reset.test.tsx` and
    `tests/browser/audio-editor-control-resets.spec.js`.
32. `ContextMenu` cancels its initial autofocus timer when the menu closes and checks
    whether focus moved before either delayed autofocus or Escape restoration runs.
    Opening another control immediately after dismissing a menu keeps that control's
    focus, so its keyboard activation reaches the intended target. Covered by
    `tests/vendored-design-system-context-menu-focus.test.tsx`. Upstream-PR candidate.
33. `Dropdown` restores its selected keyboard row when opening, closes on Tab,
    keeps its list inside the viewport, preserves user wheel scrolling, and
    exposes the active row through ARIA. Position updates ignore the menu's own
    scroll events, and only opening or keyboard navigation scrolls the active
    row, so delayed pointer highlighting cannot undo wheel navigation.
    `TimeCode` supplies editable leading digits in total-unit formats, preserves
    hidden fractions when editing a coarser format, and tolerates exact sample
    round trips. Its digit and format-menu clicks suppress enclosing-label activation, and its
    format button and `Knob` explicitly avoid submitting containing forms.
    Covered by `tests/audio-editor-timecode-editing-regressions.test.tsx` and
    `tests/browser/audio-editor-dialog-regressions.spec.js` and
    `tests/browser/audio-editor-dropdown-wheel-regressions.spec.js` and
    `tests/audio-editor-round5-timecode-label-menu.test.tsx`. Upstream-PR candidates.
34. `TextInput` exposes its existing rejected-value error state through
    `aria-invalid` on both input and textarea fields. Covered by
    `tests/audio-editor-effect-number-input.test.tsx` and
    `tests/browser/audio-editor-effect-control-regressions.spec.js`.
35. `TimeCodeMusicalContext` lets the host supply its authoritative tempo and
    time-signature map for beats:bars displays and edits, including changing
    tempo/signature events. Standalone controls retain the upstream default.
    Covered by `tests/audio-editor-musical-timecode-map.test.tsx` and
    `tests/browser/audio-editor-musical-timecode-regressions.spec.js`.
36. `MixerEffect` renders its populated name as a native button and reveals its
    power and menu controls while keyboard focus is inside the slot. `MixerFader`
    follows slider keyboard conventions: Home selects the minimum and End the
    maximum. Covered by `tests/browser/audio-editor-mixer-keyboard-regressions.spec.js`.
37. `NumberStepper` parses signed decimal and scientific numeric entries as
    complete numbers, preserving optional display units, and applies both bounds
    to either step direction. Covered by
    `tests/audio-editor-number-stepper-regressions.test.tsx` and
    `tests/browser/audio-editor-number-stepper-regressions.spec.js`.
38. `EffectHeader` accepts `presetValue` and `presetOptions` so hosts can keep
    preset identity independent of display names. Delivery presets with equal
    user-entered names remain separately selectable. Existing string-only
    callers retain the upstream interface. Covered by
    `tests/audio-editor-effect-preset-bar.test.tsx` and
    `tests/browser/audio-editor-preset-identity-regressions.spec.js`.
39. `TimeCode` accepts an `onCommit` callback when Enter confirms a digit edit.
    Hosts that persist on confirmation no longer have to wait for focus to
    leave the whole field. Covered by `tests/audio-editor-timecode-commit.test.tsx`
    and `tests/browser/audio-editor-timecode-commit-regressions.spec.js`.
40. `useContainerTabGroup` lets editable controls and sliders own their
    navigation keys, keeping native stepping and caret movement available
    inside toolbars. Covered by `tests/audio-editor-toolbar-field-navigation.test.tsx`
    and `tests/browser/audio-editor-toolbar-field-navigation-regressions.spec.js`.
41. `Knob` implements Home and End to reach its advertised minimum and maximum
    using the same keyboard gesture lifecycle as arrow adjustments. Covered by
    `tests/audio-editor-knob-endpoint.test.tsx` and
    `tests/browser/audio-editor-knob-endpoint-regressions.spec.js`.
42. `ContextMenu` restores its trigger before native Tab continues, so closing
    a portalled menu does not leave keyboard focus on the document body.
    Covered by `tests/vendored-design-system-context-menu-focus.test.tsx` and
    `tests/browser/audio-editor-context-menu-tab-regressions.spec.js`.
43. `EnvelopeInteractionLayer` delegates drag completion and Escape cancellation
    to `useEnvelopeDragLifecycle`. Escape restores the drag's original point set,
    clears its pointer editing state, and a subsequent mouse release cannot
    finish the canceled drag.
44. `ContextMenuItem` keyboard entry focuses the submenu even when pointer
    interaction already opened it. Enter, Space, and ArrowRight share that path.
45. `ContextMenu` delegates Escape, Home, End, and vertical arrows to the focused
    submenu. Each submenu handles only its own direct items, so returning to a
    parent and navigating deeper levels cannot be intercepted by another level.
46. `RulerFlyout` leaves active frequency fields their stepping and caret arrows
    instead of moving popup focus. Its frequency ceiling follows the caller's
    project sample rate; callers without that prop retain the 44.1 kHz default.
    Its draft wrapper parses a complete finite number on Enter or blur, preserving
    decimals and scientific notation and refusing incomplete or trailing text.
    Teardown cancels its deferred outside-click listener initialization.
47. `TimeCode` ends digit editing whenever its format menu opens, including a
    pointer press after editing a digit. Format navigation cannot change the
    preceding time value; keyboard and pointer entry share this handoff. Its
    document listener handles digit keys only while focus remains on one of its
    digits, so command search and application-owned format triggers retain their keys.
48. `TrackControlPanel` excludes interactive child clicks from header track
    selection. Effects and slider interactions retain selected clips and time,
    while plain header and track-name clicks keep their modifier selection behavior.
    Its shared target guard includes SVG descendants. Covered by
    `tests/audio-editor-round3-track-header-child-controls.test.tsx` alongside the
    existing mounted header selection and gesture regressions.

49. `ClipHeader` returns keyboard focus to the enclosing timeline clip when
    Enter commits or Escape cancels its inline name editor. Ordinary blur keeps
    the user's newly focused control. Covered by
    `tests/audio-editor-round4-clip-rename-focus.test.tsx` and its public F2
    keyboard-continuation workflows. Upstream-PR candidate.

50. `TrackNew` clip accessible names use the consumer's authored timeline start
    and duration when supplied, retaining ordinary design-system seconds as a
    fallback. Viewport-relative painting and minimum editing widths no longer
    announce a different recording interval. Covered by
    `tests/audio-editor-round4-clip-accessible-timing.test.tsx` and the public
    split-recording keyboard workflow. Upstream-PR candidate.

51. `MixerFader` leaves already handled and Ctrl/Meta/Alt-modified navigation
    keys available to application commands. Plain arrows, page keys and
    Home/End retain their complete gain gesture. Covered by
    `tests/audio-editor-round4-mixer-fader-shortcuts.test.tsx` and the ordinary
    configured-command workflow in the Mixer. Upstream-PR candidate.

52. `useContainerTabGroup` leaves Ctrl/Meta/Alt-modified navigation keys
    available to application commands, including when a toolbar action button
    is focused. Plain arrows and Home/End retain roving focus navigation.
    Covered by `tests/audio-editor-round4-toolbar-shortcut.test.tsx` and the
    ordinary configured-command workflow from the transport Play button.
    Upstream-PR candidate.

53. `ContextMenu` initially focuses its first enabled direct item, matching
    keyboard navigation membership. An unavailable leading item no longer traps
    Home, arrows or Escape as though it were a nested submenu. Covered by
    `tests/vendored-design-system-context-menu-focus.test.tsx` and the ordinary
    label-track menu keyboard workflow. Upstream-PR candidate.

54. `ContextMenu` and `ContextMenuItem` leave already handled and Ctrl/Meta/Alt
    navigation available to its existing owner across root and submenu levels.
    Plain menu navigation and submenu entry retain their existing behavior.
    Covered by `tests/audio-editor-round6-context-menu-modified-navigation.test.tsx`
    and the ordinary configured-command workflow from an audio track's menu.
    Upstream-PR candidate.

55. `ContextMenuItem` restores the surviving root-menu trigger before invoking
    a keyboard action. A synchronous action or newly opened dialog can then take
    focus without delayed restoration stealing it. Pointer activation and child
    submenu entry retain their existing behavior. The context is private to the
    open menu, and its creation is annotated pure. Covered by
    `tests/audio-editor-round6-context-menu-completion.test.tsx` and the ordinary
    track-menu keyboard completion workflow. Upstream-PR candidate.

56. `ClipHeader` leaves composing Enter/Escape with the native text input while
    its inline clip-name draft is unfinished. Ordinary keyboard save/cancel and
    the existing focus handoff remain available after composition completes.
    Keep the input's existing propagation isolation during composition so the
    enclosing track wrapper cannot reinterpret Enter as clip selection.
    Covered by `tests/audio-editor-round6-clip-name-composition.test.tsx` and the
    public import/F2/name-confirmation/Undo/Redo workflow. Upstream-PR candidate.

57. `TrackNew` opens its clip context menu only for unclaimed plain ContextMenu
    or Shift+F10, leaving modified keys with the configured workspace command.
    Preserve existing pointer entry, keyboard geometry and clip selection/move
    callbacks. Covered by `tests/audio-editor-round6-clip-context-shortcut.test.tsx`
    and its ordinary Preferences/header/menu/Undo browser workflow.

58. `Knob` leaves modified or already handled navigation with its existing
    command owner before starting a parameter gesture. The application send
    endpoint adapter applies the same admission; its prevented Home/End event
    is not processed again by the generic knob. Preserve ordinary arrows,
    endpoints, Shift stepping and pointer lifetimes. Covered by
    `tests/audio-editor-round6-mixer-knob-shortcut.test.tsx` and the native
    mixer pan/send command and endpoint browser workflows.

59. `EnvelopeInteractionLayer` admits only the primary mouse button before
    starting clip-gain point insertion, removal or dragging. Context clicks and
    middle-button gestures preserve the authored envelope; ordinary primary
    gestures, Escape cancellation and publication remain unchanged. Covered by
    `tests/audio-editor-round6-envelope-pointer-button.test.tsx` and the ordinary
    clip-gain/context-click/exported-audio/Undo browser workflow. Upstream-PR
    candidate.

60. `LabelMarker` starts move and ear-resize gestures only from the primary
    mouse button. Preserve secondary context entry and ordinary primary label
    movement, point-to-region conversion and resizing. Covered by the actual
    timeline wrapper in `tests/audio-editor-round6-label-pointer-button.test.tsx`
    and the ordinary label/context-drag/Undo browser workflow. Unused legacy
    point/region components do not participate in this adaptation. Upstream-PR
    candidate.

61. `TimelineRuler` starts and completes playback-loop mouse clicks only with
    the primary button. Secondary and middle clicks preserve the authored loop
    flag and redo history while native context entry remains available. An
    unowned release cannot settle a primary click. Covered by
    `tests/audio-editor-round6-ruler-loop-button.test.tsx` and the ordinary
    loop-authoring/primary-click/Undo/context-click/Redo browser workflow.
    The unused legacy loop-drag callback is outside this user-path correction.
    Upstream-PR candidate.

62. `NumberStepper` leaves composing, modified and already handled keys with
    their existing owner before stepping or toggling edit mode. Plain and
    Shift arrows retain numeric edits; completed Enter/Escape retain mode
    changes. Covered by `tests/audio-editor-round6-number-stepper-ownership.test.tsx`
    and the normal Generate → Tone frequency/edit/exported-audio workflow.
    This key admission correction is independent of deviation 37's numeric
    parser and bounds handling. Upstream-PR candidate.

63. `Flyout` leaves native composing Escape with the input method before
    dismissing an open surface or restoring its trigger focus. Ordinary Escape,
    disabled dismissal and listener cleanup retain their existing behavior.
    Covered by `tests/audio-editor-round6-flyout-composition.test.tsx` and the
    normal Effects → Add effect → Search effects composition/reopen workflow.
    Upstream-PR candidate.

64. `RulerFlyout` leaves native composing Escape with its frequency field
    before dismissing the popup, and its `FreqStepper` leaves composing Enter
    before publishing the unfinished numeric draft. Completed scientific
    entries, ordinary Escape, trigger focus and arrow ownership are retained.
    Covered by `tests/audio-editor-round6-ruler-composition.test.tsx` and the
    normal Spectrogram → frequency ruler → exact frequency draft workflow.
    This independently registered popup listener and field wrapper do not use
    the shared `Flyout` dismissal owner. Upstream-PR candidate.

## Application-side adaptations

Not deviations — application code that had to change because upstream did. Listed because they
are the places where the two keyboard models meet, so a future sync should re-check them.

- `AudioEditorMenuBar.jsx` registers its open-menu key handling on `document` in the capture
  phase at mount. 0.10.1 made `ContextMenu` do the same and call `stopImmediatePropagation` for
  Tab and Escape, which beats React's root listener; registering at mount is what keeps the
  menubar ahead of the menu that opens later.
- `AudioEditorMixerPanel.jsx` no longer handles arrow keys on the send knob. 0.10.1 gave `Knob`
  its own arrow handling with the same step and bounds, so the panel's copy moved every send
  twice per press. Home and End are still the panel's.

## Syncing upstream

1. Clone upstream and export the vendored subset — `packages/{components,core,tokens}/`
   restricted to `src/**`, `package.json`, and top-level `*.md` — at both the recorded commit
   and the target revision.
2. Three-way merge rather than patch: in a scratch repo, commit the recorded-commit export as
   the base, branch this tree onto it as *ours* and the target export as *theirs*, then merge.
   Confirm afterwards that `diff` against *theirs* reproduces the local-deviation set exactly;
   that is what proves no deviation was silently dropped.
3. Update `UPSTREAM` and the `THIRD_PARTY_LICENSES.md` entry (version + commit + tag or
   branch) together.
   Editing the notices file invalidates two pins in `config/ffmpeg-runtime-manifest.json`
   (`evidence.notices` and `review.payloadSha256`); refresh them with
   `repinFfmpegRuntimeEvidence` from `scripts/lib/ffmpeg-runtime-manifest.mjs`, which leaves the
   human attestation fields alone, or `audit:ffmpeg-runtime` fails.
4. Re-audit the portal selector list in `scripts/postcss-audacity-design-system.mjs` against
   new/renamed classes that render into `document.body` (dropdown/tooltip-style portals).
5. Run the full battery: `npm run check`, `npm run test:browser`, dev + desktop smoke.

65. `TimeCode` leaves Ctrl/Meta/Alt and already handled keys with their existing
    command owner while a digit or its composite group is focused. The ordinary
    digit edit, Shift navigation and completion behavior remains unchanged.
    Covered by `tests/audio-editor-round6-timecode-digit-shortcut.test.tsx` and
    the configured-command public browser regression.

66. `ContextMenuItem` keeps Escape available when every submenu child is
    unavailable, returning focus to its parent before the root menu closes.
    Deferred keyboard entry focuses the first enabled direct child and leaves
    focus on the parent when none is available. Existing modified-key ownership
    and writable submenu navigation remain intact. Covered by
    `tests/audio-editor-round6-disabled-submenu-escape.test.tsx` and the ordinary
    locked Paste submenu workflow. Upstream-PR candidate.

67. `EnvelopeInteractionLayer` completes a held primary point or segment drag
    only on primary mouse release. Auxiliary release leaves the draft active
    until the owning button releases. Covered by the mounted strict
    `tests/audio-editor-round7-envelope-drag-release.test.tsx` and the ordinary
    Clip gain drag, middle-button release, Undo and Redo browser workflow.
    The application publication listener follows the same release ownership.
    Upstream-PR candidate.

68. `EffectsPanel` admits only primary presses for its track/master divider
    and completes its resize only when that same mouse button releases.
    Auxiliary release retains the accepted resize. Covered by the mounted
    strict `tests/audio-editor-round7-rack-divider-release.test.tsx` and the
    ordinary rack divider primary/middle-release continuation workflow.
    Upstream-PR candidate.

69. `LabelMarker` retains a primary move or edge resize through auxiliary
    mouse release. The application label draft and Escape ownership remain
    active until primary release, so final movement publishes once. Covered by
    the mounted actual native-history regression
    `tests/audio-editor-round7-label-drag-release.test.tsx` and the ordinary
    label move, auxiliary release, continuation and Undo/Redo workflow.
    Upstream-PR candidate.

70. `Knob` commits its accepted mouse value when primary releases while an
    auxiliary button remains held. Browsers report this as a pointer-move
    transition before native capture loss; subsequent capture loss cannot
    cancel the completed input. Unexpected capture loss still cancels active
    input. Covered by the mounted native-contact regressions in
    `tests/vendored-design-system-knob-gesture.test.tsx` and the ordinary stereo
    Mixer Pan, primary release, Undo and Redo workflow. Upstream-PR candidate.

71. `SelectionToolbar` accepts a host interval musical map for its read-only
    Duration, while Start and End retain their absolute project map. The
    application roots this interval at the actual selection start, preserving
    later tempo changes. Covered by the actual mounted selection toolbar
    regression `tests/audio-editor-round7-selection-musical-duration.test.tsx`
    and the native Music workspace, tempo-event and selection-digit workflow.
    Upstream-PR candidate.

72. `TimeCode` steps backward from a bar's first beat into the preceding
    actual meter's last beat, retaining the sub-beat sample phase and the
    project-zero bound. Literal one-based beat entry, decimal digit wrapping
    and forward stepping remain unchanged. Covered by the actual native
    document-key listener regression
    `tests/audio-editor-round7-musical-beat-step.test.tsx` and the ordinary
    Music workspace Playhead beat-step workflow. Upstream-PR candidate.

73. `Slider` retains one admitted primary pointer through another finger's
    release or cancellation. The shared native touch lease preserves the
    browser's range drag; the application fractional sliders retain the same
    lease through their existing hook. Covered by the actual mounted
    `tests/audio-editor-round7-track-volume-touch-owner.test.tsx` and ordinary
    track Volume mouse, single-finger, two-finger and one-Undo controls.
    Upstream-PR candidate.

74. `Slider` publishes its accepted mouse edit when primary releases while
    another button remains held. It recognizes the owning native pointermove
    transition once, preserving foreign-pointer rejection, touch completion
    and browser cancellation. Covered by the actual mounted
    `tests/audio-editor-round7-track-volume-primary-release.test.tsx` and the
    ordinary Volume completion, keyboard Undo and retained-import workflow.
    Upstream-PR candidate.

75. `MixerFader` retains its admitted primary pointer through foreign motion,
    completion and cancellation. Secondary starts cannot replace native
    capture; owning completion, cancellation, later gestures and keyboard
    controls remain unchanged. Covered by the actual mounted
    `tests/audio-editor-round7-mixer-fader-pointer-owner.test.tsx` and ordinary
    Window → Mixer Volume mouse, one-finger, two-finger and Undo/Redo controls.
    Upstream-PR candidate.

76. `MixerFader` completes its admitted mouse gesture when primary releases
    while another button remains held. Its native pointermove transition uses
    the final coordinates and retires capture before the existing completion
    callbacks, preserving foreign pointer rejection, touch/pen completion and
    intentional cancellation. Covered by the mounted regression
    `tests/audio-editor-round7-io-mixer-fader-primary-release.test.tsx` and the
    ordinary Window → Mixer Master Volume, primary release and keyboard
    Undo/Redo workflow that retains the imported recording. Upstream-PR candidate.

77. Selected interaction components and behavior are ported from upstream
    `20ce5547d592e89dee7630952853c3facd3eb4ed` (2026-10-15): direct value entry
    for numeric controls and timecodes, the visual keyboard map, clip properties,
    label geometry and color, adaptive clip handles, clip/fade pointer and
    keyboard interactions, and the optional play-at-speed control. The overall
    vendor pin remains unchanged because this is a selective port.
    Host adapters retain native history, source clocks, linked media, selection,
    source editing, configured shortcuts, localization, and project persistence.
    The existing source editor is exposed as Source monitor without property
    drawers; Clip properties is a separate panel. Keyboard visualization opens
    from Keyboard shortcuts preferences, and Speed is an opt-in toolbar item
    sharing the existing Play menu state. Direct entry uses the editor overlay
    host so menus and dialogs retain focus and stacking. Clip duplication uses
    native project carriers, including linked video/audio, without replacing the
    clipboard. New fades use upstream S-curves; existing unshaped fades retain
    their stored linear interpretation. Maintained helpers and public browser
    workflows cover these host adaptations.

78. `ToolButton.css` scopes icon styles to the button's direct child so the
    component keeps its flex centering when the shared `.musescore-icon` font
    stylesheet loads in a later chunk. Covered by both products' light and dark
    Sakura toolbar workflows in `tests/browser/audio-editor-sakura-buttons.spec.js`.
    Upstream-PR candidate.

79. `ClipPropertiesPanel.css` paints the unchecked Reverse switch track from
    the themed secondary text color. The former translucent black track nearly
    disappeared against its dark inset thumb. Actual stylesheet color checks in
    `tests/audio-editor-clip-properties-switch-contrast.test.ts` retain at least
    3:1 thumb-to-track contrast in both states across the maintained theme palettes.
    Upstream-PR candidate.

80. `ClipPropertiesPanel` accepts host color, pitch and timing field slots so
    the native color palette, pitch units and sample/musical timecode formats
    replace the corresponding controls without duplicating the inspector.
    Its source visual has a separate accessible monitor button beside its trim
    grips. `Button` forwards native button attributes and `ContextMenu` accepts
    an accessible label, preserving menu semantics without DOM mutation in
    consumer code. Covered by the mounted inspector, exact-time and error-routing
    regressions and ordinary Clip properties browser workflows. Choice names
    include the visible selected value; custom color controls retain their own
    accessible names, covered by the browser accessibility workflow. Upstream-PR
    candidates; the selective upstream pin remains unchanged.

81. The clip properties `NumberField` reveals its full authored precision on
    input focus and returns to the compact display on blur. Focusing and leaving
    the field never round, clamp or commit its value; explicitly entering the
    rounded neutral value can therefore reset a tiny non-neutral speed. The
    panel retains raw speed percentages before display formatting and accepts an
    optional `speedPercent` for native scalar speed, separate from the source
    strip's resolved `stretchFactor`. Without that value the upstream stretch
    conversion remains in use. The percentage field accepts native speeds down
    to 0.1%, preserving explicit edits below 1% and their authored precision.
    Covered by the host inspector speed-range regression,
    `tests/vendored-clip-number-field-precision.test.tsx` and the tiny-speed
    indicator browser workflow. Upstream-PR candidate.

82. `ClipPropertiesPanel` accepts an optional `resetPitchSpeedDisabled` override
    so the host can keep Reset available for stored independent pitch or formant
    settings hidden by linked neutral playback. Hosts that omit it retain the
    upstream displayed-pitch/speed default; the action callback still controls
    mutation admission. Covered by the merged and linked reset inspector tests.
    Upstream-PR candidate.

83. A further selective port follows
    `2d007878aa7d2a4605fb7c25205c6b541d662246` (2026-10-26). Fade length handles
    retain upstream's black-and-white glyph, adaptive hit targets, selected-clip
    visibility, unselected boundary zones, curve preview and 60 ms transitions.
    The host continues to own sample-frame gestures, history and keyboard edits.
    The four upstream cursor images are kept verbatim and inlined for delivery.
    Track menus group visual settings and expose height stepping and fitting;
    the optional toolbar uses the host's Increase/Decrease actions in place of
    upstream Collapse/Expand. All three toolbar controls start hidden.

84. The upstream Clip properties track-rate detail is retained, with host slots
    for inline voice optimization, phase inversion, pitch units, tempo stretch,
    rendering, normalization and PCM format conversion. The host hides the fade
    shape selectors and removes the optional Timecode fields presentation switch;
    numeric timing fields retain full precision while editing. Reinterpret keeps
    the declared PCM bytes and changes their interpretation; Resample converts
    samples to the requested rate and precision. Both publish private sources
    through native project history. These additions do not change the overall
    vendor pin or discard the earlier host adaptations.

85. Shared editor controls consume an explicit `ComponentCopyProvider` supplied
    by the application with its active locale and inventoried messages. Track,
    clip, ruler, effects, mixer, dialog and numeric chrome retain standalone
    English defaults and localized copy follows React portals. Format IDs and
    authored names stay stable; spoken durations use the active locale's units.
    Covered by the shared-surface and component-chrome localization regressions.
    Upstream-PR candidate.

86. Selective ports through `779bb74ec82b4e69ac09dcd90f4a05573c7b54f9`
    (2026-10-29) restore drawn curve presets to fade menus, create a bounded
    fade when a preset is chosen on a bare edge, remove the hover preview fade,
    and keep all handles visible on a single selected clip while multiple
    selections reveal theirs on hover. The host applies that visibility rule
    to its loop handle too, using the selection across tracks. Pointer presses
    on fade, trim, stretch and loop handles do not take keyboard focus; keyboard
    access remains available. Native frame-based edits, selected-target batches,
    localization and Undo remain host-owned. Covered by the focused fade-menu,
    selected-fade, native pointer and clip-handle visibility regressions.

87. `NoteGrid` applies the selected triplet subdivision to default ghost-note
    and drawn-note lengths. A manually resized note still supplies the next
    drawn note's length. Covered by the beta MIDI browser workflow.
    Upstream-PR candidate.

88. `NoteGrid` retains its local clip list while the active clip is unchanged,
    so viewport and grid-control updates reuse the note-context projection.
    Authored and draft note edits replace that clip projection as before.
    Covered by `tests/audio-editor-midi-panel-performance.test.tsx` and the
    beta MIDI browser workflow. Upstream-PR candidate.

89. `NoteGrid` focuses its keyboard owner when a note or background gesture
    starts, keeping Delete and selection shortcuts inside the piano roll after
    using a control. Resizing an already selected note preserves the complete
    group selection for subsequent edits. Covered by the focused MIDI grid
    interaction tests and beta MIDI browser workflow. Upstream-PR candidate.

90. `NoteGrid` limits a selected group's movement with one shared time/pitch
    delta, preserving onset spacing and chord intervals at source and MIDI
    pitch boundaries. Its remembered resize length stays positive after snap
    rounding, so subsequent drawn notes retain the actual minimum length.
    Note and clip-strip gestures admit the primary mouse button, preventing
    secondary-button movement from editing notes or trim boundaries. Covered
    by the focused MIDI grid interaction regressions. Upstream-PR candidate.

91. Piano-roll pointer sessions retire their document listeners on unmount and
    finish at the last visible point when the window loses focus. Releasing a
    secondary mouse button leaves the primary gesture active. Ctrl/Meta-click
    follows the host's existing toggle-selection convention, with one selection
    transition per click. Covered by focused MIDI grid and panel-selection
    regressions. Upstream-PR candidate.

92. Piano-roll Select All normalizes letter case so Caps Lock preserves the
    Ctrl/Meta+A shortcut. Covered by focused grid and MIDI browser regressions.
    Upstream-PR candidate.

93. NoteRect measures its current edge on mousedown so horizontal wheel panning
    under a stationary cursor cannot turn edge resizing into note movement.
    Covered by mounted hit testing and the piano-roll scrolled-edge browser
    workflow. Upstream-PR candidate.

94. NoteRect scales its resize zones for narrow notes, retaining a center body
    for movement at the minimum rendered width. Covered by mounted note hit
    testing and the short-note piano-roll browser workflow. Upstream-PR candidate.

95. Piano-roll wheel scrolling converts native line/page deltas into note-row
    and viewport pixels before panning. Covered by mounted native wheel tests
    and the MIDI wheel-units browser workflow. Upstream-PR candidate.

96. Held piano-roll note movement, resizing, placement and clip-edge dragging
    measure pointers in the current viewport's source coordinates. Marquee hits
    use the current visible note projection on release. Wheel pan and zoom retain
    gesture placement. Covered by mounted held-viewport and production MIDI
    viewport-gesture regressions. Upstream-PR candidate.

97. Piano-roll pitch labels select black or white text by the painted note's
    luminance. Velocity shades the fill against its pitch lane without fading
    interactive labels. Covered across both themes, selection states, track
    colors and velocities by mounted contrast and production MIDI regressions.
    Upstream-PR candidate.

98. Black piano keys keep their hover pitch labels inside the clipped key face,
    using light ink on the dark key. Covered by the production piano-key hover
    regression. Upstream-PR candidate.

99. Search reset buttons expose the existing localized Reset action with their
    search caption and participate in keyboard traversal. Covered by the Model
    Manager search-reset workflow. Upstream-PR candidate.

100. Selected-note resizing shares one delta bounded by source zero and every
     selected note's minimum length. Left resizing retains onset spacing and
     original right edges; right resizing retains all onsets. Covered by mounted
     and production group-resize regressions. Upstream-PR candidate.

101. Deleting during a held note drag retires its pointer session and discards
     unpublished host note edits before deletion, preventing a later missing-note
     error on release. Covered by mounted host and production held-drag deletion
     regressions. Upstream-PR candidate.

102. Piano preview keys retain their visual layout as named native buttons in
     the existing accessibility profile's tab group. Arrow navigation follows
     semitone order; Enter/Space audition without starting transport. Covered by
     mounted keyboard navigation and production audition regressions.
     Upstream-PR candidate.

103. Piano-roll viewport growth reconciles the existing pitch scroll limit so
     the bottom row remains MIDI0 without blank out-of-range rows. Covered by
     mounted viewport and production dock-resize regressions.
     Upstream-PR candidate.

104. `NoteRect` and `NoteGrid` share the painted minimum note width for marquee
     intersection and offscreen culling. A short note's visible pixels remain
     selectable and present at viewport edges. Covered by mounted geometry and
     production box-selection regressions. Upstream-PR candidate.

105. `NoteGrid` permits its existing keyboard focus indicator; the host applies
     the theme's inset focus outline so clipping cannot hide it. Note selection
     styling remains independent. Covered by production keyboard traversal.
     Upstream-PR candidate.

106. Mixer strips forward read-only state to their faders, pan knobs, mute/solo
     and effect mutation controls while keeping effect settings inspectable.
     Timeline strips also forward read-only admission to their existing gain,
     pan and mute/solo controls, including compact headers. Their controls live
     in `TrackControlPanelParameters.tsx`, reducing the growth-frozen parent.
     Covered by mounted control admission and production project-lock workflows.
     Upstream-PR candidate.

107. Manual numeric dialogs preserve composing Enter/Escape before nested controls
     or ancestor dialogs can submit or dismiss them. Covered by mounted native
     composition/229 and production direct-entry regressions.
     Upstream-PR candidate.

108. Native `Slider` Escape cancellation retires input from its still-held
     pointer through release, so native range changes cannot restart and commit
     the canceled edit. Fresh pointer and keyboard gestures remain available.
     Covered by mounted lifecycle and production track-volume regressions.
     Upstream-PR candidate.

109. Open `ContextMenu` placement follows viewport and content resizing, keeping
     its existing bounds when the editor changes layout and returning to its
     original anchor when space returns. Covered by mounted resize and production
     desktop-to-compact menu regressions. Upstream-PR candidate.

110. Piano-roll grid measure lines use complete bar duration independently of
     whole quarter beats or the visible snap subdivisions. Fractional-quarter
     meters such as 3/8 and 5/8 retain every visible bar boundary. Covered by
     mounted canvas painting and production project-signature regressions.
     Upstream-PR candidate.

111. The hidden native horizontal range input keeps the same left-to-right
     coordinates as its painted thumb and fill, including inside right-to-left
     controls. Shared `Slider`/stepped-slider hit geometry stays aligned while
     surrounding labels retain their direction. Covered by production English
     and Arabic pointer regressions. Upstream-PR candidate.

112. A disabled `ContextMenuItem` cannot open or retain an actionable submenu.
     Pointer hover follows the same admission as click and keyboard entry, and
     disabling an open parent retires its child popup. Covered by mounted state
     transitions and the existing Open recent menu during real recording.
     Upstream-PR candidate.

113. `NoteGrid` accepts an authoring gesture revision so its consumer can retire
     a held note edit whose target was removed by Undo or another admitted edit.
     The extracted note-drag owner releases listeners and pitch highlighting;
     the existing Delete path shares that cancellation. Normal model
     publications retain a newer valid gesture. Covered by mounted ownership
     tests and production held-drag workflows. Upstream-PR candidate.

114. `Checkbox` and `Radio` preserve already handled and Ctrl/Meta/Alt-modified
     activation keys for their owning command or control. Plain Enter and Space
     retain their existing choice behavior through the shared `choice-activation`
     hook utility. Their unchanged theme variable construction lives in
     `utils/choice-theme` so the existing component chunk ceiling stays intact.
     Covered by mounted primitive checks
     and production Snap-command and Chirp-interpolation regressions.
     Upstream-PR candidate.

115. `LabeledRadio` forwards label and description clicks once to the existing
     choice, retains checked and disabled behavior, and focuses its visible
     radio. Generator label-area handling leaves that activation to the shared
     wrapper. The event helper stays with `choice-activation` to preserve the
     component chunk ceiling. Covered by mounted callback/focus controls and
     the production waveform-ruler label workflow. Upstream-PR candidate.

116. `RulerFlyout` enumerates each visible choice once, retaining native inputs
     and the checked radio while excluding hidden or disabled controls. Hidden
     native radio inputs no longer become extra arrow-navigation stops. The
     focused candidate helper belongs to the existing utility chunk owner.
     Covered by mounted group/native-control checks and the production ruler
     Tab/arrow/activation workflow. Upstream-PR candidate.

117. `RulerFlyout` passes its localized Min and Max labels to the existing
     frequency inputs, giving the two editable controls distinct accessible
     names. Covered by mounted localization/editing checks and the production
     spectrogram-ruler keyboard workflow. Upstream-PR candidate.

118. `RulerFlyout` shares `ContextMenu`'s existing viewport and content bounds
     lifecycle through `utils/retain-floating-bounds`. Resizing keeps its
     controls reachable without replacing the active input, restores its
     anchor when room returns, and releases tracking on close. Covered by
     mounted focus/placement checks and a production resize/edit workflow.
     Upstream-PR candidate.

119. `MixerFader` retains the physical grab offset inside its painted handle,
     preserving gain on a no-motion grab and moving only by the pointer delta.
     The painted handle remains a pointer target at the track endpoints.
     Exposed-track clicks keep their existing absolute setting behavior. The
     geometry utility stays outside the capped component pool. Covered by
     mounted grab/ownership checks and the production mixer workflow.
     Upstream-PR candidate.

120. `NoteGrid` leaves modified Delete/Backspace and previously prevented
     editing keys to their existing command owner. Ordinary note deletion and
     Ctrl/Meta Select All retain their policy. The focused editing-key utility
     reduces the grid component. Covered by mounted admission/selection checks,
     existing gesture-deletion regressions, and the production assigned-key
     workflow. Upstream-PR candidate.

121. Spectrogram Bark and ERB labels use the existing component copy catalog,
     shared with the host's Preferences scale choices. The ruler and Preferences
     retain the same localized names for the already supported scales. Covered
     by focused scale projection/localization checks and a production ruler to
     Preferences workflow. Upstream-PR candidate.

122. `EnvelopeInteractionLayer` retires its current drag on native window blur
     or a move without the primary button before another preview can publish.
     The host completes the last intended gain once, retaining ordinary and
     auxiliary-button gestures, Escape cancellation and fresh later drags.
     The existing lifecycle hook and focused native-event utility own cleanup
     without growing the capped interaction component. Covered by native-history checks
     and an outside-release browser workflow. Upstream-PR candidate.

123. Piano-roll rulers, grid lines, snapping and note lengths share an optional
     host musical clock for authored tempo and signature changes. The clock
     retains local source seconds independently of clip playback transforms;
     the existing constant 4/4 path stays intact. Group
     resizing keeps one bounded source-time delta. Focused math and painting
     owners reduce the capped NoteGrid and canvas components. Covered by native
     authored MIDI/export, source-clock and gesture regressions. Upstream-PR candidate.

124. `SelectionToolbar` passes its host's disabled endpoint-editing policy into
     the existing `TimeCode` controls. Start/end fields cannot open value entry
     when no range is active or editing is blocked; duration viewing remains
     available. Shared endpoint props reduce duplicate component input. Covered
     by mounted admission and active-range/format regressions plus a physical
     pointer and native project-export workflow. Upstream-PR candidate.

125. `NumberStepper` distinguishes button or keyboard steps from ordinary
     text drafts. `RulerFlyout` frequency fields publish typing on Enter or
     blur and publish each step once, so earlier partial numbers cannot replace
     later keystrokes. A delayed committed value also preserves a newer text
     draft. Moving focus to the field's arrow buttons retains the
     current draft. Covered by mounted typing, stepping and localized-name
     checks plus the production flyout resize workflow. Upstream-PR candidate.

126. `EnvelopeInteractionLayer` retains the dragged point by object identity
     and remaps crossed neighbors into the sorted preview before deleting them.
     A point crossing a neighbor remains the active point through release,
     including zero-gain points. One identity index keeps remapping linear after
     sorting. Covered by mounted crossing, cancellation, ownership and bounded-work
     controls plus native project and rendered-audio workflows.
     Upstream-PR candidate.

127. `Flyout` defers content resize repositioning to one animation frame so it
     cannot change its own bounds during ResizeObserver delivery. Initial and
     updated content are measured before paint. Renders retain the same observer
     while the anchor stays fixed, and closing cancels pending position work.
     Covered by `tests/vendored-design-system-flyout-observer.test.tsx` and the
     production transcript-editing and macro workflows. Upstream-PR candidate.

128. `NoteGrid` commits the latest mouse position from the active note placement
     gesture. The final move and release can arrive before React paints the
     preview. Covered by the batched mouse events in
     `tests/audio-editor-midi-held-viewport-gestures.test.tsx` and the browser
     workflow that pans during note placement. Upstream-PR candidate.

129. Piano-roll controls use the standard `Dropdown` and `NumberStepper`.
     Labeled dropdowns keep keyboard focus on the trigger and window large
     option lists. The track control panel mounts the instrument selector
     below Effects. The velocity lane shares note grid coordinates and commits
     a drag on release. A stationary click at a note-grid clip edge inserts
     a note, while a horizontal drag still resizes the clip. Covered by the
     piano roll velocity, dense score, and beta MIDI browser workflows.

---
title: Macro step keyboard controls
description: Navigate, edit, and reorder the steps in a Soundscaper macro from the keyboard.
diataxis: reference
---

In **Tools → Macro manager**, select a step-list macro to show its **Macro steps** grid. The rows are in execution order from top to bottom. Each row starts with the step name (**Select effect**), followed by **Effect settings** and a reorder handle (**Press Enter to reorder effect**).

| Key | Action in **Macro steps** |
| --- | --- |
| `Tab` or `Shift+Tab` | Enter or leave the grid. The whole grid takes one tab stop. From a focused step, `Tab` goes to **Add effect**. |
| `Left Arrow` or `Right Arrow` | Move between controls within the current row. |
| `Up Arrow` or `Down Arrow` | Move to the same control in the previous or next row. In reorder mode, move the step itself. |
| `Home` or `End` | Go to the first or last control in the current row. |
| `Ctrl+Home` or `Ctrl+End` | Go to the first or last control in the grid. On macOS, use `Command` in place of `Ctrl`. |
| `Ctrl+Up Arrow` or `Ctrl+Down Arrow` | Move the focused step up or down from any control in its row. Focus follows the control in the moved row. On macOS, use `Command` in place of `Ctrl`. |
| `Enter` on the step name | Open the step’s parameters. |
| `Enter` on **Effect settings** | Open the step menu, which includes **Remove effect**. |
| `Enter` on the reorder handle | Start or stop reorder mode. |
| `Escape` in reorder mode | Stop reordering and keep the new order. |

The [macro how-to](/guides/effects/apply-the-same-effects-every-time/) covers creating and running a chain. The [Macro programs reference](/reference/macro-programs/) covers JavaScript macros.

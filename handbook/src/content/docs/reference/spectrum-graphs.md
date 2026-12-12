---
title: Spectrum graphs
description: Analysis modes, graph controls, track curves, and spectrum report export.
diataxis: reference
---

Spectrum graphs show frequency in hertz (Hz) on the horizontal axis and level in decibels (dB) on the vertical axis. The readout below the graph shows the currently visible ranges.

## Analysis modes

| Entry point | Signal shown | Curves |
| --- | --- | --- |
| **Analyze > Plot spectrum** | The selected time range. | A single result or individual curves for multiple selected tracks. |
| **Analyze > Analysis**, **Frequency spectrum** section | Live playback with the time selection cleared. Selecting audio switches to analysis of that range. | Track curves and the **Master** curve when available. |

When multiple curves are present, track curves use their track colors. A curve's legend entry shows its measured peak frequency and level.

## Graph controls

| Control or gesture | Result |
| --- | --- |
| **Zoom frequency** or **Zoom level** | Sets the axis affected by the **+** and **−** buttons. Select the active axis again to return to both axes. |
| **+** (Zoom in on spectrum) or **−** (Zoom out of spectrum) | Changes the visible range on the active axis or on both axes. |
| Mouse wheel over the graph | Zooms around the pointer on the frequency axis. Hold **Alt** or select **Zoom level** to zoom the level axis with the wheel. |
| Drag the graph or focus it and press the arrow keys | Pans the visible range after zooming. |
| **Reset spectrum view** | Restores the full frequency and level ranges. |
| Point near a spike | Shows a marker and a **Peak frequency** readout for the nearest visible peak on the active curve. |
| Select a curve's name in the legend | Sets the curve used for the pointer readout. |
| **Show _track name_ curve** or **Show Master curve** | Toggles that curve in the graph. |
| **Export** in the **Plot spectrum** dialog | Saves the selection report as JSON. |

For a selected passage, follow [See which frequencies a sound contains](/guides/analysis/plot-a-spectrum/). For playback, follow [Inspect the sound while it plays](/soundscaper/inspect-live-audio/).

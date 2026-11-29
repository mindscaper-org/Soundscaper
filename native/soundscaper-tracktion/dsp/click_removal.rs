/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Audacity 3.7.7's Click Removal interpolation kernel, adapted from commit
 * 5ef610ed23260d6d648175735bb16b32536eb30b:
 * libraries/lib-builtin-effects/ClickRemovalBase.cpp by Craig DeForest.
 * Audacity distributes that work under GPL. This Rust adaptation also uses
 * the overlap and streaming geometry of Soundscaper's GPLv3 browser port.
 */

use core::slice;

const WINDOW: usize = 8_192;
const HOP: usize = WINDOW / 2;

#[repr(C)]
pub struct ClickRemovalStream {
    fill: usize,
    output: usize,
    first_plane: bool,
}

fn repair(
    audio: &mut [f32; WINDOW], squares: &mut [f64; WINDOW], limits: &mut [f64; HOP],
    threshold: f64, maximum_width: usize, center_offset: usize,
) {
    for (energy, &sample) in squares.iter_mut().zip(audio.iter()) {
        *energy = f64::from(sample) * f64::from(sample);
    }
    let mut before = 0.0;
    let mut after = squares.iter().take(HOP).sum::<f64>();
    for ((limit, head), tail) in limits.iter_mut().zip(squares.iter()).zip(squares.iter().skip(HOP)) {
        *limit = threshold * ((after - before) / HOP as f64) / 10.0;
        before += head;
        after += tail;
    }

    let mut left = 0;
    let mut reciprocal = maximum_width / 4;
    while reciprocal != 0 {
        let width = maximum_width / reciprocal;
        for (index, &limit) in limits.iter().enumerate() {
            let start = index + center_offset;
            let right = start + width;
            // The caller bounds the spike width to 40. Even at the largest
            // center offset, every examined frame fits within the 8192 samples.
            let local_mean = unsafe { squares.get_unchecked(start..right) }.iter().sum::<f64>() / width as f64;
            if local_mean >= limit {
                if left == 0 { left = start; }
                continue;
            }
            if left != 0 && left < right && start <= left + 2 * width {
                let first = f64::from(unsafe { *audio.get_unchecked(left) });
                let last = f64::from(unsafe { *audio.get_unchecked(right) });
                for frame in left..right {
                    let value = ((last * (frame - left) as f64 + first * (right - frame) as f64) / (right - left) as f64) as f32;
                    unsafe {
                        *audio.get_unchecked_mut(frame) = value;
                        *squares.get_unchecked_mut(frame) = f64::from(value) * f64::from(value);
                    }
                }
            }
            left = 0;
        }
        reciprocal /= 2;
    }
}

/// Tracktion supplies preallocated windows and output buffers for each plane.
/// The settings are the active, non-bypassed configuration.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_click_removal(
    stream: &mut ClickRemovalStream, windows: *mut [f32; WINDOW], output: *mut [f32; HOP],
    squares: &mut [f64; WINDOW], limits: &mut [f64; HOP], channels: *const *mut f32,
    width: usize, start: usize, frames: usize, threshold: f64, maximum_width: usize,
) {
    let windows = slice::from_raw_parts_mut(windows, width);
    let output = slice::from_raw_parts_mut(output, width);
    let channels = slice::from_raw_parts(channels, width);
    for frame in start..start + frames {
        for (window, plane) in windows.iter_mut().zip(channels) {
            let sample = *(*plane).add(frame);
            // Fill starts below WINDOW and is reduced every time a window is completed.
            *window.get_unchecked_mut(stream.fill) = if sample.is_finite() { sample } else { 0.0 };
        }
        stream.fill += 1;
        if stream.fill == WINDOW {
            for (window, queued) in windows.iter_mut().zip(output.iter_mut()) {
                let offset = if stream.first_plane { 1_024 } else { HOP / 2 };
                repair(window, squares, limits, threshold, maximum_width, offset);
                stream.first_plane = false;
                let (ready, overlap) = window.split_at_mut(HOP);
                for (sample, repaired) in queued.iter_mut().zip(ready.iter()) { *sample = *repaired; }
                for (sample, repaired) in ready.iter_mut().zip(overlap.iter()) { *sample = *repaired; }
            }
            stream.fill = HOP;
            stream.output = 0;
        }
        if stream.output < HOP {
            for (plane, queue) in channels.iter().zip(output.iter()) {
                *(*plane).add(frame) = *queue.get_unchecked(stream.output);
            }
            stream.output += 1;
        } else {
            for plane in channels { *(*plane).add(frame) = 0.0; }
        }
    }
}

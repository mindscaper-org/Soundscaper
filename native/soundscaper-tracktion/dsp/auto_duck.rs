/*
 * SPDX-License-Identifier: GPL-3.0-only
 * Audacity 3.7.7 AutoDuckBase.cpp, commit 5ef610ed23260d6d648175735bb16b32536eb30b,
 * by Dominic Mazzoni and the Audacity contributors, GPL-2.0-or-later upstream.
 * This port follows the lookahead clock of Soundscaper's GPLv3 live adaptation.
 */

use core::slice;

const RMS_FRAMES: usize = 100;

extern "C" { fn pow(base: f64, exponent: f64) -> f64; }

#[repr(C)]
pub struct DuckControls {
    amount: f64,
    threshold_power: f64,
    outer_down: i64,
    outer_up: i64,
    fade_down: i64,
    fade_up: i64,
    minimum_pause: i64,
    delay: i64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct DuckRegion { start: i64, end: i64 }

#[repr(C)]
pub struct DuckStream {
    rms_window: [f64; RMS_FRAMES],
    rms_sum: f64,
    frame: i64,
    open_start: i64,
    pause: i64,
    rms_cursor: usize,
    delay_cursor: usize,
    region_cursor: usize,
    region_count: usize,
    open: bool,
    ordered_regions: bool,
}

impl DuckStream {
    fn detect(&mut self, sample: f32, controls: &DuckControls, regions: &mut [DuckRegion]) {
        let square = f64::from(sample) * f64::from(sample);
        // The fixed detector slot advances modulo the RMS window length.
        let previous = unsafe { self.rms_window.get_unchecked_mut(self.rms_cursor) };
        self.rms_sum -= *previous;
        *previous = square;
        self.rms_sum += square;
        self.rms_cursor = (self.rms_cursor + 1) % RMS_FRAMES;
        if self.rms_sum > controls.threshold_power {
            self.pause = 0;
            if !self.open { self.open = true; self.open_start = self.frame - controls.outer_down; }
        } else if self.open {
            self.pause += 1;
            if self.pause >= controls.minimum_pause {
                // Regions need at least one above-threshold frame and one pause frame.
                // The delay-sized queue can retain every region still audible.
                if let Some(tail) = (self.region_cursor + self.region_count).checked_rem(regions.len()) {
                    let previous = if tail == 0 { regions.len() - 1 } else { tail - 1 };
                    if self.region_count == 0 { self.ordered_regions = true; }
                    else if let Some(region) = regions.get(previous) { self.ordered_regions &= self.open_start >= region.start; }
                    if let Some(region) = regions.get_mut(tail) {
                        *region = DuckRegion { start: self.open_start, end: self.frame - self.pause + controls.outer_up };
                        self.region_count += 1;
                    }
                }
                self.open = false;
                self.pause = 0;
            }
        }
    }

    fn gain(&mut self, frame: i64, controls: &DuckControls, regions: &[DuckRegion]) -> f64 {
        while self.region_count > 0 && regions.get(self.region_cursor).is_some_and(|region| frame >= region.end) {
            self.region_cursor += 1;
            if self.region_cursor == regions.len() { self.region_cursor = 0; }
            self.region_count -= 1;
        }
        let queued = regions.get(self.region_cursor..).into_iter().flatten().chain(regions).take(self.region_count);
        for region in queued {
            if frame < region.start {
                if self.ordered_regions { break; }
                continue;
            }
            if frame >= region.end { continue; }
            let down = controls.amount * (frame - region.start) as f64 / controls.fade_down as f64;
            let up = controls.amount * (region.end - frame) as f64 / controls.fade_up as f64;
            return db_to_gain(controls.amount.max(down).max(up));
        }
        if self.open && frame >= self.open_start {
            let down = controls.amount * (frame - self.open_start) as f64 / controls.fade_down as f64;
            return db_to_gain(controls.amount.max(down));
        }
        1.0
    }
}

fn db_to_gain(db: f64) -> f64 { if db == 0.0 { 1.0 } else { unsafe { pow(10.0, db / 20.0) } } }

/// Runs one detector on the first routed plane and applies its envelope to the
/// delayed programme planes. All storage is reserved by the Tracktion insert.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_auto_duck(
    stream: &mut DuckStream, controls: &DuckControls, history: *mut f32,
    regions: *mut DuckRegion, region_count: usize,
    programme: *const *mut f32, width: usize, detector: *const f32, start: usize, frames: usize,
) {
    if width == 0 || region_count == 0 { return; }
    let delay = controls.delay as usize;
    let ring_length = delay + 1;
    if ring_length == 0 { return; }
    let programme = unsafe { slice::from_raw_parts(programme, width) };
    let history = unsafe { slice::from_raw_parts_mut(history, width * ring_length) };
    let regions = unsafe { slice::from_raw_parts_mut(regions, region_count) };
    for frame in start..start + frames {
        let control = if detector.is_null() { 0.0 } else { unsafe { *detector.add(frame) } };
        stream.detect(if control.is_finite() { control } else { 0.0 }, controls, regions);
        let logical_frame = stream.frame - controls.delay;
        let gain = if logical_frame < 0 { 0.0 } else { stream.gain(logical_frame, controls, regions) };
        let write = stream.delay_cursor;
        let read = if write + 1 == ring_length { 0 } else { write + 1 };
        for (ring, &plane) in history.chunks_exact_mut(ring_length).zip(programme) {
            // Read follows write immediately when the configured delay is zero.
            unsafe {
                let sample = plane.add(frame);
                *ring.get_unchecked_mut(write) = *sample;
                *sample = (f64::from(*ring.get_unchecked(read)) * gain) as f32;
            }
        }
        stream.delay_cursor = read;
        stream.frame += 1;
    }
}

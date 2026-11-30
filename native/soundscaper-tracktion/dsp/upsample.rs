// SPDX-License-Identifier: AGPL-3.0-only

use core::{f64::consts::PI, slice};

extern "C" {
    fn sin(angle: f64) -> f64;
    fn cos(angle: f64) -> f64;
}

const RADIUS: isize = 24;
const TAPS: usize = (2 * RADIUS) as usize;
const PHASES: usize = 1024;
const TABLE_SIZE: usize = (PHASES + 1) * TAPS;

/// Builds the same Hann-windowed low-pass sinc used before legacy clip pitch changes.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_make_upsample_kernel(destination: *mut f32) {
    soundscaper_tracktion_make_sinc_kernel(destination, 0.94);
}

#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_make_sinc_kernel(destination: *mut f32, cutoff: f64) {
    let table = slice::from_raw_parts_mut(destination, TABLE_SIZE);
    for (phase, weights) in table.chunks_exact_mut(TAPS).enumerate() {
        let fraction = phase as f64 / PHASES as f64;
        for (tap, weight) in weights.iter_mut().enumerate() {
            let distance = fraction + (RADIUS - 1 - tap as isize) as f64;
            let angle = PI * distance * cutoff;
            let sinc = if angle == 0.0 { 1.0 } else { sin(angle) / angle };
            let window = 0.5 + 0.5 * cos(PI * distance / RADIUS as f64);
            *weight = (cutoff * sinc * window) as f32;
        }
    }
}

/// The caller provides a ring containing the complete window and shares one
/// filter phase across all channels. At zero, truncate on the source boundary.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_sinc_ring(
    destination: *mut f32, source: *const f32, length: usize, channels: usize, position: f64, kernel: *const f32,
) {
    if length == 0 { return; }
    let output = slice::from_raw_parts_mut(destination, channels);
    let input = slice::from_raw_parts(source, channels * length);
    let kernel = slice::from_raw_parts(kernel, TABLE_SIZE);
    let centre = position as u64;
    let fraction = (position - centre as f64) * PHASES as f64;
    let phase = (fraction as usize).min(PHASES - 1);
    let blend = fraction - phase as f64;
    let start = ((RADIUS - 1) as u64).saturating_sub(centre) as usize;
    let first = (centre as usize).wrapping_sub((RADIUS - 1) as usize);
    let mut weights = [0.0; TAPS];
    let mut total_weight = 0.0;
    for (tap, weight) in weights.iter_mut().enumerate().skip(start) {
        let a = f64::from(*kernel.get_unchecked(phase * TAPS + tap));
        let b = f64::from(*kernel.get_unchecked((phase + 1) * TAPS + tap));
        *weight = a + (b - a) * blend;
        total_weight += *weight;
    }
    for (sample, plane) in output.iter_mut().zip(input.chunks_exact(length)) {
        let mut total = 0.0;
        for (tap, &weight) in weights.iter().enumerate().skip(start) {
            let index = first.wrapping_add(tap) & (length - 1);
            total += f64::from(*plane.get_unchecked(index)) * weight;
        }
        *sample = if total_weight == 0.0 { 0.0 } else { (total / total_weight) as f32 };
    }
}

/// Samples a bounded source window at an increasing phase with a step of at most one.
/// The host supplies every in-range tap and omits samples outside the authored clip.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_upsample(
    destination: *mut f32,
    source: *const f32,
    source_length: usize,
    frames: usize,
    phase: f64,
    step: f64,
    kernel: *const f32,
) {
    let source = slice::from_raw_parts(source, source_length);
    let destination = slice::from_raw_parts_mut(destination, frames);
    let kernel = slice::from_raw_parts(kernel, TABLE_SIZE);
    for (offset, output) in destination.iter_mut().enumerate() {
        let position = phase + offset as f64 * step;
        let centre = position as isize;
        let fraction = (position - centre as f64) * PHASES as f64;
        let phase_index = (fraction as usize).min(PHASES - 1);
        let blend = fraction - phase_index as f64;
        let first = centre - RADIUS + 1;
        let start = (-first).max(0) as usize;
        let end = ((source_length as isize - first).max(0) as usize).min(TAPS);
        let mut total = 0.0;
        let mut weight_sum = 0.0;
        for tap in start..end {
            let index = phase_index * TAPS + tap;
            let a = f64::from(*kernel.get_unchecked(index));
            let b = f64::from(*kernel.get_unchecked(index + TAPS));
            let weight = a + (b - a) * blend;
            total += f64::from(*source.get_unchecked((first + tap as isize) as usize)) * weight;
            weight_sum += weight;
        }
        *output = if weight_sum == 0.0 { 0.0 } else { (total / weight_sum) as f32 };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_trim_keeps_its_level_at_every_phase() {
        let mut kernel = [0.0; TABLE_SIZE];
        let mut output = [0.0; 8];
        let trim = [0.25, 0.25];
        unsafe {
            soundscaper_tracktion_make_upsample_kernel(kernel.as_mut_ptr());
            soundscaper_tracktion_upsample(output.as_mut_ptr(), trim.as_ptr(), 2, 8, 0.0, 0.25, kernel.as_ptr());
        }
        assert_eq!(output, [0.25; 8]);
    }

    #[test]
    fn fractional_upsampling_passes_the_signal_and_suppresses_its_first_image() {
        let mut kernel = [0.0; TABLE_SIZE];
        let mut output = [0.0; 1200];
        let tone: [f32; 1300] = core::array::from_fn(|frame| (2.0 * PI * 0.32 * frame as f64).sin() as f32);
        let step = 5.0 / 6.0;
        unsafe {
            soundscaper_tracktion_make_upsample_kernel(kernel.as_mut_ptr());
            soundscaper_tracktion_upsample(output.as_mut_ptr(), tone.as_ptr(), tone.len(), output.len(), 100.0, step, kernel.as_ptr());
        }
        let amplitude = |frequency: f64| {
            let (sin, cos) = output.iter().enumerate().fold((0.0, 0.0), |(sin, cos), (frame, &sample)| {
                let angle = 2.0 * PI * frequency * frame as f64;
                (sin + f64::from(sample) * angle.sin(), cos + f64::from(sample) * angle.cos())
            });
            2.0 * sin.hypot(cos) / output.len() as f64
        };
        assert!((amplitude(0.32 * step) - 1.0).abs() < 0.002);
        assert!(amplitude((1.0 - 0.32) * step) < 0.002);
    }
}

/*
 * SPDX-License-Identifier: GPL-3.0-only
 * Profile-based gate and envelope adapted from Soundscaper's GPLv3 port of
 * Audacity NoiseReductionBase.cpp (5ef610ed23260d6d648175735bb16b32536eb30b,
 * GPL-2.0-or-later upstream, by Dominic Mazzoni and Paul Licameli).
 */

use core::{f64::consts::{LN_10, TAU}, slice};
use crate::spectral_fft::{Complex, fft, twiddles};

const WINDOW: usize = 2048;
const HOP: usize = WINDOW / 4;
const BINS: usize = WINDOW / 2 + 1;
const INPUT_RING: usize = 16_384;
const OUTPUT_RING: usize = 8192;
const CHUNK_DELIVERY: usize = 4096;
const NO_OPEN: usize = usize::MAX;

extern "C" {
    fn cos(angle: f64) -> f64;
    fn exp(value: f64) -> f64;
    fn log(value: f64) -> f64;
    fn pow(base: f64, exponent: f64) -> f64;
}

#[repr(C)]
pub struct NoiseGeometry {
    analysis: [f64; WINDOW],
    normalization: [f64; HOP],
    roots: [Complex; WINDOW / 2],
    lookahead: usize,
    latency: usize,
}

#[repr(C)]
pub struct NoiseSettings {
    thresholds: [f64; BINS],
    attack: [f32; 18],
    release: [f32; 78],
    smoothing: usize,
}

#[repr(C)]
pub struct NoisePlane {
    input: [f32; INPUT_RING],
    output: [f32; OUTPUT_RING],
    overlap: [f64; WINDOW],
    powers: [[f32; BINS]; 5],
    open: [u32; BINS],
    previous: [usize; BINS],
    written: usize,
}

type Spectrum = [Complex; BINS];

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_noise_geometry(geometry: &mut NoiseGeometry, rate: f64) {
    let attack = 1 + (0.02 * rate / HOP as f64) as usize;
    geometry.lookahead = attack + 1;
    geometry.latency = CHUNK_DELIVERY + WINDOW + (2 + attack) * HOP - 1;
    twiddles(&mut geometry.roots);
    for (index, value) in geometry.analysis.iter_mut().enumerate() {
        *value = 0.5 - 0.5 * unsafe { cos(TAU * index as f64 / WINDOW as f64) };
    }
    geometry.normalization.fill(0.0);
    for window in geometry.analysis.chunks_exact(HOP).rev() {
        for (sum, &value) in geometry.normalization.iter_mut().zip(window) { *sum += value * value; }
    }
}

fn prepare_decay(decay: &mut [f32], attenuation: f64, blocks: usize) {
    let minimum = attenuation as f32;
    let factor = unsafe { pow(attenuation, 1.0 / blocks as f64) };
    let mut previous = 1.0_f32;
    for value in decay {
        *value = previous;
        previous = ((f64::from(previous) * factor) as f32).max(minimum);
    }
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_noise_settings(settings: &mut NoiseSettings, powers: &[f32; BINS],
    rate: f64, reduction: f64, sensitivity: f64, smoothing: usize) {
    let attenuation = unsafe { pow(10.0, -reduction / 20.0) };
    let scale = sensitivity * LN_10;
    for (threshold, &power) in settings.thresholds.iter_mut().zip(powers) { *threshold = f64::from(power) * scale; }
    prepare_decay(&mut settings.attack, attenuation, 1 + (0.02 * rate / HOP as f64) as usize);
    prepare_decay(&mut settings.release, attenuation, 1 + (0.1 * rate / HOP as f64) as usize);
    settings.smoothing = smoothing;
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_noise(plane: &mut NoisePlane) {
    plane.written = 0;
    plane.open.fill(0);
    plane.previous.fill(NO_OPEN);
    plane.overlap.fill(0.0);
}

fn analyse(plane: &mut NoisePlane, geometry: &NoiseGeometry, spectrum: &mut Spectrum, frame: usize) {
    let mut bins = [Complex::default(); WINDOW];
    let end = (frame + 1) * HOP;
    let missing = WINDOW.saturating_sub(end);
    let start = end.saturating_sub(WINDOW);
    for (index, (bin, &window)) in bins.iter_mut().zip(&geometry.analysis).enumerate().skip(missing) {
        let sample = plane.input[(start + index - missing) & (INPUT_RING - 1)];
        bin.real = f64::from(sample) * window;
    }
    fft(&mut bins, &geometry.roots, false);
    spectrum.copy_from_slice(&bins[..BINS]);
    for (power, bin) in plane.powers[frame % 5].iter_mut().zip(spectrum) {
        *power = (bin.real * bin.real + bin.imaginary * bin.imaginary) as f32;
    }
}

fn gates(plane: &mut NoisePlane, settings: &NoiseSettings, analysis_frame: usize) {
    let end = analysis_frame + 1;
    let start = end.saturating_sub(5);
    let mut neighbors = [0; 5];
    for (slot, index) in neighbors.iter_mut().zip(start..end) { *slot = index % 5; }
    for (bin, (history, &threshold)) in plane.open.iter_mut().zip(&settings.thresholds).enumerate() {
        let mut above = 0;
        for &window in neighbors.iter().take(end - start) {
            // Neighbor slots and bins are drawn from the fixed frame and spectrum ranges.
            if f64::from(unsafe { *plane.powers.get_unchecked(window).get_unchecked(bin) }) > threshold {
                above += 1;
                if above == 2 { break; }
            }
        }
        *history = (*history << 1) | u32::from(above == 2);
    }
}

fn spectral_gains(plane: &mut NoisePlane, settings: &NoiseSettings, lookahead: usize,
    frame: usize, gains: &mut [f32; BINS]) {
    let present = 1 << lookahead;
    for ((gain, &history), previous) in gains.iter_mut().zip(&plane.open).zip(&mut plane.previous) {
        if history & present != 0 {
            *previous = frame;
            *gain = 1.0;
            continue;
        }
        let future = history & (present - 1);
        let after = if future == 0 { settings.attack.len() - 1 }
            else { lookahead - (u32::BITS - future.leading_zeros() - 1) as usize };
        let before = if *previous == NO_OPEN { settings.release.len() - 1 }
            else { (frame - *previous).min(settings.release.len() - 1) };
        // The maximum lookahead is 17 hops at 384 kHz.
        *gain = unsafe { *settings.attack.get_unchecked(after) }.max(settings.release[before]);
    }
}

fn smooth_gains(gains: &mut [f32; BINS], radius: usize) {
    if radius == 0 { return; }
    let mut prefix = [0.0; BINS + 1];
    for (bin, &gain) in gains.iter().enumerate() {
        prefix[bin + 1] = prefix[bin] + unsafe { log(f64::from(gain)) };
    }
    for (bin, gain) in gains.iter_mut().enumerate() {
        let first = bin.saturating_sub(radius);
        let end = (bin + radius + 1).min(BINS);
        // Both edges are in 0..=BINS.
        *gain = unsafe { exp((*prefix.get_unchecked(end) - *prefix.get_unchecked(first)) / (end - first) as f64) } as f32;
    }
}

fn reduce_window(plane: &mut NoisePlane, geometry: &NoiseGeometry, settings: &NoiseSettings,
    spectrum: &Spectrum, frame: usize, now: usize) {
    let mut gains = [0.0; BINS];
    spectral_gains(plane, settings, geometry.lookahead, frame, &mut gains);
    smooth_gains(&mut gains, settings.smoothing);
    let mut bins = [Complex::default(); WINDOW];
    for (index, (bin, gain)) in spectrum.iter().zip(gains).enumerate() {
        let gain = f64::from(gain);
        let filtered = Complex { real: bin.real * gain, imaginary: bin.imaginary * gain };
        bins[index] = filtered;
        if index != 0 && index != WINDOW / 2 {
            bins[WINDOW - index] = Complex { real: filtered.real, imaginary: -filtered.imaginary };
        }
    }
    fft(&mut bins, &geometry.roots, true);
    let start = (frame * HOP) & (WINDOW - 1);
    for (index, (value, &window)) in bins.iter().zip(&geometry.analysis).enumerate() {
        plane.overlap[(start + index) & (WINDOW - 1)] += value.real * window;
    }
    // The additional hop covers f32 rounding in the attack envelope. Retain
    // the original chunked insert's advertised delivery time for Tracktion PDC.
    let delivery = now + CHUNK_DELIVERY - HOP;
    for (phase, &weight) in geometry.normalization.iter().enumerate() {
        let slot = (start + phase) & (WINDOW - 1);
        if frame >= 3 {
            plane.output[(delivery + phase) & (OUTPUT_RING - 1)] = (plane.overlap[slot] / weight) as f32;
        }
        plane.overlap[slot] = 0.0;
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_noise(plane: &mut NoisePlane, spectra: *mut Spectrum,
    geometry: &NoiseGeometry, settings: &NoiseSettings, samples: *mut f32, frames: usize, residue: bool) {
    let slots = geometry.lookahead.clamp(1, 17) + 3;
    let spectra = unsafe { slice::from_raw_parts_mut(spectra, slots) };
    let samples = unsafe { slice::from_raw_parts_mut(samples, frames) };
    for sample in samples {
        let now = plane.written;
        plane.input[now & (INPUT_RING - 1)] = if sample.is_finite() { *sample } else { 0.0 };
        if now & (HOP - 1) == HOP - 1 {
            let frame = now / HOP;
            analyse(plane, geometry, unsafe { spectra.get_unchecked_mut(frame % slots) }, frame);
            if frame >= 2 { gates(plane, settings, frame); }
            if let Some(ready) = frame.checked_sub(geometry.lookahead + 2) {
                reduce_window(plane, geometry, settings, unsafe { spectra.get_unchecked(ready % slots) }, ready, now);
            }
        }
        *sample = if now < geometry.latency { 0.0 } else {
            let filtered = plane.output[now & (OUTPUT_RING - 1)];
            if residue { filtered - plane.input[(now - geometry.latency) & (INPUT_RING - 1)] } else { filtered }
        };
        plane.written += 1;
    }
}

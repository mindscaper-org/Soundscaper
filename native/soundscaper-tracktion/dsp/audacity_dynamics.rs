/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Adapted from Audacity 3.7.7, commit 5ef610ed23260d6d648175735bb16b32536eb30b,
 * libraries/lib-dynamic-range-processor/CompressorProcessor.cpp and the
 * Soundscaper live implementation. Original contributors include Matthieu
 * Hodgkinson and Daniel Rudrich. See THIRD_PARTY_LICENSES.md.
 */

use core::f64::consts::LN_10;
use super::band_dynamics::DynamicsPeaks;
use super::dynamics_lookahead::apply_lookahead;
use super::dynamics_true_peak::{FACTOR, Oversampler};

extern "C" {
    fn exp(value: f64) -> f64;
    fn log10(value: f64) -> f64;
}

const CHANNELS: usize = 32;
const BLOCK: usize = 128;

#[repr(C)]
pub struct DynamicsParameters {
    threshold: f64,
    makeup: f64,
    knee: f64,
    ratio: f64,
    attack_ms: f64,
    release_ms: f64,
}

#[repr(C)]
pub struct DynamicsState {
    envelope: f64,
    threshold: f64,
    makeup: f64,
    knee: f64,
    slope: f64,
    attack: f64,
    release: f64,
    detector_floor: f64,
    makeup_linear: f64,
    cursor: usize,
    primed: usize,
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_dynamics(state: &mut DynamicsState, rate: f64, settings: &DynamicsParameters) {
    let alpha = |milliseconds: f64| if milliseconds == 0.0 { 1.0 } else {
        1.0 - unsafe { exp(-1.0 / (rate * (milliseconds / 1000.0))) }
    };
    state.threshold = settings.threshold;
    state.makeup = settings.makeup;
    state.knee = settings.knee;
    state.slope = 1.0 / settings.ratio - 1.0;
    state.attack = alpha(settings.attack_ms);
    state.release = alpha(settings.release_ms);
    state.detector_floor = linear(settings.threshold - settings.knee * 0.5);
    state.makeup_linear = linear(settings.makeup);
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_dynamics(state: &mut DynamicsState) {
    state.envelope = 0.0;
    state.cursor = 0;
    state.primed = 0;
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_true_peak(oversampler: &mut Oversampler) { oversampler.prepare(); }

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_true_peak(oversampler: &mut Oversampler) { oversampler.reset(); }

fn linear(decibels: f64) -> f64 { unsafe { exp(LN_10 * decibels / 20.0) } }

impl DynamicsState {
    fn detect(&mut self, peak: f64) -> f64 {
        let target = if self.slope == 0.0 || peak <= self.detector_floor { 0.0 } else {
            let overshoot = 20.0 * unsafe { log10(peak) } - self.threshold;
            let half = self.knee * 0.5;
            if overshoot <= half && self.knee > 0.0 {
                let excess = overshoot + half;
                0.5 * self.slope * excess * excess / self.knee
            } else { self.slope * overshoot }
        };
        let difference = target - self.envelope;
        self.envelope += (if difference < 0.0 { self.attack } else { self.release }) * difference;
        self.envelope
    }

    fn apply<const METER: bool>(&mut self, samples: &mut [f32], history: &mut [f32],
        delay: usize, reduction: f64, reading: &mut DynamicsPeaks) {
        let gain = if reduction == 0.0 { self.makeup_linear } else { linear(reduction + self.makeup) };
        if METER { reading.reduction_db = reading.reduction_db.min(reduction); }
        for (channel, sample) in samples.iter_mut().enumerate() {
            let input = if delay == 0 { *sample } else {
                let slot = unsafe { history.get_unchecked_mut(channel * delay + self.cursor) };
                let input = if self.primed >= delay { *slot } else { 0.0 };
                *slot = *sample;
                input
            };
            let output = f64::from(input) * gain;
            *sample = output as f32;
            if METER {
                reading.input = reading.input.max(f64::from(input.abs()));
                reading.output = reading.output.max(output.abs());
            }
        }
        if delay != 0 {
            self.cursor += 1;
            if self.cursor == delay { self.cursor = 0; }
            self.primed = (self.primed + 1).min(delay);
        }
    }
}

fn peak(samples: &[f32]) -> f64 {
    f64::from(samples.iter().fold(0.0_f32, |maximum, value| maximum.max(value.abs())))
}

unsafe fn read_samples(planes: &[*mut f32], frame: usize, output: &mut [f32]) {
    for (&plane, sample) in planes.iter().zip(output) {
        let input = *plane.add(frame);
        *sample = if input.is_finite() { input } else { 0.0 };
    }
}

/// The caller owns width * delay audio samples and delay + 128 * factor
/// envelope samples. True-peak processing also needs 128 * factor * width
/// scratch samples. All channel planes cover start + frames samples.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_process_dynamics(state: &mut DynamicsState, channels: *const *mut f32,
    width: usize, start: usize, frames: usize, history: *mut f32, envelope: *mut f64, delay: usize,
    oversampler: *mut Oversampler, scratch: *mut f32, meter: *mut DynamicsPeaks) {
    if width == 0 { return; }
    let planes = core::slice::from_raw_parts(channels, width.min(CHANNELS));
    let history = if delay == 0 { &mut [] } else {
        core::slice::from_raw_parts_mut(history, planes.len() * delay)
    };
    let true_peak = oversampler.as_mut().map(|converter| (converter,
        core::slice::from_raw_parts_mut(scratch, BLOCK * FACTOR * planes.len())));
    let extent = if true_peak.is_some() { BLOCK * FACTOR } else { BLOCK };
    let envelope = core::slice::from_raw_parts_mut(envelope, delay + extent);
    let buffers = Buffers { planes, history, envelope, delay, true_peak };
    if let Some(meter) = meter.as_mut() {
        process::<true>(state, buffers, start, frames, meter);
    } else {
        let mut unused = DynamicsPeaks { input: 0.0, output: 0.0, reduction_db: 0.0 };
        process::<false>(state, buffers, start, frames, &mut unused);
    }
}

struct Buffers<'a> {
    planes: &'a [*mut f32],
    history: &'a mut [f32],
    envelope: &'a mut [f64],
    delay: usize,
    true_peak: Option<(&'a mut Oversampler, &'a mut [f32])>,
}

unsafe fn process<const METER: bool>(state: &mut DynamicsState, buffers: Buffers, start: usize, frames: usize,
    meter: &mut DynamicsPeaks) {
    let Buffers { planes, history, envelope, delay, mut true_peak } = buffers;
    let mut samples = [0.0; CHANNELS];
    let width = planes.len();
    let samples = samples.get_unchecked_mut(..width);
    let mut reduction = [0.0; BLOCK * FACTOR];
    for begin in (start..start + frames).step_by(BLOCK) {
        let length = BLOCK.min(start + frames - begin);
        if let Some((converter, scratch)) = &mut true_peak {
            let extent = length * FACTOR;
            let span = envelope.get_unchecked_mut(..delay + extent);
            let reduction = reduction.get_unchecked_mut(..extent);
            // Generate the linked detector's high-rate input before running
            // the backward pass. The same high-rate PCM feeds the delay line.
            for frame in begin..begin + length {
                read_samples(planes, frame, samples);
                converter.write(samples);
                for phase in 0..FACTOR {
                    let sample_index = (frame - begin) * FACTOR + phase;
                    let position = sample_index * width;
                    let block_sample = scratch.get_unchecked_mut(position..position + width);
                    converter.interpolate(phase, block_sample);
                    *span.get_unchecked_mut(delay + sample_index) = state.detect(peak(block_sample));
                }
                converter.advance();
            }
            apply_lookahead(span, delay, reduction);
            for (index, &gain) in reduction.iter().enumerate() {
                let position = index * width;
                let high_rate = scratch.get_unchecked_mut(position..position + width);
                state.apply::<METER>(high_rate, history, delay, gain, meter);
                let emit = index % FACTOR == delay % FACTOR;
                converter.lowpass(high_rate, samples, emit);
                if emit {
                    for (&plane, &value) in planes.iter().zip(samples.iter()) {
                        *plane.add(begin + index / FACTOR) = value;
                    }
                }
            }
        } else {
            let span = envelope.get_unchecked_mut(..delay + length);
            let reduction = reduction.get_unchecked_mut(..length);
            for (frame, value) in (begin..begin + length).zip(span.get_unchecked_mut(delay..)) {
                read_samples(planes, frame, samples);
                *value = state.detect(peak(samples));
            }
            apply_lookahead(span, delay, reduction);
            for (frame, &gain) in (begin..begin + length).zip(reduction.iter()) {
                read_samples(planes, frame, samples);
                state.apply::<METER>(samples, history, delay, gain, meter);
                for (&plane, &value) in planes.iter().zip(samples.iter()) { *plane.add(frame) = value; }
            }
        }
    }
}

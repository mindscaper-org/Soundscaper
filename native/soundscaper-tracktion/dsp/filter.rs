// SPDX-License-Identifier: AGPL-3.0-only

use core::f64::consts::{PI, TAU};
use super::curve::{curve, Cursor, FaderPoint};
use super::fader::PreviewRamp;

extern "C" {
    fn sin(angle: f64) -> f64;
    fn cos(angle: f64) -> f64;
    fn tan(angle: f64) -> f64;
    fn sqrt(value: f64) -> f64;
    fn pow(base: f64, exponent: f64) -> f64;
}

const MAX_SECTIONS: usize = 4;
const MAX_CHANNELS: usize = 32;
const LOW_PASS: u32 = 1;
const HIGH_PASS: u32 = 2;
const NOTCH: u32 = 3;
const LOW_SHELF: u32 = 4;
const HIGH_SHELF: u32 = 5;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct FilterSettings {
    sample_rate: f64,
    frequency: f64,
    quality: f64,
    gain_db: f64,
    shape: u32,
    order: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct Coefficients {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

impl Coefficients {
    fn scalar(gain: f64) -> Self {
        Self { b0: gain, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0 }
    }

    pub(super) fn normalized(b0: f64, b1: f64, b2: f64, a0: f64, a1: f64, a2: f64) -> Self {
        Self { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(super) struct Delay {
    first: f64,
    second: f64,
}

#[repr(C)]
pub struct FilterState {
    settings: FilterSettings,
    coefficients: [Coefficients; MAX_SECTIONS],
    history: [[Delay; MAX_SECTIONS]; MAX_CHANNELS],
    frequency: f64,
    quality: f64,
    sections: u32,
    frequency_ramp: PreviewRamp,
    quality_ramp: PreviewRamp,
}

#[repr(C)]
pub struct FilterBlock {
    time: f64,
    frequency_preview: f32,
    quality_preview: f32,
    preview_frames: u32,
}

impl FilterState {
    fn configure(&mut self, frequency: f64, quality: f64) {
        self.frequency = frequency;
        self.quality = quality;
        self.sections = 1;
        let settings = self.settings;
        if frequency >= settings.sample_rate / 2.0 {
            // The device clock can be lower than the project clock. Use the
            // bandwidth limit without putting a pole on the unit circle.
            let gain = match settings.shape {
                HIGH_PASS => 0.0,
                LOW_SHELF => unsafe { pow(10.0, settings.gain_db / 20.0) },
                _ => 1.0,
            };
            self.coefficients[0] = Coefficients::scalar(gain);
            return;
        }

        let angle = TAU * frequency / settings.sample_rate;
        let high = settings.shape == HIGH_PASS;
        if settings.order == 1 && (settings.shape == LOW_PASS || high) {
            let tangent = unsafe { tan(angle / 2.0) };
            let numerator = if high { 1.0 } else { tangent };
            let b1 = if high { -numerator } else { numerator };
            self.coefficients[0] = Coefficients::normalized(numerator, b1, 0.0, 1.0 + tangent, tangent - 1.0, 0.0);
            return;
        }

        let (sine, cosine) = unsafe { (sin(angle), cos(angle)) };
        match settings.shape {
            NOTCH => {
                let alpha = sine / (2.0 * quality);
                self.coefficients[0] = Coefficients::normalized(1.0, -2.0 * cosine, 1.0, 1.0 + alpha, -2.0 * cosine, 1.0 - alpha);
            }
            LOW_SHELF | HIGH_SHELF => {
                self.coefficients[0] = shelf(settings.shape == HIGH_SHELF, sine, cosine, settings.gain_db);
            }
            _ => {
                let sections = (settings.order / 2).clamp(1, MAX_SECTIONS as u32);
                self.sections = sections;
                for (index, coefficients) in self.coefficients.iter_mut().take(sections as usize).enumerate() {
                    let q = if quality > 0.0 { quality } else {
                        let angle = (2.0 * index as f64 + 1.0) * PI / (2.0 * f64::from(settings.order));
                        1.0 / (2.0 * unsafe { sin(angle) })
                    };
                    let alpha = sine / (2.0 * q);
                    let b0 = if high { (1.0 + cosine) / 2.0 } else { (1.0 - cosine) / 2.0 };
                    let b1 = if high { -2.0 * b0 } else { 2.0 * b0 };
                    *coefficients = Coefficients::normalized(b0, b1, b0, 1.0 + alpha, -2.0 * cosine, 1.0 - alpha);
                }
            }
        }
    }
}

fn shelf(high: bool, sine: f64, cosine: f64, gain_db: f64) -> Coefficients {
    if gain_db == 0.0 { return Coefficients::scalar(1.0); }
    let amplitude = unsafe { pow(10.0, gain_db / 40.0) };
    let sum = amplitude + 1.0;
    let difference = amplitude - 1.0;
    let beta = sine * unsafe { sqrt(2.0 * amplitude) };
    if high {
        Coefficients::normalized(
            amplitude * (sum + difference * cosine + beta), -2.0 * amplitude * (difference + sum * cosine),
            amplitude * (sum + difference * cosine - beta), sum - difference * cosine + beta,
            2.0 * (difference - sum * cosine), sum - difference * cosine - beta,
        )
    } else {
        Coefficients::normalized(
            amplitude * (sum - difference * cosine + beta), 2.0 * amplitude * (difference - sum * cosine),
            amplitude * (sum - difference * cosine - beta), sum + difference * cosine + beta,
            -2.0 * (difference + sum * cosine), sum + difference * cosine - beta,
        )
    }
}

fn sample(input: f32, coefficients: &[Coefficients], history: &mut [Delay], sections: u32) -> f32 {
    let value = if input.is_finite() { f64::from(input) } else { 0.0 };
    filter_cascade(value, coefficients, history, sections as usize) as f32
}

pub(super) fn filter_cascade(mut value: f64, coefficients: &[Coefficients], history: &mut [Delay], sections: usize) -> f64 {
    for (coefficient, delay) in coefficients.iter().zip(history).take(sections) {
        let output = coefficient.b0 * value + delay.first;
        delay.first = coefficient.b1 * value - coefficient.a1 * output + delay.second;
        delay.second = coefficient.b2 * value - coefficient.a2 * output;
        value = output;
    }
    value
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_filter(state: &mut FilterState, settings: &FilterSettings) {
    state.settings = *settings;
    state.history = [[Delay::default(); MAX_SECTIONS]; MAX_CHANNELS];
    state.frequency_ramp = PreviewRamp::default();
    state.quality_ramp = PreviewRamp::default();
    state.configure(settings.frequency, settings.quality);
}

/// Tracktion owns the state and supplies validated settings and point arrays.
/// The channel pointers describe disjoint planar buffers of at least `start + frames` samples.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_filter(
    state: &mut FilterState, channels: *const *mut f32, channel_count: usize, start: usize, frames: usize,
    block: &FilterBlock, frequency: *const FaderPoint, frequency_count: usize, quality: *const FaderPoint, quality_count: usize,
) {
    let channels = core::slice::from_raw_parts(channels, channel_count.min(MAX_CHANNELS));
    let frequency_override = (block.frequency_preview >= 0.0).then_some(block.frequency_preview);
    let quality_override = (block.quality_preview >= 0.0).then_some(block.quality_preview);
    let preview = block.preview_frames != 0 && (frequency_override.is_some() || quality_override.is_some()
        || state.frequency_ramp.active() || state.quality_ramp.active());
    let automated = frequency_count != 0 || quality_count != 0 || preview;
    if !automated && (state.frequency != state.settings.frequency || state.quality != state.settings.quality) {
        state.configure(state.settings.frequency, state.settings.quality);
    }
    if automated {
        let period = 1.0 / state.settings.sample_rate;
        let mut frequency = Cursor::new(curve(frequency, frequency_count), block.time, state.settings.frequency as f32);
        let mut quality = Cursor::new(curve(quality, quality_count), block.time, state.settings.quality as f32);
        for frame in 0..frames {
            let time = block.time + frame as f64 * period;
            let mut cutoff = frequency.at(time);
            let mut q = quality.at(time);
            if preview {
                cutoff = state.frequency_ramp.sample(cutoff, frequency_override, block.preview_frames);
                q = state.quality_ramp.sample(q, quality_override, block.preview_frames);
            }
            let (frequency, quality) = (f64::from(cutoff), f64::from(q));
            if state.frequency != frequency || state.quality != quality {
                state.configure(frequency, quality);
            }
            for (channel, history) in channels.iter().zip(state.history.iter_mut()) {
                let value = (*channel).add(start + frame);
                *value = sample(*value, &state.coefficients, history, state.sections);
            }
        }
    } else {
        for (channel, history) in channels.iter().zip(state.history.iter_mut()) {
            let plane = core::slice::from_raw_parts_mut((*channel).add(start), frames);
            for value in plane {
                *value = sample(*value, &state.coefficients, history, state.sections);
            }
        }
    }
    for delay in state.history[..channels.len()].iter_mut().flatten() {
        if delay.first.abs() < 1e-30 { delay.first = 0.0; }
        if delay.second.abs() < 1e-30 { delay.second = 0.0; }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multichannel_filter_uses_one_automation_clock_and_independent_histories() {
        const FRAMES: usize = 128;
        let shape = FilterSettings { sample_rate: 48_000.0, frequency: 1_400.0, quality: 0.707,
            gain_db: 0.0, shape: LOW_PASS, order: 2 };
        let points = [FaderPoint { time: 0.0, value: 1_400.0, linear: 0 },
            FaderPoint { time: 41.0 / shape.sample_rate, value: 5_000.0, linear: 0 }];
        let process = |planes: &mut [[f32; FRAMES]], cutoff: &[FaderPoint]| {
            // The FFI state contains only integer and floating-point fields.
            let mut state: FilterState = unsafe { core::mem::zeroed() };
            soundscaper_tracktion_prepare_filter(&mut state, &shape);
            let channels: Vec<_> = planes.iter_mut().map(|plane| plane.as_mut_ptr()).collect();
            for (start, frames) in [(0, 57), (57, FRAMES - 57)] {
                let block = FilterBlock { time: start as f64 / shape.sample_rate, frequency_preview: -1.0,
                    quality_preview: -1.0, preview_frames: 0 };
                unsafe {
                    soundscaper_tracktion_filter(&mut state, channels.as_ptr(), channels.len(), start, frames,
                        &block, cutoff.as_ptr(), cutoff.len(), core::ptr::null(), 0);
                }
            }
        };
        let input = core::array::from_fn(|index| if index % 5 == 0 { 0.25 } else { -0.125 });
        let mut mono = [input];
        process(&mut mono, &points);
        let mut dry_cutoff = [input];
        process(&mut dry_cutoff, &[]);
        assert_ne!(mono[0][57], dry_cutoff[0][57]);

        let mut wide: [[f32; FRAMES]; MAX_CHANNELS] = core::array::from_fn(|channel| {
            let scale = if channel == 3 { 0.0 } else if channel % 2 == 0 { -0.5 } else { 1.0 };
            input.map(|value| value * scale)
        });
        process(&mut wide, &points);
        for (channel, plane) in wide.iter().enumerate() {
            let scale = if channel == 3 { 0.0 } else if channel % 2 == 0 { -0.5 } else { 1.0 };
            assert_eq!(*plane, mono[0].map(|value| value * scale));
        }
    }
}

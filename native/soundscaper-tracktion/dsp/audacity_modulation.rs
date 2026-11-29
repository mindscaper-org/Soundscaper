/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Adapted from the Audacity contributors' PhaserBase.cpp and WahWahBase.cpp
 * in Audacity 3.7.7, commit 5ef610ed23260d6d648175735bb16b32536eb30b,
 * and their Soundscaper realtime ports. See THIRD_PARTY_LICENSES.md.
 */

use core::f64::consts::{LN_10, PI};
use super::classic_filter::{Biquad, History};

extern "C" {
    fn cos(angle: f64) -> f64;
    fn sin(angle: f64) -> f64;
    fn exp(value: f64) -> f64;
    fn expm1(value: f64) -> f64;
}

const CHANNELS: usize = 32;
const STAGES: usize = 24;

#[repr(C)]
#[derive(Default)]
struct Clock { step: f64, correction: f64, frames: u64 }

impl Clock {
    fn retune(&mut self, rate: f64, frequency: f64) {
        let step = frequency * 2.0 * PI / rate;
        self.correction += self.frames as f64 * (self.step - step);
        self.step = step;
    }

    fn reset(&mut self) {
        self.correction = 0.0;
        self.frames = 0;
    }

    fn advance(&mut self, interval: u64, phase: f64) -> Option<f64> {
        let update = self.frames % interval == 0;
        self.frames += 1;
        update.then(|| self.frames as f64 * self.step + self.correction + phase)
    }
}

#[repr(C)]
pub struct PhaserSettings {
    frequency: f64, phase: f64, depth: f64, wet: f64, feedback: f64, output: f64,
    stages: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct PhaserChannel {
    delay: [f64; STAGES],
    feedback: f64,
}

#[repr(C)]
pub struct PhaserState {
    clock: Clock,
    phase: f64, depth: f64, wet: f64, feedback: f64, output: f64,
    gain: [f64; 2],
    channels: [PhaserChannel; CHANNELS],
    stages: u32,
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_phaser(state: &mut PhaserState, rate: f64, settings: &PhaserSettings) {
    state.clock.retune(rate, settings.frequency);
    state.phase = settings.phase * PI / 180.0;
    state.depth = settings.depth;
    state.wet = settings.wet;
    state.feedback = settings.feedback;
    state.output = unsafe { exp(LN_10 * settings.output / 20.0) };
    state.stages = settings.stages;
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_phaser(state: &mut PhaserState) {
    state.clock.reset();
    state.channels.fill(PhaserChannel::default());
}

fn input(value: f32) -> f64 { if value.is_finite() { f64::from(value) } else { 0.0 } }

/// The caller provides disjoint channel buffers covering start + frames samples.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_phaser(state: &mut PhaserState, channels: *const *mut f32,
    width: usize, start: usize, frames: usize) {
    let channels = core::slice::from_raw_parts(channels, width);
    let dry_mix = 255.0 - state.wet;
    for frame in start..start + frames {
        if let Some(angle) = state.clock.advance(20, state.phase) {
            // Audacity shares its right-channel phase with each additional channel.
            state.gain = [angle, angle + PI].map(|phase| {
                let lfo = (1.0 + cos(phase)) / 2.0;
                let shaped = expm1(lfo * 4.0) / 53.598150033144236;
                1.0 - shaped / 255.0 * state.depth
            });
        }
        for (index, (&channel, history)) in channels.iter().zip(&mut state.channels).enumerate() {
            let sample = channel.add(frame);
            let dry = input(*sample);
            let gain = state.gain[usize::from(index != 0)];
            let mut wet = dry + history.feedback * state.feedback / 101.0;
            for delay in history.delay.iter_mut().take(state.stages as usize) {
                let previous = *delay;
                *delay = gain * previous + wet;
                wet = previous - gain * *delay;
            }
            history.feedback = wet;
            *sample = (state.output * (wet * state.wet + dry * dry_mix) / 255.0) as f32;
        }
    }
}

#[repr(C)]
pub struct WahwahSettings {
    frequency: f64, phase: f64, depth: f64, resonance: f64, offset: f64, output: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct WahwahSection {
    coefficients: Biquad,
    a0: f64,
}

#[repr(C)]
pub struct WahwahState {
    clock: Clock,
    phase: f64, depth: f64, resonance: f64, offset: f64, output: f64,
    sections: [WahwahSection; 2],
    channels: [History; CHANNELS],
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_wahwah(state: &mut WahwahState, rate: f64, settings: &WahwahSettings) {
    state.clock.retune(rate, settings.frequency);
    state.phase = settings.phase * PI / 180.0;
    state.depth = settings.depth / 100.0;
    state.resonance = settings.resonance;
    state.offset = settings.offset / 100.0;
    state.output = unsafe { exp(LN_10 * settings.output / 20.0) };
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_wahwah(state: &mut WahwahState) {
    state.clock.reset();
    state.channels.fill(History::default());
}

/// The caller provides disjoint channel buffers covering start + frames samples.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_wahwah(state: &mut WahwahState, channels: *const *mut f32,
    width: usize, start: usize, frames: usize) {
    let channels = core::slice::from_raw_parts(channels, width);
    for frame in start..start + frames {
        if let Some(angle) = state.clock.advance(30, state.phase) {
            state.sections = [angle, angle + PI].map(|phase| {
                let center = (1.0 + cos(phase)) / 2.0 * state.depth * (1.0 - state.offset) + state.offset;
                let omega = PI * exp((center - 1.0) * 6.0);
                let cosine = cos(omega);
                let alpha = sin(omega) / (2.0 * state.resonance);
                let outer = (1.0 - cosine) / 2.0;
                WahwahSection { coefficients: Biquad { b0: outer, b1: 1.0 - cosine, b2: outer,
                    a1: -2.0 * cosine, a2: 1.0 - alpha }, a0: 1.0 + alpha }
            });
        }
        for (index, (&channel, history)) in channels.iter().zip(&mut state.channels).enumerate() {
            let sample = channel.add(frame);
            let section = state.sections[usize::from(index != 0)];
            *sample = (history.process(input(*sample), section.coefficients, section.a0) * state.output) as f32;
        }
    }
}

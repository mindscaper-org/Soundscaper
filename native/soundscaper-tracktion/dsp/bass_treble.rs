/*
 * SPDX-License-Identifier: GPL-3.0-only
 *
 * Audacity 3.7.7's Bass and Treble shelving biquad, adapted from commit
 * 5ef610ed23260d6d648175735bb16b32536eb30b:
 * libraries/lib-builtin-effects/BassTrebleBase.cpp by Steve Daulton.
 */

use core::f64::consts::{LN_10, TAU};

extern "C" {
    fn exp(value: f64) -> f64;
    fn sin(angle: f64) -> f64;
    fn cos(angle: f64) -> f64;
    fn sqrt(value: f64) -> f64;
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Shelf {
    b0: f64, b1: f64, b2: f64,
    a0: f64, a1: f64, a2: f64,
}

impl Shelf {
    fn design(frequency: f64, gain_db: f64, rate: f64, high: bool) -> Self {
        if high && frequency > rate / 2.0 {
            return Self { b0: 1.0, b1: 0.0, b2: 0.0, a0: 1.0, a1: 0.0, a2: 0.0 };
        }
        let angle = TAU * frequency / rate;
        let amplitude = unsafe { exp(LN_10 * gain_db / 40.0) };
        let sum = amplitude + 1.0;
        let difference = amplitude - 1.0;
        let beta = unsafe { sqrt((amplitude * amplitude + 1.0) / f64::from(0.4f32) - difference * difference) * sin(angle) };
        let cosine = unsafe { cos(angle) };
        if high {
            Self {
                b0: amplitude * (sum + difference * cosine + beta),
                b1: -2.0 * amplitude * (difference + sum * cosine),
                b2: amplitude * (sum + difference * cosine - beta),
                a0: sum - difference * cosine + beta,
                a1: 2.0 * (difference - sum * cosine),
                a2: sum - difference * cosine - beta,
            }
        } else {
            Self {
                b0: amplitude * (sum - difference * cosine + beta),
                b1: 2.0 * amplitude * (difference - sum * cosine),
                b2: amplitude * (sum - difference * cosine - beta),
                a0: sum + difference * cosine + beta,
                a1: -2.0 * (difference + sum * cosine),
                a2: sum + difference * cosine - beta,
            }
        }
    }

    fn process(self, sample: f32, state: &mut [f32; 4]) -> f32 {
        let output = ((self.b0 * f64::from(sample) + self.b1 * f64::from(state[0])
            + self.b2 * f64::from(state[1]) - self.a1 * f64::from(state[2])
            - self.a2 * f64::from(state[3])) / self.a0) as f32;
        *state = [sample, state[0], output, state[2]];
        output
    }
}

#[repr(C)]
pub struct BassTrebleState {
    bass: Shelf,
    treble: Shelf,
    gain: f64,
    history: [[[f32; 4]; 2]; 32],
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_bass_treble(state: &mut BassTrebleState, rate: f64, bass: f64, treble: f64, volume: f64) {
    state.bass = Shelf::design(250.0, bass, rate, false);
    state.treble = Shelf::design(4000.0, treble, rate, true);
    state.gain = unsafe { exp(LN_10 * volume / 20.0) };
    soundscaper_tracktion_reset_bass_treble(state);
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_bass_treble(state: &mut BassTrebleState) {
    state.history.fill([[0.0; 4]; 2]);
}

/// Channel pointers describe disjoint planes with at least start + frames samples.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_bass_treble(
    state: &mut BassTrebleState, channels: *const *mut f32, width: usize, start: usize, frames: usize,
) {
    let channels = core::slice::from_raw_parts(channels, width);
    for (&channel, [bass, treble]) in channels.iter().zip(&mut state.history) {
        let plane = core::slice::from_raw_parts_mut(channel.add(start), frames);
        for sample in plane {
            let input = if sample.is_finite() { *sample } else { 0.0 };
            let low = state.bass.process(input, bass);
            *sample = (f64::from(state.treble.process(low, treble)) * state.gain) as f32;
        }
    }
}

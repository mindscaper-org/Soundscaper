// SPDX-License-Identifier: GPL-3.0-only
// Port of Soundscaper's audacity-effects/reverb-live-processor.ts and its delay and tone formulas.

use core::{f64::consts::TAU, slice};

extern "C" {
    fn exp(exponent: f64) -> f64;
    fn pow(base: f64, exponent: f64) -> f64;
}

const COMB_DELAYS: [usize; 8] = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_DELAYS: [usize; 4] = [556, 441, 341, 225];

#[repr(C)]
pub struct Settings {
    room_size: f64,
    pre_delay: f64,
    reverberance: f64,
    damping: f64,
    tone_low: f64,
    tone_high: f64,
    wet_gain_db: f64,
    dry_gain_db: f64,
    stereo_width: f64,
    wet_only: u32,
}

#[repr(C)]
pub struct Coefficients {
    feedback: f64,
    damping: f64,
    wet: f64,
    dry: f64,
    direct: f64,
    cross: f64,
    highpass_pole: f64,
    lowpass_pole: f64,
}

fn round_frames(frames: f64) -> usize {
    let whole = frames as usize;
    whole + usize::from(frames - whole as f64 >= 0.5)
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reverb_pre_delay(milliseconds: f64, rate: f64) -> usize {
    round_frames(milliseconds / 1000.0 * rate)
}

fn tone_pole(percent: f64, rate: f64) -> f64 {
    let frequency = 440.0 * unsafe { pow(2.0, (72.0 + percent / 100.0 * 48.0 - 69.0) / 12.0) };
    -unsafe { exp(-TAU * frequency / rate) }
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reverb_coefficients(output: &mut Coefficients, rate: f64, values: &Settings) {
    let reverberance = values.reverberance / 100.0;
    let width = values.stereo_width / 100.0 * 0.5;
    *output = Coefficients {
        feedback: (0.28 + values.room_size / 100.0 * 0.7) * (0.2 + reverberance * 0.78),
        damping: (values.damping / 100.0).min(0.98),
        wet: unsafe { pow(10.0, values.wet_gain_db / 20.0) } * reverberance,
        dry: if values.wet_only == 0 { unsafe { pow(10.0, values.dry_gain_db / 20.0) } } else { 0.0 },
        direct: 0.5 + width,
        cross: 0.5 - width,
        highpass_pole: tone_pole(-values.tone_low, rate),
        lowpass_pole: tone_pole(values.tone_high, rate),
    };
}

#[repr(C)]
struct Ring {
    offset: usize,
    length: usize,
    position: usize,
}

impl Ring {
    fn new(offset: &mut usize, length: usize) -> Self {
        let ring = Self { offset: *offset, length, position: 0 };
        *offset += length;
        ring
    }

    unsafe fn slot(&self, memory: *mut f32) -> *mut f32 {
        memory.add(self.offset + self.position)
    }

    unsafe fn read(&self, slot: *const f32, age: usize) -> f64 {
        if age >= self.length { f64::from(*slot) } else { 0.0 }
    }

    unsafe fn write(&mut self, slot: *mut f32, sample: f64) {
        *slot = sample as f32;
        self.position += 1;
        if self.position == self.length { self.position = 0; }
    }
}

#[repr(C)]
struct Comb {
    delay: Ring,
    lowpass: f64,
}

#[repr(C)]
pub struct Channel {
    combs: [Comb; 8],
    allpasses: [Ring; 4],
    pre_delay: Ring,
    highpass_input: f64,
    highpass_output: f64,
    lowpass_output: f64,
    age: usize,
}

/// Prepare one array of channel descriptors and return its required Float32 history length.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_reverb_layout(states: *mut Channel, channels: usize, rate: f64, values: &Settings) -> usize {
    let mut offset = 0;
    let scale = rate / 44_100.0;
    let pre_delay = soundscaper_tracktion_reverb_pre_delay(values.pre_delay, rate);
    for (index, channel) in slice::from_raw_parts_mut(states, channels).iter_mut().enumerate() {
        let mut comb_spread = index * 23;
        let combs = COMB_DELAYS.map(|base| {
            let length = round_frames((base + comb_spread) as f64 * scale).max(1);
            comb_spread += index * 3;
            Comb { delay: Ring::new(&mut offset, length), lowpass: 0.0 }
        });
        let mut allpass_spread = index * 17;
        let allpasses = ALLPASS_DELAYS.map(|base| {
            let length = round_frames((base + allpass_spread) as f64 * scale).max(1);
            allpass_spread += index * 2;
            Ring::new(&mut offset, length)
        });
        *channel = Channel { combs, allpasses, pre_delay: Ring::new(&mut offset, pre_delay),
            highpass_input: 0.0, highpass_output: 0.0, lowpass_output: 0.0, age: 0 };
    }
    offset
}

#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_reset_reverb(states: *mut Channel, channels: usize) {
    for state in slice::from_raw_parts_mut(states, channels) {
        for comb in &mut state.combs {
            comb.delay.position = 0;
            comb.lowpass = 0.0;
        }
        for delay in &mut state.allpasses { delay.position = 0; }
        state.pre_delay.position = 0;
        state.highpass_input = 0.0;
        state.highpass_output = 0.0;
        state.lowpass_output = 0.0;
        // Every delay is primed from the new run before it reads any old memory.
        state.age = 0;
    }
}

impl Channel {
    unsafe fn wet(&mut self, memory: *mut f32, coefficients: &Coefficients, dry: f64) -> f64 {
        let mut input = dry;
        if self.pre_delay.length != 0 {
            let slot = self.pre_delay.slot(memory);
            input = self.pre_delay.read(slot, self.age);
            self.pre_delay.write(slot, dry);
        }
        let mut sum = 0.0;
        for comb in &mut self.combs {
            let slot = comb.delay.slot(memory);
            let delayed = comb.delay.read(slot, self.age);
            let filter = delayed * (1.0 - coefficients.damping) + comb.lowpass * coefficients.damping;
            comb.delay.write(slot, input + filter * coefficients.feedback);
            comb.lowpass = filter;
            sum += delayed;
        }
        let mut wet = sum * 0.125;
        for delay in &mut self.allpasses {
            let slot = delay.slot(memory);
            let delayed = delay.read(slot, self.age);
            delay.write(slot, wet + delayed * 0.5);
            wet = delayed - wet;
        }

        let hp_gain = (1.0 - coefficients.highpass_pole) * 0.5;
        self.highpass_output = wet * hp_gain - self.highpass_input * hp_gain - self.highpass_output * coefficients.highpass_pole;
        self.highpass_input = wet;
        self.lowpass_output = self.highpass_output * (1.0 + coefficients.lowpass_pole) - self.lowpass_output * coefficients.lowpass_pole;
        self.age = self.age.saturating_add(1);
        // The previous processor stored each wet channel as Float32 before stereo mixing.
        f64::from(self.lowpass_output as f32)
    }
}

/// The host supplies one state per plane and the disjoint history from reverb_layout.
/// Each state owns separate rings. Only adjacent pairs share their wet output.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_reverb(
    states: *mut Channel, coefficients: &Coefficients, memory: *mut f32, planes: *const *mut f32,
    channels: usize, start: usize, frames: usize,
) {
    let states = slice::from_raw_parts_mut(states, channels);
    let planes = slice::from_raw_parts(planes, channels);
    for (pair, buffers) in states.chunks_mut(2).zip(planes.chunks(2)) {
        match (pair, buffers) {
            ([left, right], [left_pcm, right_pcm]) => {
                for frame in start..start + frames {
                    let left_sample = left_pcm.add(frame);
                    let right_sample = right_pcm.add(frame);
                    let (left_dry, right_dry) = (f64::from(*left_sample), f64::from(*right_sample));
                    let left_wet = left.wet(memory, coefficients, left_dry);
                    let right_wet = right.wet(memory, coefficients, right_dry);
                    *left_sample = mix(coefficients, left_dry, left_wet, right_wet);
                    *right_sample = mix(coefficients, right_dry, right_wet, left_wet);
                }
            }
            ([mono], [pcm]) => {
                for frame in start..start + frames {
                    let sample = pcm.add(frame);
                    let dry = f64::from(*sample);
                    let wet = mono.wet(memory, coefficients, dry);
                    *sample = mix(coefficients, dry, wet, wet);
                }
            }
            _ => {}
        }
    }
}

fn mix(coefficients: &Coefficients, dry: f64, direct: f64, cross: f64) -> f32 {
    (dry * coefficients.dry + (direct * coefficients.direct + cross * coefficients.cross) * coefficients.wet) as f32
}

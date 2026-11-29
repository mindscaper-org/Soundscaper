// SPDX-License-Identifier: AGPL-3.0-only

const MAX_CHANNELS: usize = 32;
const SHAPING_TAPS: [f64; 5] = [2.033, -2.165, 1.959, -1.590, 0.6149];

#[repr(C)]
pub struct Settings {
    hold: f64,
    wet: f64,
    smoothing: f64,
    bits: u32,
    dither: u32,
    interpolation: u32,
}

#[derive(Clone, Copy)]
#[repr(C)]
struct Channel {
    held: f64,
    previous: f64,
    earlier: f64,
    smooth: f64,
    dither_history: f64,
    errors: [f64; 5],
    random: u32,
}

impl Channel {
    fn new(index: usize) -> Self {
        let seed = 0x02f6_e2b1_u32.wrapping_mul(0x9e37_79b1)
            .wrapping_add((index as u32 + 1).wrapping_mul(0x85eb_ca6b));
        Self { held: 0.0, previous: 0.0, earlier: 0.0, smooth: 0.0, dither_history: 0.0,
            errors: [0.0; 5], random: if seed == 0 { 0x9e37_79b9 } else { seed } }
    }

    fn uniform(&mut self) -> f64 {
        self.random = self.random.wrapping_add(0x6d2b_79f5);
        let mut word = self.random;
        word = (word ^ (word >> 15)).wrapping_mul(1 | word);
        word = word.wrapping_add((word ^ (word >> 7)).wrapping_mul(61 | word)) ^ word;
        f64::from(word ^ (word >> 14)) / 4_294_967_296.0
    }

    fn quantize(&mut self, sample: f64, mode: u32, half_levels: f64) -> f64 {
        let first = self.uniform();
        let second = self.uniform();
        let mut shaped = sample.clamp(-1.0, 1.0) * half_levels;
        let noise = match mode {
            1 => first - 0.5,
            2 => first - second,
            3 => {
                let current = first - 0.5;
                let noise = current - self.dither_history;
                self.dither_history = current;
                noise
            }
            4 => {
                for (tap, error) in SHAPING_TAPS.iter().zip(self.errors) {
                    shaped += tap * error;
                }
                first - second
            }
            _ => 0.0,
        };
        let code = shaped + noise;
        let truncated = code as i32;
        let floor = truncated - i32::from(code < f64::from(truncated));
        let quantized = f64::from(floor).max(-half_levels).min(half_levels - 1.0) + 0.5;
        if mode == 4 {
            self.errors.copy_within(..4, 1);
            self.errors[0] = (shaped - quantized).clamp(-4.0, 4.0);
        }
        quantized / half_levels
    }

    fn capture(&mut self, sample: f64, mode: u32, half_levels: f64, first: bool) {
        self.earlier = self.previous;
        self.previous = self.held;
        self.held = self.quantize(sample, mode, half_levels);
        if first {
            self.previous = self.held;
            self.earlier = self.held;
            self.smooth = self.held;
        }
    }

    fn reconstruct(&mut self, mode: u32, position: f64, cubic: [f64; 4], smoothing: f64) -> f64 {
        match mode {
            1 => self.previous + (self.held - self.previous) * position,
            2 => {
                let incoming = (self.held - self.earlier) * 0.5;
                let outgoing = self.held - self.previous;
                cubic[0] * self.previous + cubic[1] * incoming + cubic[2] * self.held + cubic[3] * outgoing
            }
            3 => {
                self.smooth += (self.held - self.smooth) * smoothing;
                self.smooth
            }
            _ => self.held,
        }
    }
}

#[repr(C)]
pub struct State {
    channels: [Channel; MAX_CHANNELS],
    phase: f64,
    age: u32,
    primed: u32,
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_bitcrusher(state: &mut State) {
    *state = State { channels: core::array::from_fn(Channel::new), phase: 0.0, age: 0, primed: 0 };
}

/// Process disjoint, writable Tracktion channels from start through start + frames.
///
/// # Safety
/// Each channel pointer covers the entire block. Settings are already bounded by the host.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_process_bitcrusher(
    state: &mut State,
    settings: &Settings,
    channels: *const *mut f32,
    width: usize,
    start: usize,
    frames: usize,
) {
    let channels = core::slice::from_raw_parts(channels, width.min(MAX_CHANNELS));
    let increment = 1.0 / settings.hold;
    let boundary = 1.0 - f64::EPSILON * settings.hold;
    let half_levels = f64::from(1_u32 << (settings.bits - 1));
    for frame in start..start + frames {
        state.phase += increment;
        let first = state.primed == 0;
        let captured = first || state.phase >= boundary;
        if captured {
            state.primed = 1;
            state.phase = if first { 0.0 } else { (state.phase - 1.0).max(0.0) };
            state.age = 0;
        } else {
            state.age += 1;
        }
        let position = if settings.interpolation == 1 || settings.interpolation == 2 {
            ((f64::from(state.age) + 1.0) / settings.hold).min(1.0)
        } else { 0.0 };
        let cubic = if settings.interpolation == 2 {
            let square = position * position;
            let cube = square * position;
            [2.0 * cube - 3.0 * square + 1.0, cube - 2.0 * square + position,
                -2.0 * cube + 3.0 * square, cube - square]
        } else { [0.0; 4] };
        for (&channel, history) in channels.iter().zip(&mut state.channels) {
            let sample = channel.add(frame);
            let dry = if (*sample).is_finite() { f64::from(*sample) } else { 0.0 };
            if captured {
                history.capture(dry, settings.dither, half_levels, first);
            }
            let crushed = history.reconstruct(settings.interpolation, position, cubic, settings.smoothing);
            *sample = (dry + (crushed - dry) * settings.wet) as f32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_hold_boundary_survives_chunking_and_restart() {
        let mut state = State { channels: core::array::from_fn(Channel::new), phase: 0.0, age: 0, primed: 0 };
        let settings = Settings { hold: 10.0, wet: 1.0, smoothing: 0.0, bits: 2, dither: 0, interpolation: 0 };
        let input = [0.8, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -0.8, 0.0];
        let mut audio = input;
        let channels = [audio.as_mut_ptr()];
        unsafe {
            soundscaper_tracktion_process_bitcrusher(&mut state, &settings, channels.as_ptr(), 1, 0, 4);
            soundscaper_tracktion_process_bitcrusher(&mut state, &settings, channels.as_ptr(), 1, 4, 8);
        }
        assert_eq!(audio[..10], [0.75; 10]);
        assert_eq!(audio[10..], [-0.75; 2]);

        soundscaper_tracktion_reset_bitcrusher(&mut state);
        let mut restarted = input;
        unsafe { soundscaper_tracktion_process_bitcrusher(&mut state, &settings, [restarted.as_mut_ptr()].as_ptr(), 1, 0, 12); }
        assert_eq!(audio, restarted);
    }
}

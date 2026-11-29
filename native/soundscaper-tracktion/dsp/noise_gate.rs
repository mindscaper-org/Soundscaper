// SPDX-License-Identifier: AGPL-3.0-only

const MAX_CHANNELS: usize = 32;
const ATTACK_NORMALIZATION: f64 = 0.6321205588285577;

extern "C" {
    fn expm1(value: f64) -> f64;
}

#[repr(C)]
pub struct NoiseGateParameters {
    threshold: f64,
    floor: f64,
    release: f64,
    crossover: f64,
    crossover_smoothing: f64,
    attack_frames: u32,
    hold_frames: u32,
    lookahead_frames: u32,
    frequency_enabled: u32,
    linked: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Envelope {
    gain: f64,
    opening_gain: f64,
    opening: u32,
    hold: u32,
}

impl Envelope {
    fn advance(&mut self, settings: &NoiseGateParameters, peak: f64) {
        let triggered = peak >= settings.threshold;
        let target = if triggered || self.hold > 0 { 1.0 } else { settings.floor };
        self.hold = if triggered { settings.hold_frames + settings.lookahead_frames }
                    else { self.hold.saturating_sub(1) };
        if target > self.gain {
            if self.opening == 0 { self.opening_gain = self.gain; }
            self.opening += 1;
            let progress = f64::from(self.opening) / f64::from(settings.attack_frames);
            self.gain = if progress >= 1.0 { target } else {
                self.opening_gain + (target - self.opening_gain) * unsafe { -expm1(-progress) } / ATTACK_NORMALIZATION
            };
        } else {
            self.opening = 0;
            self.gain = target + settings.release * (self.gain - target);
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct CrossoverHistory {
    previous: f64,
    output: f64,
}

impl CrossoverHistory {
    fn low(&mut self, input: f64, coefficient: f64, feedback: f64) -> f64 {
        self.output = coefficient * (input + self.previous) + feedback * self.output;
        self.previous = input;
        self.output
    }
}

#[repr(C)]
pub struct NoiseGateState {
    envelopes: [Envelope; MAX_CHANNELS],
    crossovers: [[CrossoverHistory; 2]; MAX_CHANNELS],
    coefficient: f64,
    position: u32,
    written: u32,
    linked: u32,
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_noise_gate(state: &mut NoiseGateState, settings: &NoiseGateParameters) {
    *state = NoiseGateState {
        envelopes: [Envelope { gain: settings.floor, ..Envelope::default() }; MAX_CHANNELS],
        crossovers: [[CrossoverHistory::default(); 2]; MAX_CHANNELS],
        coefficient: settings.crossover,
        position: 0,
        written: 0,
        linked: settings.linked,
    };
}

fn update_link(state: &mut NoiseGateState, settings: &NoiseGateParameters, width: usize) {
    if state.linked == settings.linked { return; }
    let mut envelope = state.envelopes[0];
    if settings.linked != 0 {
        let mut hold = envelope.hold;
        for &candidate in state.envelopes.iter().take(width).skip(1) {
            if candidate.gain > envelope.gain { envelope = candidate; }
            hold = hold.max(candidate.hold);
        }
        envelope.hold = hold;
    }
    for channel in state.envelopes.iter_mut().take(width) { *channel = envelope; }
    state.linked = settings.linked;
}

fn sanitize(value: f32) -> f32 {
    if value.is_finite() { value } else { 0.0 }
}

/// The caller owns contiguous planar ring storage of width * lookahead_frames
/// and disjoint channel buffers covering start + frames samples.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_noise_gate(
    state: &mut NoiseGateState, settings: &NoiseGateParameters, history: *mut f32,
    channels: *const *mut f32, width: usize, start: usize, frames: usize,
) {
    let channels = core::slice::from_raw_parts(channels, width);
    let delay = settings.lookahead_frames as usize;
    update_link(state, settings, width);
    for frame in start..start + frames {
        if settings.linked != 0 {
            let peak = channels.iter().fold(0.0_f32, |peak, channel| peak.max(sanitize(*channel.add(frame)).abs()));
            state.envelopes[0].advance(settings, f64::from(peak));
        }
        state.coefficient += settings.crossover_smoothing * (settings.crossover - state.coefficient);
        let feedback = 1.0 - 2.0 * state.coefficient;
        let linked_gain = state.envelopes[0].gain;
        for (index, ((&channel, envelope), crossovers)) in channels.iter().zip(&mut state.envelopes).zip(&mut state.crossovers).enumerate() {
            let sample = channel.add(frame);
            let input = sanitize(*sample);
            let dry = if delay == 0 { input } else {
                let slot = history.add(index * delay + state.position as usize);
                let previous = if state.written < settings.lookahead_frames { 0.0 } else { *slot };
                *slot = input;
                previous
            };
            let gain = if settings.linked != 0 { linked_gain } else {
                envelope.advance(settings, f64::from(input.abs()));
                envelope.gain
            };
            let value = f64::from(dry);
            let mut low = value;
            for filter in crossovers { low = filter.low(low, state.coefficient, feedback); }
            *sample = if settings.floor == 1.0 || gain == 1.0 { dry } else if settings.frequency_enabled != 0 {
                (value + (value - low) * (gain - 1.0)) as f32
            } else { (value * gain) as f32 };
        }
        if delay != 0 {
            state.written = (state.written + 1).min(settings.lookahead_frames);
            state.position += 1;
            if state.position == settings.lookahead_frames { state.position = 0; }
        }
    }
}

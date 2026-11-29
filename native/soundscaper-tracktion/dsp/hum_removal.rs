// SPDX-License-Identifier: AGPL-3.0-only

use core::f64::consts::{PI, TAU};
use core::slice;
use super::filter::{filter_cascade, Coefficients, Delay};

extern "C" {
    fn cos(angle: f64) -> f64;
    fn pow(base: f64, exponent: f64) -> f64;
    fn tan(angle: f64) -> f64;
}

const HARMONICS: usize = 32;
const BANKS: usize = 3;
const NONE: usize = BANKS;
type History = [Delay; HARMONICS];

#[repr(C)]
#[derive(Clone, Copy, PartialEq)]
pub struct HumRemovalSettings {
    frequency: f64,
    harmonics: f64,
    bandwidth: f64,
    reduction: f64,
}

#[repr(C)]
struct NotchBank {
    coefficients: [Coefficients; HARMONICS],
    sections: usize,
}

impl NotchBank {
    fn prepare(&mut self, rate: f64, settings: &HumRemovalSettings) {
        self.sections = 0;
        if settings.reduction == 0.0 { return; }
        let alpha = unsafe { tan(PI * settings.bandwidth / rate) };
        let depth = unsafe { pow(10.0, -settings.reduction / 20.0) } * alpha;
        for (index, coefficients) in self.coefficients.iter_mut().take(settings.harmonics as usize).enumerate() {
            let frequency = settings.frequency * (index + 1) as f64;
            if frequency + settings.bandwidth / 2.0 >= rate / 2.0 { break; }
            let cosine = -2.0 * unsafe { cos(TAU * frequency / rate) };
            *coefficients = Coefficients::normalized(
                1.0 + depth, cosine, 1.0 - depth, 1.0 + alpha, cosine, 1.0 - alpha,
            );
            self.sections += 1;
        }
    }

    fn tick(&self, value: f64, history: &mut History) -> f64 {
        filter_cascade(value, &self.coefficients, history, self.sections)
    }
}

#[repr(C)]
pub struct HumRemovalState {
    banks: [NotchBank; BANKS],
    settings: HumRemovalSettings,
    rate: f64,
    active: usize,
    incoming: usize,
    queued: usize,
    fade_frame: usize,
    fade_frames: usize,
}

fn history_index(bank: usize, width: usize, channel: usize) -> usize { bank * width + channel }

fn clear_history(histories: &mut [History], bank: usize, width: usize) {
    for history in histories.iter_mut().skip(bank * width).take(width) { history.fill(Delay::default()); }
}

/// Tracktion provides `BANKS * width` disjoint channel histories for the life of the insert.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_prepare_hum_removal(
    state: &mut HumRemovalState, histories: *mut History, width: usize, rate: f64, settings: &HumRemovalSettings,
) {
    let histories = slice::from_raw_parts_mut(histories, BANKS * width);
    if state.fade_frames == 0 || state.rate != rate {
        state.rate = rate;
        state.fade_frames = (rate * 0.02 + 0.5) as usize;
        state.fade_frame = 0;
        state.active = 0;
        state.incoming = NONE;
        state.queued = NONE;
        state.banks[0].prepare(rate, settings);
        clear_history(histories, 0, width);
    } else if state.settings != *settings {
        let Some((slot, bank)) = state.banks.iter_mut().enumerate()
            .find(|(bank, _)| *bank != state.active && *bank != state.incoming) else { return; };
        bank.prepare(rate, settings);
        clear_history(histories, slot, width);
        if state.incoming == NONE { state.incoming = slot; }
        else { state.queued = slot; }
    }
    state.settings = *settings;
}

#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_reset_hum_removal(state: &mut HumRemovalState, histories: *mut History, width: usize) {
    if state.fade_frames == 0 { return; }
    if state.queued != NONE { state.active = state.queued; }
    else if state.incoming != NONE { state.active = state.incoming; }
    state.incoming = NONE;
    state.queued = NONE;
    state.fade_frame = 0;
    clear_history(slice::from_raw_parts_mut(histories, BANKS * width), state.active, width);
}

fn finite(sample: f32) -> f64 { if sample.is_finite() { f64::from(sample) } else { 0.0 } }

#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_hum_removal(
    state: &mut HumRemovalState, histories: *mut History, width: usize, channels: *const *mut f32,
    count: usize, start: usize, frames: usize,
) {
    let channels = slice::from_raw_parts(channels, count.min(width));
    let histories = slice::from_raw_parts_mut(histories, BANKS * width);
    let mut frame = start;
    let end = start + frames;
    while frame < end && state.incoming != NONE {
        let mix = (state.fade_frame + 1) as f64 / state.fade_frames as f64;
        let (active, incoming) = (state.active, state.incoming);
        // The bank indices are assigned from this array. Each bank owns `width`
        // histories and `channels` was limited to that width at the boundary.
        let from_bank = state.banks.get_unchecked(active);
        let to_bank = state.banks.get_unchecked(incoming);
        for (channel, plane) in channels.iter().enumerate() {
            let sample = (*plane).add(frame);
            let input = finite(*sample);
            let from = from_bank.tick(input, histories.get_unchecked_mut(history_index(active, width, channel)));
            let to = to_bank.tick(input, histories.get_unchecked_mut(history_index(incoming, width, channel)));
            *sample = (from + mix * (to - from)) as f32;
        }
        frame += 1;
        state.fade_frame += 1;
        if state.fade_frame == state.fade_frames {
            state.active = incoming;
            state.incoming = state.queued;
            state.queued = NONE;
            state.fade_frame = 0;
        }
    }
    let active = state.active;
    let bank = state.banks.get_unchecked(active);
    for (channel, plane) in channels.iter().enumerate() {
        let samples = slice::from_raw_parts_mut((*plane).add(frame), end - frame);
        let history = histories.get_unchecked_mut(history_index(active, width, channel));
        for sample in samples { *sample = bank.tick(finite(*sample), history) as f32; }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 8_000.0;
    const WIDTH: usize = 2;
    const FRAMES: usize = 400;

    struct Effect {
        state: HumRemovalState,
        histories: [History; BANKS * WIDTH],
    }

    impl Effect {
        fn new(params: HumRemovalSettings) -> Self {
            // The FFI state consists entirely of zero-initialisable numeric fields.
            let mut effect = Self { state: unsafe { core::mem::zeroed() }, histories: [[Delay::default(); HARMONICS]; BANKS * WIDTH] };
            effect.update(params);
            effect
        }

        fn update(&mut self, params: HumRemovalSettings) {
            unsafe { soundscaper_tracktion_prepare_hum_removal(&mut self.state, self.histories.as_mut_ptr(), WIDTH, RATE, &params); }
        }

        fn reset(&mut self) {
            unsafe { soundscaper_tracktion_reset_hum_removal(&mut self.state, self.histories.as_mut_ptr(), WIDTH); }
        }

        fn process(&mut self, input: [[f32; FRAMES]; WIDTH]) -> [[f32; FRAMES]; WIDTH] {
            let mut output = input;
            let planes = [output[0].as_mut_ptr(), output[1].as_mut_ptr()];
            for (start, frames) in [(0, 127), (127, 129), (256, FRAMES - 256)] {
                unsafe {
                    soundscaper_tracktion_hum_removal(&mut self.state, self.histories.as_mut_ptr(), WIDTH, planes.as_ptr(), WIDTH, start, frames);
                }
            }
            output
        }
    }

    #[test]
    fn crossfades_the_latest_queued_bank_once_and_resets_to_its_settings() {
        let start = HumRemovalSettings { frequency: 60.0, harmonics: 3.0, bandwidth: 4.0, reduction: 30.0 };
        let next = HumRemovalSettings { frequency: 50.0, ..start };
        let bypassed = HumRemovalSettings { reduction: 0.0, ..start };
        let tone = core::array::from_fn(|frame| (0.2 * (TAU * 60.0 * frame as f64 / RATE).sin()) as f32);
        let input = [tone, tone];
        let mut effect = Effect::new(start);
        let previous = Effect::new(start).process(input);
        let changed = Effect::new(next).process(input);
        effect.update(next);
        effect.update(HumRemovalSettings { harmonics: 32.0, ..next });
        effect.update(bypassed);
        let output = effect.process(input);
        let fade = (RATE * 0.02) as usize;
        assert_eq!(output[0], output[1]);
        for frame in 0..fade {
            let mix = (frame + 1) as f32 / fade as f32;
            let expected = previous[0][frame] + mix * (changed[0][frame] - previous[0][frame]);
            assert!((output[0][frame] - expected).abs() <= 3e-8);
        }
        assert_eq!(output[0][2 * fade..], tone[2 * fade..]);
        effect.update(start);
        effect.update(next);
        effect.reset();
        assert_eq!(effect.process(input), changed);
    }
}

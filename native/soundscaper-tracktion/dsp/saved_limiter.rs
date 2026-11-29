// SPDX-License-Identifier: AGPL-3.0-only

#[repr(C)]
pub struct Peak {
    level: f32,
    position: usize,
}

#[repr(C)]
#[derive(Default)]
struct PeakWindow {
    head: usize,
    size: usize,
    cursor: usize,
}

fn wrap(position: usize, length: usize) -> usize {
    if position >= length { position - length } else { position }
}

impl PeakWindow {
    /// The oldest sample leaves before the slot is reused. Drop any lower
    /// peak that expires before the new sample, keeping max at the head.
    unsafe fn push(&mut self, peaks: *mut Peak, capacity: usize, level: f32) -> f32 {
        if self.size > 0 && (*peaks.add(self.head)).position == self.cursor {
            self.head = wrap(self.head + 1, capacity);
            self.size -= 1;
        }
        while self.size > 0 {
            let tail = wrap(self.head + self.size - 1, capacity);
            if (*peaks.add(tail)).level > level { break; }
            self.size -= 1;
        }
        let tail = wrap(self.head + self.size, capacity);
        *peaks.add(tail) = Peak { level, position: self.cursor };
        self.size += 1;
        self.cursor = wrap(self.cursor + 1, capacity);
        (*peaks.add(self.head)).level
    }
}

#[repr(C)]
pub struct LimiterSettings {
    ceiling: f64,
    release: f64,
    delay: usize,
}

#[repr(C)]
pub struct Limiter {
    gain: f64,
    audio_cursor: usize,
    primed: usize,
    detector: PeakWindow,
}

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_reset_saved_limiter(state: &mut Limiter) {
    *state = Limiter { gain: 1.0, audio_cursor: 0, primed: 0, detector: PeakWindow::default() };
}

fn sample(value: f32) -> f32 {
    if value.is_finite() { value } else { 0.0 }
}

/// The caller provides disjoint programme planes, optional read-only detector
/// planes, width * delay audio history and delay + 1 peak entries for delay > 0.
/// The detector may alias the programme and always reads the input frame first.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_saved_limiter(
    state: &mut Limiter, settings: &LimiterSettings, history: *mut f32, peaks: *mut Peak,
    programme: *const *mut f32, width: usize, detector: *const *mut f32, detector_width: usize,
    start: usize, frames: usize,
) {
    let input = core::slice::from_raw_parts(programme, width);
    let key = core::slice::from_raw_parts(detector, detector_width);
    let delay = settings.delay;
    for frame in start..start + frames {
        let peak = key.iter().fold(0.0_f32, |level, channel| level.max(sample(*channel.add(frame)).abs()));
        let held = f64::from(if delay == 0 { peak } else { state.detector.push(peaks, delay + 1, peak) });
        let target = if held > settings.ceiling { settings.ceiling / held } else { 1.0 };
        state.gain = target.min(1.0 + settings.release * (state.gain - 1.0));
        for (index, channel) in input.iter().enumerate() {
            let out = channel.add(frame);
            let dry = sample(*out);
            let dry = if delay == 0 { dry } else {
                let slot = history.add(index * delay + state.audio_cursor);
                let value = if state.primed == delay { *slot } else { 0.0 };
                *slot = dry;
                value
            };
            let limited = f64::from(dry) * state.gain;
            *out = limited.min(settings.ceiling).max(-settings.ceiling) as f32;
        }
        if delay > 0 {
            state.audio_cursor = wrap(state.audio_cursor + 1, delay);
            state.primed = (state.primed + 1).min(delay);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Peak, PeakWindow};

    #[test]
    fn peak_window_matches_a_direct_scan_across_ties_and_wraps() {
        let samples: Vec<_> = (0..1000).map(|index| ((index * 173) % 181 / 7) as f32).collect();
        for capacity in [1, 2, 19, 113] {
            let mut memory: Vec<_> = (0..capacity).map(|_| Peak { level: 0.0, position: 0 }).collect();
            let mut window = PeakWindow::default();
            for (index, &sample) in samples.iter().enumerate() {
                let observed = unsafe { window.push(memory.as_mut_ptr(), capacity, sample) };
                let expected = samples[(index + 1).saturating_sub(capacity)..=index].iter().copied().fold(0.0_f32, f32::max);
                assert_eq!(observed, expected);
            }
        }
    }
}

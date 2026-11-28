// SPDX-License-Identifier: AGPL-3.0-only

#![cfg_attr(not(test), no_std)]

#[repr(C)]
pub struct GateParameters {
    threshold: f64,
    closed_gain: f64,
    attack: f64,
    release: f64,
    hold_frames: u32,
}

#[repr(C)]
pub struct GateState {
    envelope: f64,
    hold_remaining: u32,
}

impl GateState {
    fn advance(&mut self, params: &GateParameters, peak: f64) -> f64 {
        let triggered = peak >= params.threshold;
        self.hold_remaining = if triggered {
            params.hold_frames
        } else {
            self.hold_remaining.saturating_sub(1)
        };
        let target = if triggered || self.hold_remaining > 0 { 1.0 } else { params.closed_gain };
        let coefficient = if target > self.envelope { params.attack } else { params.release };
        self.envelope = target + coefficient * (self.envelope - target);
        self.envelope
    }
}

/// Process a Tracktion device or render block in place.
///
/// # Safety
/// Each non-null channel must cover `frames` samples. The left programme channel
/// is always present. Detector channels may alias their programme channels.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_process_gate(
    state: &mut GateState,
    params: &GateParameters,
    left: *mut f32,
    right: *mut f32,
    detector_left: *const f32,
    detector_right: *const f32,
    frames: usize,
) {
    for frame in 0..frames {
        let a = if detector_left.is_null() { 0.0 } else { (*detector_left.add(frame)).abs() };
        let b = if detector_right.is_null() { 0.0 } else { (*detector_right.add(frame)).abs() };
        let gain = state.advance(params, a.max(b) as f64);
        let sample = left.add(frame);
        *sample = (*sample as f64 * gain) as f32;
        if !right.is_null() {
            let sample = right.add(frame);
            *sample = (*sample as f64 * gain) as f32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_blocks_preserve_attack_hold_release_and_stereo_detector_peak() {
        let params = GateParameters { threshold: 0.5, closed_gain: 0.125, attack: 0.5, release: 0.5, hold_frames: 2 };
        let mut state = GateState { envelope: 0.125, hold_remaining: 0 };
        let mut left = [1.0; 5];
        let mut right = [-0.5; 5];
        let detector = [0.0, -0.75, 0.0, 0.0, 0.0];
        unsafe {
            soundscaper_tracktion_process_gate(&mut state, &params, left.as_mut_ptr(), right.as_mut_ptr(), core::ptr::null(), detector.as_ptr(), 2);
            soundscaper_tracktion_process_gate(&mut state, &params, left.as_mut_ptr().add(2), right.as_mut_ptr().add(2), core::ptr::null(), detector.as_ptr().add(2), 3);
        }
        assert_eq!(left, [0.125, 0.5625, 0.78125, 0.453125, 0.2890625]);
        assert_eq!(right, left.map(|gain| -0.5 * gain));
    }

    #[test]
    fn absent_detector_buffers_are_silent_and_self_detection_can_alias_programme() {
        let params = GateParameters { threshold: 0.5, closed_gain: 0.25, attack: 0.0, release: 0.0, hold_frames: 0 };
        let mut state = GateState { envelope: 0.25, hold_remaining: 0 };
        let mut audio = [1.0, -1.0, 0.125];
        let left = audio.as_mut_ptr();
        let missing = core::ptr::null();
        unsafe {
            soundscaper_tracktion_process_gate(&mut state, &params, left, core::ptr::null_mut(), missing, missing, 1);
            soundscaper_tracktion_process_gate(&mut state, &params, left.add(1), core::ptr::null_mut(), left.add(1), missing, 2);
        }
        assert_eq!(audio, [0.25, -1.0, 0.03125]);
    }
}

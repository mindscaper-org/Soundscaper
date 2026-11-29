// SPDX-License-Identifier: AGPL-3.0-only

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
/// Programme channels are disjoint and every channel covers `start + frames`
/// samples. Detector channels may alias programme channels for self detection.
/// A zero detector count selects a silent external detector.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_process_gate(
    state: &mut GateState,
    params: &GateParameters,
    programme: *const *mut f32,
    programme_channels: usize,
    detector: *const *mut f32,
    detector_channels: usize,
    start: usize,
    frames: usize,
) {
    let programme = core::slice::from_raw_parts(programme, programme_channels);
    let detector = if detector_channels == 0 { &[] } else { core::slice::from_raw_parts(detector, detector_channels) };
    for frame in start..start + frames {
        let mut peak = 0.0_f32;
        for &channel in detector {
            peak = peak.max((*channel.add(frame)).abs());
        }
        let gain = state.advance(params, f64::from(peak));
        for &channel in programme {
            let sample = channel.add(frame);
            *sample = (*sample as f64 * gain) as f32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_blocks_preserve_attack_hold_release_and_rear_detector_peak() {
        let params = GateParameters { threshold: 0.5, closed_gain: 0.125, attack: 0.5, release: 0.5, hold_frames: 2 };
        let mut state = GateState { envelope: 0.125, hold_remaining: 0 };
        let mut left = [1.0; 5];
        let mut right = [-0.5; 5];
        let mut silent = [0.0; 5];
        let mut rear = [0.0, -0.75, 0.0, 0.0, 0.0];
        let mut programme = [[1.0; 5]; 6];
        let mut planes = programme.each_mut().map(|plane| plane.as_mut_ptr());
        planes[0] = left.as_mut_ptr();
        planes[1] = right.as_mut_ptr();
        let mut detector = [silent.as_mut_ptr(); 6];
        detector[5] = rear.as_mut_ptr();
        unsafe {
            soundscaper_tracktion_process_gate(&mut state, &params, planes.as_ptr(), planes.len(), detector.as_ptr(), detector.len(), 0, 2);
            soundscaper_tracktion_process_gate(&mut state, &params, planes.as_ptr(), planes.len(), detector.as_ptr(), detector.len(), 2, 3);
        }
        assert_eq!(left, [0.125, 0.5625, 0.78125, 0.453125, 0.2890625]);
        assert_eq!(right, left.map(|gain| -0.5 * gain));
        assert_eq!(programme[5], left);
    }

    #[test]
    fn absent_detector_buffers_are_silent_and_self_detection_can_alias_programme() {
        let params = GateParameters { threshold: 0.5, closed_gain: 0.25, attack: 0.0, release: 0.0, hold_frames: 0 };
        let mut state = GateState { envelope: 0.25, hold_remaining: 0 };
        let mut audio = [1.0, -1.0, 0.125];
        let channels = [audio.as_mut_ptr()];
        unsafe {
            soundscaper_tracktion_process_gate(&mut state, &params, channels.as_ptr(), 1, core::ptr::null(), 0, 0, 1);
            soundscaper_tracktion_process_gate(&mut state, &params, channels.as_ptr(), 1, channels.as_ptr(), 1, 1, 2);
        }
        assert_eq!(audio, [0.25, -1.0, 0.03125]);
    }
}

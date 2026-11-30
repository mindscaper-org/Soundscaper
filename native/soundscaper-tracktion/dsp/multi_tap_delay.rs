// SPDX-License-Identifier: AGPL-3.0-only

use core::slice;

const MAX_ECHOES: usize = 30;

extern "C" { fn pow(base: f64, exponent: f64) -> f64; }

#[repr(C)]
pub struct DelaySettings {
    time: f64,
    echo_gain: f64,
    pitch_shift: f64,
    mix: f64,
    echoes: usize,
    delay_type: usize,
}

#[repr(C)]
pub struct DelayTaps {
    offsets: [usize; MAX_ECHOES],
    gains: [f64; MAX_ECHOES],
    count: usize,
    latency: usize,
    mix: f64,
}

#[repr(C)]
pub struct DelayHistory { head: usize, written: usize }

#[no_mangle]
pub extern "C" fn soundscaper_tracktion_prepare_delay_taps(taps: &mut DelayTaps, rate: f64,
    settings: &DelaySettings, stage_latency: usize) {
    let count = settings.echoes.clamp(1, MAX_ECHOES);
    let mut delay = 0.0;
    for (index, (offset, gain)) in taps.offsets.iter_mut().zip(&mut taps.gains).take(count).enumerate() {
        let interval = match settings.delay_type {
            1 => (count - index) as f64 / count as f64,
            2 => (index + 1) as f64 / count as f64,
            _ => 1.0,
        };
        delay += settings.time * rate * interval;
        *offset = (delay + 0.5) as usize + stage_latency * (count - index - 1);
        *gain = unsafe { pow(10.0, settings.echo_gain * (index + 1) as f64 / 20.0) };
    }
    taps.count = count;
    taps.latency = stage_latency * count;
    taps.mix = settings.mix;
}

impl DelayHistory {
    fn position(&self, length: usize, offset: usize) -> usize {
        if offset <= self.head { self.head - offset } else { length + self.head - offset }
    }

    fn step(&mut self, length: usize) {
        self.head += 1;
        if self.head == length { self.head = 0; }
        self.written = (self.written + 1).min(length - 1);
    }
}

/// A pitch stage, if present, supplies the contiguous PCM for one additional echo.
/// Tracktion owns the fixed-size history, and the same logical read clock serves every channel.
#[no_mangle]
pub unsafe extern "C" fn soundscaper_tracktion_delay_taps(history: &mut DelayHistory, taps: &DelayTaps,
    rings: *mut f32, ring_length: usize, planes: *const *mut f32, width: usize,
    pitched_planes: *const f32, pitch_stride: usize, start: usize, frames: usize) {
    if width == 0 || ring_length == 0 { return; }
    let planes = unsafe { slice::from_raw_parts(planes, width) };
    let pitched = !pitched_planes.is_null();
    let mut read_slots = [0; MAX_ECHOES];
    let gains = taps.gains.iter().take(taps.count);
    for frame in 0..frames {
        let dry_index = history.position(ring_length, taps.latency);
        for (slot, &offset) in read_slots.iter_mut().zip(&taps.offsets).take(taps.count) {
            *slot = history.position(ring_length, offset);
        }
        for (channel, &plane) in planes.iter().enumerate() {
            let dry = unsafe { rings.add(channel * ring_length) };
            let output = unsafe { &mut *plane.add(start + frame) };
            let input = if output.is_finite() { *output } else { 0.0 };
            unsafe { *dry.add(history.head) = input; }
            let mut echo_sum = 0.0;
            if taps.mix != 0.0 {
                for (echo, ((&slot, &offset), &gain)) in read_slots.iter().zip(&taps.offsets).zip(gains.clone()).enumerate() {
                    let ring = if pitched {
                        let plane = echo * width + channel;
                        let ring = unsafe { rings.add((width + plane) * ring_length) };
                        unsafe { *ring.add(history.head) = *pitched_planes.add(plane * pitch_stride + frame); }
                        ring
                    } else { dry };
                    if offset <= history.written { echo_sum += f64::from(unsafe { *ring.add(slot) }) * gain; }
                }
            }
            let dry_sample = if taps.latency <= history.written { f64::from(unsafe { *dry.add(dry_index) }) } else { 0.0 };
            *output = (dry_sample + taps.mix * echo_sum) as f32;
        }
        history.step(ring_length);
    }
}

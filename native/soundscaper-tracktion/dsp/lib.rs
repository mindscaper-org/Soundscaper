// SPDX-License-Identifier: AGPL-3.0-only

#![cfg_attr(not(test), no_std)]

mod audacity_distortion;
mod audacity_dynamics;
mod audacity_modulation;
mod audacity_reverb;
mod auto_duck;
mod band_dynamics;
mod bass_treble;
mod bitcrusher;
mod classic_filter;
mod click_removal;
mod curve;
mod dynamics_lookahead;
mod dynamics_true_peak;
mod fade;
mod fader;
mod filter;
mod fir_equalizer;
mod gate;
mod graphic_eq_curve;
mod hum_removal;
mod multi_tap_delay;
mod noise_gate;
mod noise_reduction;
mod pitch_correction;
#[cfg(not(target_arch = "wasm32"))]
mod playback_effect;
mod room_response;
mod saved_compressor;
mod saved_limiter;
mod spectral_fft;
mod tremolo;
mod upsample;
mod vocoder;
mod warp;
mod wave_reverse;

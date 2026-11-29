// SPDX-License-Identifier: AGPL-3.0-only

#![cfg_attr(not(test), no_std)]

mod audacity_distortion;
mod audacity_modulation;
mod band_dynamics;
mod bass_treble;
mod bitcrusher;
mod classic_filter;
mod curve;
mod fade;
mod fader;
mod filter;
mod gate;
mod noise_gate;
#[cfg(not(target_arch = "wasm32"))]
mod playback_effect;
mod tremolo;
mod upsample;
mod warp;

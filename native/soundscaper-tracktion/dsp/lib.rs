// SPDX-License-Identifier: AGPL-3.0-only

#![cfg_attr(not(test), no_std)]

mod bitcrusher;
mod curve;
mod fade;
mod fader;
mod filter;
mod gate;
#[cfg(not(target_arch = "wasm32"))]
mod playback_effect;
mod tremolo;
mod upsample;
mod warp;

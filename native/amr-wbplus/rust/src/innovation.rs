// SPDX-License-Identifier: AGPL-3.0-only

//! ACELP innovation pulses, from TS 26.290 §5.3.4.5 and TS 26.190 §5.8.2.

use crate::{core::Bits, synthesis::SUBFRAME_SAMPLES};

/// Reconstructs the unshaped innovation for 20-, 28-, 36-, 44- and 52-bit
/// subframes. Successive pulses at the same position add in the output.
pub fn decode(bits: Bits<'_>) -> Option<[i8; SUBFRAME_SAMPLES]> {
    let track_widths = match bits.len() {
        20 => [5; 4],
        28 => [9, 5, 9, 5],
        36 => [9; 4],
        44 => [13, 13, 9, 9],
        52 => [13; 4],
        _ => return None,
    };
    let mut excitation = [0; SUBFRAME_SAMPLES];
    let mut offset = 0;
    for (track, width) in track_widths.into_iter().enumerate() {
        let index = bits.read(offset, width)?;
        let mut add = |position, negative| {
            excitation[4 * position + track] += if negative { -1 } else { 1 };
        };
        match width {
            5 => single(index, &mut add),
            9 => pair(index, 4, 0, &mut add),
            13 => {
                single(index >> 8, &mut add);
                let half_start = usize::from(index & 0x80 != 0) * 8;
                pair(index & 0x7f, 3, half_start, &mut add);
            }
            _ => unreachable!("invalid track width"),
        }
        offset += width;
    }
    Some(excitation)
}

fn single(index: u16, add: &mut impl FnMut(usize, bool)) {
    add(usize::from(index & 0xf), index & 0x10 != 0);
}

fn pair(index: u16, width: usize, start: usize, add: &mut impl FnMut(usize, bool)) {
    let mask = (1 << width) - 1;
    let first = usize::from((index >> width) & mask);
    let second = usize::from(index & mask);
    let negative = (index >> (2 * width)) != 0;
    add(start + first, negative);
    add(start + second, negative ^ (first > second));
}

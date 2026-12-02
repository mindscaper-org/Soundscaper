// SPDX-License-Identifier: AGPL-3.0-only

use scape_amr_wbplus::{
    bitstream::{Layout, UnitReader},
    core::{self, Block},
    innovation::decode,
};

fn excitation(mode: u8, fields: [(u16, usize); 4]) -> [i8; 64] {
    let packet_size = [26, 30, 34, 38, 42][usize::from(mode - 16)];
    let mut storage = vec![0; 2 + 4 * packet_size];
    storage[..2].copy_from_slice(&[mode, 8]);
    let mut offset = 16 + 60;
    for (value, width) in fields {
        for bit in (0..width).rev() {
            storage[offset / 8] |= (((value >> bit) & 1) as u8) << (7 - offset % 8);
            offset += 1;
        }
    }
    let unit = UnitReader::new(storage.as_slice(), Layout::Storage)
        .read_unit()
        .unwrap()
        .unwrap();
    let blocks = core::parse(&unit).unwrap().unwrap();
    let Block::Acelp(first) = &blocks[0] else {
        panic!("expected ACELP")
    };
    decode(first.subframes[0].innovation).unwrap()
}

fn pulses(vector: [i8; 64]) -> Vec<(usize, i8)> {
    vector
        .into_iter()
        .enumerate()
        .filter(|(_, value)| *value != 0)
        .collect()
}

#[test]
fn decodes_signs_and_interleaved_positions() {
    assert_eq!(
        pulses(excitation(16, [(0, 5), (17, 5), (15, 5), (24, 5)])),
        [(0, 1), (5, -1), (35, -1), (62, 1)]
    );
}

#[test]
fn decodes_the_mixed_track_layout_and_adds_coincident_pulses() {
    // Two pulses are encoded on tracks 0 and 2. Ordering encodes the second sign.
    let mixed = [(0x031, 9), (0x10, 5), (0x144, 9), (0x0f, 5)];
    assert_eq!(
        pulses(excitation(17, mixed)),
        [(1, -1), (4, -1), (12, 1), (18, -2), (63, 1)]
    );
    assert_eq!(
        pulses(excitation(18, [(0, 9); 4])),
        [(0, 2), (1, 2), (2, 2), (3, 2)]
    );
}

#[test]
fn decodes_three_pulses_in_either_half_or_across_both_halves() {
    let across_halves = 0x01d9; // Two in the upper half, one in the lower half.
    let fields = [(across_halves, 13), (0, 13), (0, 9), (0, 9)];
    assert_eq!(
        pulses(excitation(19, fields)),
        [(1, 3), (2, 2), (3, 2), (4, 1), (36, 1), (44, -1)]
    );
    assert_eq!(
        pulses(excitation(20, [(0, 13); 4])),
        [(0, 3), (1, 3), (2, 3), (3, 3)]
    );
}

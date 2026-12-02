// SPDX-License-Identifier: AGPL-3.0-only

use scape_amr_wbplus::{
    bitstream::{Layout, UnitReader},
    core::{self, Block, Error},
    spectrum::FrameLength,
};

fn storage(tracks: [[u8; 26]; 4]) -> Vec<u8> {
    let mut bytes = vec![16, 8];
    bytes.extend(tracks.into_iter().flatten());
    bytes
}

#[test]
fn parses_acelp_and_a_512_sample_tcx_block_in_one_superframe() {
    // Core type map [0, 1, 2, 2] with fields from TS 26.290 Tables 14–16.
    let mut tracks = [[0; 26]; 4];
    tracks[0][24..].copy_from_slice(&0xa345u16.to_be_bytes());
    tracks[1][0] = 0x40;
    tracks[2][0] = 0x80;
    tracks[2][2] = 0x37;
    tracks[2][3] = 0xf0;
    tracks[3][0] = 0xa8;
    tracks[3][24..].copy_from_slice(&0x39e4u16.to_be_bytes());

    let bytes = storage(tracks);
    let mut reader = UnitReader::new(bytes.as_slice(), Layout::Storage);
    let unit = reader.read_unit().unwrap().unwrap();
    let blocks = core::parse(&unit).unwrap().unwrap();
    assert_eq!(blocks.len(), 3);
    let Block::Acelp(acelp) = &blocks[0] else {
        panic!("expected ACELP")
    };
    assert_eq!(acelp.high_band.isp_index, 326);
    assert_eq!(acelp.high_band.gain_index, 69);
    assert!(
        acelp
            .subframes
            .iter()
            .all(|subframe| subframe.innovation.len() == 20)
    );

    let Block::Tcx(short) = &blocks[1] else {
        panic!("expected TCX256")
    };
    assert_eq!(short.length, FrameLength::Tcx256);
    assert_eq!(short.vectors().next().unwrap().len(), 134);

    let Block::Tcx(pair) = &blocks[2] else {
        panic!("expected TCX512")
    };
    assert_eq!(pair.length, FrameLength::Tcx512);
    assert_eq!(pair.noise_factor, 6);
    assert_eq!(pair.global_gain, 127);
    assert_eq!(pair.isp_indices[2], 40);
    assert_eq!(
        pair.vectors().map(|bits| bits.len()).collect::<Vec<_>>(),
        [164, 154]
    );
    assert_eq!(pair.high_band.corrections(), [0, 3, 2, 1, 3, 2, 1, 0]);
}

#[test]
fn rejoins_the_high_band_corrections_in_a_1024_sample_tcx_block() {
    let mut tracks = [[0; 26]; 4];
    for packet in &mut tracks {
        packet[0] = 0xc0;
    }
    tracks[1][24..].copy_from_slice(&0xffffu16.to_be_bytes());
    tracks[3][24..].copy_from_slice(&0xaaffu16.to_be_bytes());

    let bytes = storage(tracks);
    let mut reader = UnitReader::new(bytes.as_slice(), Layout::Storage);
    let unit = reader.read_unit().unwrap().unwrap();
    let blocks = core::parse(&unit).unwrap().unwrap();
    let [Block::Tcx(block)] = blocks.as_slice() else {
        panic!("expected TCX1024")
    };
    assert_eq!(block.length, FrameLength::Tcx1024);
    assert_eq!(
        block.vectors().map(|bits| bits.len()).collect::<Vec<_>>(),
        [167, 178, 175, 175]
    );
    assert_eq!(
        block.high_band.corrections(),
        [7, 6, 7, 6, 7, 6, 7, 6, 1, 1, 1, 1, 1, 1, 1, 1]
    );
}

#[test]
fn rejects_impossible_core_mode_transitions() {
    let mut tracks = [[0; 26]; 4];
    tracks[1][0] = 0x80;
    tracks[2][0] = 0x80;
    assert!(matches!(
        parse_tracks(tracks),
        Err(Error::InvalidModeSequence([0, 2, 2, 0]))
    ));
    tracks[0][0] = 0xc0;
    assert!(matches!(
        parse_tracks(tracks),
        Err(Error::InvalidModeSequence([3, 2, 2, 0]))
    ));
}

fn parse_tracks(tracks: [[u8; 26]; 4]) -> Result<(), Error> {
    let bytes = storage(tracks);
    let mut reader = UnitReader::new(bytes.as_slice(), Layout::Storage);
    let unit = reader.read_unit().unwrap().unwrap();
    core::parse(&unit).map(|_| ())
}

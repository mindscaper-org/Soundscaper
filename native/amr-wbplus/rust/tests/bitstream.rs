// SPDX-License-Identifier: AGPL-3.0-only

use scape_amr_wbplus::bitstream::{self, FrameMode, Layout};

#[test]
fn transport_and_storage_round_trip_the_standard_stereo_superframe() {
    // TS 26.290 Tables 26–27 use FT 26, ISF 8 and 35 payload octets per frame.
    let mut transport = Vec::new();
    let mut storage = vec![26, 8];
    for index in 0..4 {
        let payload = vec![0x11 * index; 35];
        transport.extend([26, (index << 6) | 8]);
        transport.extend(&payload);
        storage.extend(&payload);
    }
    let mut packed = Vec::new();
    let info = bitstream::convert(
        transport.as_slice(),
        Layout::Transport,
        &mut packed,
        Layout::Storage,
    )
    .unwrap();
    assert_eq!(packed, storage);
    assert_eq!(info.transport_frames, 4);
    assert_eq!(info.duration_ticks, 3_600_000);
    assert_eq!(info.channels(), Some(2));

    let mut unpacked = Vec::new();
    bitstream::convert(
        storage.as_slice(),
        Layout::Storage,
        &mut unpacked,
        Layout::Transport,
    )
    .unwrap();
    assert_eq!(unpacked, transport);
}

#[test]
fn validates_transport_headers_and_superframes_before_writing() {
    for case in [&[0x90, 8][..], &[16, 0x28], &[16, 0], &[16, 14], &[48, 8]] {
        assert!(bitstream::inspect(case, Layout::Transport).is_err());
    }
    let mut truncated = vec![16, 8];
    truncated.extend([0; 25]);
    assert!(bitstream::inspect(truncated.as_slice(), Layout::Transport).is_err());

    let mut changed_clock = Vec::new();
    for index in 0..4 {
        changed_clock.extend([16, (index << 6) | (8 + u8::from(index == 2))]);
        changed_clock.extend([0; 26]);
    }
    let mut output = Vec::new();
    assert!(
        bitstream::convert(
            changed_clock.as_slice(),
            Layout::Transport,
            &mut output,
            Layout::Storage
        )
        .is_err()
    );
    assert!(output.is_empty());

    changed_clock[57] = 8; // Second packet incorrectly repeats transport frame index 0.
    assert!(bitstream::inspect(changed_clock.as_slice(), Layout::Transport).is_err());
}

#[test]
fn validates_all_normal_mode_lengths_and_preserves_exact_frame_time() {
    let octets = [
        26, 30, 34, 38, 42, 48, 52, 60, 31, 32, 35, 36, 38, 40, 41, 43, 45, 46, 48, 50, 51, 53, 56,
        58, 60, 64, 65, 67, 72, 74, 75, 80,
    ];
    for (offset, expected) in octets.into_iter().enumerate() {
        let mode = FrameMode::try_from(16 + offset as u8).unwrap();
        assert_eq!(mode.payload_octets(), expected);
        assert_eq!(mode.channels(), Some(if offset < 8 { 1 } else { 2 }));
    }
    let mut file = vec![16, 2];
    file.extend([0; 104]);
    let stats = bitstream::inspect(file.as_slice(), Layout::Storage).unwrap();
    assert_eq!(stats.transport_frames, 4);
    assert_eq!(stats.duration_ticks, 6_400_000);
}

#[test]
fn preserves_legacy_frames_and_uses_the_declared_clock_for_no_data() {
    let mut storage = vec![0, 0];
    storage.extend([0x33; 17]);
    storage.extend([15, 13]);
    let mut transport = Vec::new();
    let stats = bitstream::convert(
        storage.as_slice(),
        Layout::Storage,
        &mut transport,
        Layout::Transport,
    )
    .unwrap();
    assert_eq!(&transport[19..], &[15, 0x4d]);
    assert_eq!(stats.transport_frames, 2);
    assert_eq!(stats.duration_ticks, 1_500_000);
}

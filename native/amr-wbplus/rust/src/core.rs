// SPDX-License-Identifier: AGPL-3.0-only

//! Low-band and bandwidth-extension parameters from 3GPP TS 26.290 Tables 14–17.

use std::fmt;

use crate::{bitstream::Unit, spectrum::FrameLength};

const ISP_WIDTHS: [usize; 7] = [8, 8, 6, 7, 7, 5, 5];
const HIGH_BAND_BITS: usize = 16;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    InvalidModeSequence([u8; 4]),
}

impl fmt::Display for Error {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidModeSequence(modes) => {
                write!(out, "invalid AMR-WB+ core mode sequence {modes:?}")
            }
        }
    }
}

impl std::error::Error for Error {}

#[derive(Clone, Copy, Debug)]
pub struct Bits<'a> {
    bytes: &'a [u8],
    start: usize,
    length: usize,
}

impl<'a> Bits<'a> {
    fn new(bytes: &'a [u8], start: usize, length: usize) -> Self {
        Self {
            bytes,
            start,
            length,
        }
    }

    pub fn len(self) -> usize {
        self.length
    }

    pub fn is_empty(self) -> bool {
        self.length == 0
    }

    pub fn read(self, offset: usize, width: usize) -> Option<u16> {
        if width > 16 || offset.checked_add(width)? > self.length {
            return None;
        }
        Some(read_bits(self.bytes, self.start + offset, width))
    }
}

fn read_bits(bytes: &[u8], start: usize, width: usize) -> u16 {
    (start..start + width).fold(0, |value, bit| {
        (value << 1) | u16::from((bytes[bit / 8] >> (7 - bit % 8)) & 1)
    })
}

struct Packet<'a> {
    bytes: &'a [u8],
    low_end: usize,
}

impl<'a> Packet<'a> {
    fn read(&self, offset: usize, width: usize) -> u16 {
        read_bits(self.bytes, offset, width)
    }

    fn vectors(&self, start: usize) -> Bits<'a> {
        Bits::new(self.bytes, start, self.low_end - start)
    }

    fn isp_indices(&self, offset: usize, widths: &[usize], indices: &mut [u8]) {
        let mut start = offset;
        for (&width, index) in widths.iter().zip(indices) {
            *index = self.read(start, width) as u8;
            start += width;
        }
    }

    fn high_band(&self) -> HighBand {
        HighBand {
            isp_index: self.read(self.low_end, 9),
            gain_index: self.read(self.low_end + 9, 7) as u8,
            corrections: [0; 16],
            correction_count: 0,
        }
    }

    fn correction(&self, index: usize, width: usize) -> u8 {
        self.read(self.low_end + index * width, width) as u8
    }
}

#[derive(Debug)]
pub enum Block<'a> {
    Acelp(Acelp<'a>),
    Tcx(Tcx<'a>),
}

#[derive(Debug)]
pub struct HighBand {
    pub isp_index: u16,
    pub gain_index: u8,
    corrections: [u8; 16],
    correction_count: usize,
}

impl HighBand {
    pub fn corrections(&self) -> &[u8] {
        &self.corrections[..self.correction_count]
    }
}

#[derive(Debug)]
pub struct Subframe<'a> {
    pub pitch_index: u16,
    pub pitch_filter: bool,
    pub innovation: Bits<'a>,
    pub gain_index: u8,
}

#[derive(Debug)]
pub struct Acelp<'a> {
    pub isp_indices: [u8; 7],
    pub mean_energy_index: u8,
    pub subframes: [Subframe<'a>; 4],
    pub high_band: HighBand,
}

#[derive(Debug)]
pub struct Tcx<'a> {
    pub length: FrameLength,
    pub isp_indices: [u8; 7],
    pub noise_factor: u8,
    pub global_gain: u8,
    pub high_band: HighBand,
    pub gain_redundancy: GainRedundancy,
    vectors: [Option<Bits<'a>>; 4],
}

#[derive(Debug)]
pub enum GainRedundancy {
    None,
    SixMsbs(u8),
    Split { parity: u8, upper: u8, lower: u8 },
}

impl<'a> Tcx<'a> {
    pub fn vectors(&self) -> impl Iterator<Item = Bits<'a>> + '_ {
        self.vectors.iter().copied().flatten()
    }
}

/// Returns the core blocks in decoding order, or `None` for legacy AMR-WB,
/// lost and no-data frames. Stereo data follows the core in each packet.
pub fn parse(unit: &Unit) -> Result<Option<Vec<Block<'_>>>, Error> {
    let Some(core_octets) = unit.mode().core_octets() else {
        return Ok(None);
    };
    let low_end = core_octets * 8 - HIGH_BAND_BITS;
    let mut payloads = unit.packets();
    let packets: [Packet<'_>; 4] = std::array::from_fn(|_| Packet {
        bytes: payloads.next().expect("extension units have four packets"),
        low_end,
    });
    let modes = std::array::from_fn(|index| (packets[index].bytes[0] >> 6));
    let mut blocks = Vec::with_capacity(4);
    let mut slot = 0;
    while slot < packets.len() {
        match modes[slot] {
            0 => {
                blocks.push(Block::Acelp(parse_acelp(&packets[slot])));
                slot += 1;
            }
            1 => {
                blocks.push(Block::Tcx(parse_tcx256(&packets[slot])));
                slot += 1;
            }
            2 if slot % 2 == 0 && modes[slot + 1] == 2 => {
                blocks.push(Block::Tcx(parse_tcx512(&packets[slot], &packets[slot + 1])));
                slot += 2;
            }
            3 if modes == [3; 4] => {
                blocks.push(Block::Tcx(parse_tcx1024(&packets)));
                slot += 4;
            }
            _ => return Err(Error::InvalidModeSequence(modes)),
        }
    }
    Ok(Some(blocks))
}

fn parse_acelp<'a>(packet: &Packet<'a>) -> Acelp<'a> {
    let mut isp_indices = [0; 7];
    packet.isp_indices(2, &ISP_WIDTHS, &mut isp_indices);
    let innovation_width = (packet.low_end - 112) / 4;
    let mut start = 50;
    let subframes = [9, 6, 9, 6].map(|pitch_width| {
        let pitch_index = packet.read(start, pitch_width);
        start += pitch_width;
        let pitch_filter = packet.read(start, 1) != 0;
        start += 1;
        let innovation = Bits::new(packet.bytes, start, innovation_width);
        start += innovation_width;
        let gain_index = packet.read(start, 7) as u8;
        start += 7;
        Subframe {
            pitch_index,
            pitch_filter,
            innovation,
            gain_index,
        }
    });
    Acelp {
        isp_indices,
        mean_energy_index: packet.read(48, 2) as u8,
        subframes,
        high_band: packet.high_band(),
    }
}

fn parse_tcx256<'a>(packet: &Packet<'a>) -> Tcx<'a> {
    let mut isp_indices = [0; 7];
    packet.isp_indices(2, &ISP_WIDTHS, &mut isp_indices);
    Tcx {
        length: FrameLength::Tcx256,
        isp_indices,
        noise_factor: packet.read(48, 3) as u8,
        global_gain: packet.read(51, 7) as u8,
        high_band: packet.high_band(),
        gain_redundancy: GainRedundancy::None,
        vectors: [Some(packet.vectors(58)), None, None, None],
    }
}

fn parse_tcx512<'a>(first: &Packet<'a>, second: &Packet<'a>) -> Tcx<'a> {
    let mut isp_indices = [0; 7];
    first.isp_indices(2, &ISP_WIDTHS[..2], &mut isp_indices[..2]);
    second.isp_indices(2, &ISP_WIDTHS[2..], &mut isp_indices[2..]);
    let mut high_band = first.high_band();
    high_band.correction_count = 8;
    for (index, correction) in high_band.corrections[..8].iter_mut().enumerate() {
        *correction = second.correction(index, 2);
    }
    Tcx {
        length: FrameLength::Tcx512,
        isp_indices,
        noise_factor: first.read(18, 3) as u8,
        global_gain: first.read(21, 7) as u8,
        high_band,
        gain_redundancy: GainRedundancy::SixMsbs(second.read(32, 6) as u8),
        vectors: [
            Some(first.vectors(28)),
            Some(second.vectors(38)),
            None,
            None,
        ],
    }
}

fn parse_tcx1024<'a>(packets: &[Packet<'a>; 4]) -> Tcx<'a> {
    let [first, second, third, fourth] = packets;
    let mut isp_indices = [0; 7];
    first.isp_indices(2, &ISP_WIDTHS[..2], &mut isp_indices[..2]);
    isp_indices[2] = second.read(2, 6) as u8;
    isp_indices[3] = third.read(2, 7) as u8;
    isp_indices[4] = fourth.read(2, 7) as u8;
    isp_indices[5] = third.read(9, 5) as u8;
    isp_indices[6] = fourth.read(9, 5) as u8;
    let mut high_band = first.high_band();
    high_band.correction_count = 16;
    for (index, correction) in high_band.corrections.iter_mut().enumerate() {
        let upper = packets[1 + index / 8].correction(index % 8, 2);
        *correction = (upper << 1) | fourth.correction(index, 1);
    }
    Tcx {
        length: FrameLength::Tcx1024,
        isp_indices,
        noise_factor: second.read(8, 3) as u8,
        global_gain: first.read(18, 7) as u8,
        high_band,
        gain_redundancy: GainRedundancy::Split {
            parity: second.read(11, 3) as u8,
            upper: third.read(14, 3) as u8,
            lower: fourth.read(14, 3) as u8,
        },
        vectors: [
            first.vectors(25),
            second.vectors(14),
            third.vectors(17),
            fourth.vectors(17),
        ]
        .map(Some),
    }
}

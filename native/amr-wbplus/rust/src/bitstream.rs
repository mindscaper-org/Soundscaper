// SPDX-License-Identifier: AGPL-3.0-only

//! 3GPP TS 26.290 §8 storage units and transport interface frames.

use std::{
    error::Error as StdError,
    fmt,
    io::{self, Read, Write},
};

const MAX_PAYLOAD_OCTETS: usize = 80;
pub const SUPERFRAME_PACKETS: usize = 4;
pub const CLOCK_HZ: u64 = 45_000_000;
const NOMINAL_TICKS: u64 = CLOCK_HZ / 50;

const LEGACY_OCTETS: [u8; 16] = [17, 23, 32, 36, 40, 46, 50, 58, 60, 5, 34, 45, 60, 60, 0, 0];
const CORE_OCTETS: [u8; 8] = [26, 30, 34, 38, 42, 48, 52, 60];
const STEREO_MODES: [(usize, u8); 24] = [
    (0, 0),
    (0, 1),
    (0, 4),
    (1, 1),
    (1, 3),
    (1, 5),
    (2, 2),
    (2, 4),
    (2, 6),
    (3, 3),
    (3, 5),
    (3, 7),
    (4, 4),
    (4, 6),
    (4, 9),
    (5, 5),
    (5, 7),
    (5, 11),
    (6, 8),
    (6, 10),
    (6, 15),
    (7, 9),
    (7, 10),
    (7, 15),
];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct FrameMode(u8);

impl FrameMode {
    pub fn number(self) -> u8 {
        self.0
    }

    pub fn payload_octets(self) -> usize {
        let octets = if let Some((core, stereo)) = self.extension_modes() {
            CORE_OCTETS[core] + stereo.map_or(0, |mode| 5 + mode)
        } else {
            LEGACY_OCTETS[usize::from(self.0)]
        };
        usize::from(octets)
    }

    pub(crate) fn core_octets(self) -> Option<usize> {
        self.extension_modes()
            .map(|(core, _)| usize::from(CORE_OCTETS[core]))
    }

    pub fn channels(self) -> Option<u8> {
        match self.0 {
            14 | 15 => None,
            11 | 13 | 24..=47 => Some(2),
            _ => Some(1),
        }
    }

    fn extension_modes(self) -> Option<(usize, Option<u8>)> {
        match self.0 {
            10 => Some((2, None)),
            11 => Some((2, Some(6))),
            12 => Some((7, None)),
            13 => Some((5, Some(7))),
            16..=23 => Some((usize::from(self.0 - 16), None)),
            24..=47 => {
                let (core, stereo) = STEREO_MODES[usize::from(self.0 - 24)];
                Some((core, Some(stereo)))
            }
            _ => None,
        }
    }

    fn packet_count(self) -> usize {
        if self.extension_modes().is_some() {
            SUPERFRAME_PACKETS
        } else {
            1
        }
    }
}

impl TryFrom<u8> for FrameMode {
    type Error = Error;

    fn try_from(value: u8) -> Result<Self, Error> {
        if value > 47 {
            return Err(Error::ReservedFrameType(value));
        }
        Ok(Self(value))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Layout {
    Storage,
    Transport,
}

#[derive(Debug)]
pub enum Error {
    Io(io::Error),
    Truncated,
    ReservedHeaderBits([u8; 2]),
    ReservedFrameType(u8),
    InvalidClock { frame_type: u8, clock: u8 },
    InconsistentSuperframe,
    DurationOverflow,
}

impl fmt::Display for Error {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(error) => error.fmt(out),
            Self::Truncated => out.write_str("incomplete AMR-WB+ header, packet or superframe"),
            Self::ReservedHeaderBits(header) => write!(out, "reserved AMR-WB+ header bits set in {header:02x?}"),
            Self::ReservedFrameType(mode) => write!(out, "reserved AMR-WB+ frame type {mode}"),
            Self::InvalidClock { frame_type, clock } => write!(out, "internal clock index {clock} is invalid for frame type {frame_type}"),
            Self::InconsistentSuperframe =>
                out.write_str("AMR-WB+ transport superframe must contain slots 0 through 3 at one frame type and clock"),
            Self::DurationOverflow => out.write_str("AMR-WB+ duration exceeds the supported range"),
        }
    }
}

impl StdError for Error {
    fn source(&self) -> Option<&(dyn StdError + 'static)> {
        if let Self::Io(error) = self {
            Some(error)
        } else {
            None
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Header {
    mode: FrameMode,
    clock: u8,
    slot: u8,
}

impl Header {
    fn parse(bytes: [u8; 2], layout: Layout, next_slot: u8) -> Result<Self, Error> {
        let reserved = match layout {
            Layout::Storage => 0xe0,
            Layout::Transport => 0x20,
        };
        if bytes[0] & 0x80 != 0 || bytes[1] & reserved != 0 {
            return Err(Error::ReservedHeaderBits(bytes));
        }
        let mode = FrameMode::try_from(bytes[0])?;
        let clock = bytes[1] & 0x1f;
        let slot = match layout {
            Layout::Transport => bytes[1] >> 6,
            Layout::Storage if mode.packet_count() == SUPERFRAME_PACKETS => 0,
            Layout::Storage => next_slot,
        };
        let valid_clock = match mode.0 {
            0..=13 => clock == 0,
            14 | 15 => clock <= 13,
            _ => (1..=13).contains(&clock),
        };
        if !valid_clock {
            return Err(Error::InvalidClock {
                frame_type: mode.0,
                clock,
            });
        }
        Ok(Self { mode, clock, slot })
    }

    fn bytes(self, layout: Layout) -> [u8; 2] {
        let slot_bits = match layout {
            Layout::Storage => 0,
            Layout::Transport => self.slot << 6,
        };
        [self.mode.0, slot_bits | self.clock]
    }

    fn packet_duration_ticks(self) -> u64 {
        // Table 24 specifies Fs as a rational multiple of 25,600 Hz.
        // Each transport packet represents 512 samples at Fs.
        const RATIOS: [(u64, u64); 14] = [
            (1, 1),
            (1, 2),
            (9, 16),
            (5, 8),
            (2, 3),
            (3, 4),
            (5, 6),
            (15, 16),
            (1, 1),
            (9, 8),
            (5, 4),
            (4, 3),
            (45, 32),
            (3, 2),
        ];
        let (num, den) = RATIOS[usize::from(self.clock)];
        NOMINAL_TICKS * den / num
    }
}

#[derive(Debug)]
pub struct Unit {
    header: Header,
    payloads: [[u8; MAX_PAYLOAD_OCTETS]; SUPERFRAME_PACKETS],
}

impl Unit {
    pub fn mode(&self) -> FrameMode {
        self.header.mode
    }

    pub fn clock_index(&self) -> u8 {
        self.header.clock
    }

    pub fn packets(&self) -> impl ExactSizeIterator<Item = &[u8]> {
        let size = self.mode().payload_octets();
        self.payloads[..self.mode().packet_count()]
            .iter()
            .map(move |bytes| &bytes[..size])
    }

    pub fn write(&self, output: &mut impl Write, layout: Layout) -> Result<(), Error> {
        for (index, payload) in self.packets().enumerate() {
            if index == 0 || layout == Layout::Transport {
                let header = Header {
                    slot: (self.header.slot + index as u8) % 4,
                    ..self.header
                };
                output.write_all(&header.bytes(layout)).map_err(Error::Io)?;
            }
            output.write_all(payload).map_err(Error::Io)?;
        }
        Ok(())
    }
}

pub struct UnitReader<R> {
    input: R,
    layout: Layout,
    next_slot: u8,
}

impl<R: Read> UnitReader<R> {
    pub fn new(input: R, layout: Layout) -> Self {
        Self {
            input,
            layout,
            next_slot: 0,
        }
    }

    /// Reads a complete storage unit or a group of ordered transport packets.
    pub fn read_unit(&mut self) -> Result<Option<Unit>, Error> {
        let Some(header) = self.read_header()? else {
            return Ok(None);
        };
        let count = header.mode.packet_count();
        if count == SUPERFRAME_PACKETS && header.slot != 0 {
            return Err(Error::InconsistentSuperframe);
        }
        let size = header.mode.payload_octets();
        let mut unit = Unit {
            header,
            payloads: [[0; MAX_PAYLOAD_OCTETS]; SUPERFRAME_PACKETS],
        };
        for (index, payload) in unit.payloads[..count].iter_mut().enumerate() {
            if index != 0 && self.layout == Layout::Transport {
                let next = self.read_header()?.ok_or(Error::Truncated)?;
                if next
                    != (Header {
                        slot: index as u8,
                        ..header
                    })
                {
                    return Err(Error::InconsistentSuperframe);
                }
            }
            self.input
                .read_exact(&mut payload[..size])
                .map_err(read_error)?;
        }
        self.next_slot = (header.slot + count as u8) % 4;
        Ok(Some(unit))
    }

    fn read_header(&mut self) -> Result<Option<Header>, Error> {
        let mut bytes = [0; 2];
        loop {
            match self.input.read(&mut bytes[..1]) {
                Ok(0) => return Ok(None),
                Ok(_) => break,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(Error::Io(error)),
            }
        }
        self.input.read_exact(&mut bytes[1..]).map_err(read_error)?;
        Header::parse(bytes, self.layout, self.next_slot).map(Some)
    }
}

fn read_error(error: io::Error) -> Error {
    if error.kind() == io::ErrorKind::UnexpectedEof {
        Error::Truncated
    } else {
        Error::Io(error)
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct StreamInfo {
    pub transport_frames: u64,
    pub duration_ticks: u64,
    pub clock_changes: u64,
    previous_clock: Option<u8>,
    channels: Option<u8>,
}

impl StreamInfo {
    pub fn channels(&self) -> Option<u8> {
        self.channels
    }

    pub fn scan_unit(&mut self, unit: &Unit) -> Result<(), Error> {
        let count = unit.mode().packet_count() as u64;
        self.duration_ticks = self
            .duration_ticks
            .checked_add(count * unit.header.packet_duration_ticks())
            .ok_or(Error::DurationOverflow)?;
        self.transport_frames += count;
        self.channels = self.channels.max(unit.mode().channels());
        self.clock_changes += u64::from(
            self.previous_clock
                .is_some_and(|clock| clock != unit.clock_index()),
        );
        self.previous_clock = Some(unit.clock_index());
        Ok(())
    }
}

pub fn inspect(input: impl Read, layout: Layout) -> Result<StreamInfo, Error> {
    visit(input, layout, |_| Ok(()))
}

pub fn convert(
    input: impl Read,
    input_layout: Layout,
    mut output: impl Write,
    output_layout: Layout,
) -> Result<StreamInfo, Error> {
    visit(input, input_layout, |unit| {
        unit.write(&mut output, output_layout)
    })
}

fn visit(
    input: impl Read,
    layout: Layout,
    mut accept: impl FnMut(&Unit) -> Result<(), Error>,
) -> Result<StreamInfo, Error> {
    let mut reader = UnitReader::new(input, layout);
    let mut info = StreamInfo::default();
    while let Some(unit) = reader.read_unit()? {
        info.scan_unit(&unit)?;
        accept(&unit)?;
    }
    Ok(info)
}

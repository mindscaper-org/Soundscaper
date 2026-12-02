// SPDX-License-Identifier: AGPL-3.0-only

use std::{
    env,
    error::Error,
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{BufReader, BufWriter, Write},
    path::Path,
    process::ExitCode,
};

use scape_amr_wbplus::{
    bitstream::{self, CLOCK_HZ, Layout, StreamInfo, UnitReader},
    core::{self, Block},
    spectrum::FrameLength,
};

const USAGE: &str = "Usage: scape-amr-wbplus inspect <transport|storage> <input>\n       scape-amr-wbplus repack <from-layout> <to-layout> <input> <output>";

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    match args.as_slice() {
        [command] if command == "--help" => println!("{USAGE}"),
        [command, layout, input] if command == "inspect" => {
            inspect(Path::new(input), parse_layout(layout)?)?;
        }
        [command, from, to, input, output] if command == "repack" => {
            let info = repack(
                Path::new(input),
                parse_layout(from)?,
                Path::new(output),
                parse_layout(to)?,
            )?;
            print_summary(&info);
        }
        _ => return Err(USAGE.into()),
    }
    Ok(())
}

fn parse_layout(name: &OsStr) -> Result<Layout, Box<dyn Error>> {
    match name.to_str() {
        Some("storage") => Ok(Layout::Storage),
        Some("transport") => Ok(Layout::Transport),
        _ => Err(format!("expected a transport or storage layout\n{USAGE}").into()),
    }
}

fn open_input(path: &Path) -> Result<BufReader<File>, Box<dyn Error>> {
    let file = File::open(path).map_err(|error| format!("{}: {error}", path.display()))?;
    Ok(BufReader::new(file))
}

fn inspect(path: &Path, layout: Layout) -> Result<(), Box<dyn Error>> {
    let mut reader = UnitReader::new(open_input(path)?, layout);
    let mut info = StreamInfo::default();
    let mut core_counts = [0u64; 4];
    while let Some(unit) = reader.read_unit()? {
        info.scan_unit(&unit)?;
        if let Some(blocks) = core::parse(&unit)? {
            for block in blocks {
                let index = match block {
                    Block::Acelp(_) => 0,
                    Block::Tcx(tcx) => match tcx.length {
                        FrameLength::Tcx256 => 1,
                        FrameLength::Tcx512 => 2,
                        FrameLength::Tcx1024 => 3,
                    },
                };
                core_counts[index] += 1;
            }
        }
    }
    print_summary(&info);
    let [acelp, short, medium, long] = core_counts;
    println!("{acelp} ACELP, {short} TCX256, {medium} TCX512, {long} TCX1024 blocks");
    Ok(())
}

fn repack(
    input: &Path,
    from: Layout,
    output: &Path,
    to: Layout,
) -> Result<StreamInfo, Box<dyn Error>> {
    let input = open_input(input)?;
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)
        .map_err(|error| format!("{}: {error}", output.display()))?;
    let mut writer = BufWriter::new(file);
    let result = bitstream::convert(input, from, &mut writer, to).and_then(|info| {
        writer.flush().map_err(bitstream::Error::Io)?;
        Ok(info)
    });
    // Extract the file without retrying pending writes on a failed conversion.
    drop(writer.into_parts());
    match result {
        Ok(info) => Ok(info),
        Err(error) => {
            fs::remove_file(output)
                .map_err(|cleanup| format!("{error}\n{}: {cleanup}", output.display()))?;
            Err(error.into())
        }
    }
}

fn print_summary(info: &StreamInfo) {
    let seconds = info.duration_ticks as f64 / CLOCK_HZ as f64;
    println!(
        "{} transport frames, {seconds:.6} seconds",
        info.transport_frames
    );
    if let Some(channels) = info.channels() {
        println!(
            "{channels} channel(s), {} clock changes",
            info.clock_changes
        );
    }
}

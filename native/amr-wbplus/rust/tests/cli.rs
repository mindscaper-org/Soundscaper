// SPDX-License-Identifier: AGPL-3.0-only

use std::{fs, path::PathBuf, process::Command};

struct Scratch(PathBuf);

impl Scratch {
    fn create(case: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("scape-amr-wbplus-{}-{case}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn cli(&self) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_scape-amr-wbplus"));
        command.current_dir(&self.0);
        command
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn frame() -> Vec<u8> {
    let mut input = Vec::new();
    for slot in 0..4 {
        input.extend([16, (slot << 6) | 8]);
        input.extend([0; 26]);
    }
    input
}

#[test]
fn inspects_and_repacks_a_stream_without_changing_the_payload() {
    let scratch = Scratch::create("round-trip");
    let bytes = frame();
    fs::write(scratch.0.join("source.wb+"), &bytes).unwrap();
    let output = scratch
        .cli()
        .args(["inspect", "transport", "source.wb+"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let summary = String::from_utf8(output.stdout).unwrap();
    assert!(summary.contains("4 transport frames"));
    assert!(summary.contains("0.080000 seconds"));
    assert!(summary.contains("4 ACELP"));

    for args in [
        ["repack", "transport", "storage", "source.wb+", "stored.wb+"],
        [
            "repack",
            "storage",
            "transport",
            "stored.wb+",
            "rebuilt.wb+",
        ],
    ] {
        let output = scratch.cli().args(args).output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    assert_eq!(
        fs::metadata(scratch.0.join("stored.wb+")).unwrap().len(),
        106
    );
    assert_eq!(fs::read(scratch.0.join("rebuilt.wb+")).unwrap(), bytes);
}

#[test]
fn preserves_an_existing_destination_and_removes_a_failed_conversion() {
    let scratch = Scratch::create("failure");
    let mut bytes = frame();
    bytes.extend([16, 8, 0]);
    fs::write(scratch.0.join("truncated.wb+"), bytes).unwrap();
    let output = scratch
        .cli()
        .args([
            "repack",
            "transport",
            "storage",
            "truncated.wb+",
            "partial.wb+",
        ])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("incomplete AMR-WB+"));
    assert!(!scratch.0.join("partial.wb+").exists());

    fs::write(scratch.0.join("prior.wb+"), [7, 8, 9]).unwrap();
    let output = scratch
        .cli()
        .args([
            "repack",
            "transport",
            "storage",
            "truncated.wb+",
            "prior.wb+",
        ])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert_eq!(fs::read(scratch.0.join("prior.wb+")).unwrap(), [7, 8, 9]);
}

# Desktop installers

Soundscaper and Framescaper share the same installation options. Windows uses
an NSIS setup program, an enterprise MSI, and macOS offers a PKG installer alongside the DMG.
The download page prefers the PKG for Apple silicon Macs; explicit DMG links
remain available.

See [Windows enterprise deployment](windows-enterprise-deployment.md) for MSI
installation, administrator-managed updates, and Group Policy templates.

## Update checks

General preferences includes **Check for updates**, enabled by default. Automatic
checks run at most once every 24 hours; Help's manual check remains available
when the preference is off. The update notification offers **Install now** and
**Install on next launch**. Closing it or choosing **Skip** skips that update
check without scheduling an installation.

The checker also accepts named calendar release tags such as
`Soundscaper.2026.Nov.11.a` and `Soundscaper-rc.2026.Nov.11.a` (and the equivalent
Framescaper names). Comparison orders year, calendar month, numeric day, and
build letters (`a` through `z`, then `aa`, `ab`, and so on). For an identical
date and build, stable outranks `rc`, then `beta`, then `alpha`. A preview with a
newer date or build is offered to a stable installation. Named calendar releases
succeed the legacy semantic release line; legacy semantic versions retain their
existing stable/preview filtering. Product identity and draft exclusion apply
to both formats. Release creation and public package names use calendar versions; native numeric
package fields are derived as described in the [release process](release.md).

Accepting either installation option downloads the exact product, version and
architecture's installer from its GitHub release and verifies its size and
SHA-256 digest. **Install now** opens it immediately; **Install on next launch**
stores it locally and verifies it again before opening it at the next startup.
Windows uses the EXE, macOS the PKG, and Linux the Debian package, retaining
system installation prompts. AppImage launches replace their current AppImage
atomically and restart through the normal project-close flow. Microsoft Store
builds continue to use Store updates.

## Portable settings

Before launching, create a folder named exactly `Portable Settings` in the same
directory as the executable. Startup uses that existing folder as the Electron
user-data directory, including desktop settings, browser storage, project
libraries, default local models and runtimes, application caches, logs, and crash data.
The folder must be writable. An absent folder or a regular file with that name
leaves the normal per-user storage layout in effect; startup never creates the
folder automatically.

For an AppImage, put the folder beside the `.AppImage` file. Windows
self-extracting portable builds look beside the outer `.exe`, rather than in
the temporary extraction directory. On macOS, the executable is inside
`Soundscaper.app/Contents/MacOS/` or `Framescaper.app/Contents/MacOS/`.

Portable startup does not import or move the installed profile's settings or
projects. Portable profiles skip automatic and manual update checks and pending
installations; their update preference is disabled. User-selected external model
directories and other external paths remain explicit selections. An explicit
`--user-data-dir` and diagnostic test
launches take precedence over automatic portable-folder detection.
System components can still maintain shared font and GPU-driver caches and
certificate databases in their normal operating-system locations.

## Optional FFmpeg support

The Windows setup and macOS PKG show this unchecked option:

> Add FFmpeg-support for proprietary file formats (M4A, MP4, MOV and more)

Leaving it unchecked installs only the application. Selecting it authorizes
the package-manager setup described by the installer and the subsequent FFmpeg
installation. Downloads require network access. FFmpeg and its package manager
are installed separately from the application and are not removed when the
application is uninstalled.

On Windows, setup runs the helper as the interactive desktop user, even when
the application installation is elevated. It installs WinGet when missing,
then installs `BtbN.FFmpeg.GPL.8.1` for the target architecture and current user.
The installer disclosure covers accepting the package and source agreements.
The in-app Install action retains its separate confirmation and agreement rules.

On macOS, the PKG contains a required application component and an optional
FFmpeg component. Package scripts run with installation privileges, but
Homebrew and FFmpeg run under the logged-in user's account. When necessary,
setup prepares Homebrew and Apple's Command Line Tools before running
`brew install ffmpeg`. A package-manager or codec installation failure is
reported rather than treated as successful FFmpeg setup.

After successful setup, the helper writes `ffmpeg-installer-consent` containing
`1` followed by a newline in the product's normal Electron user-data directory.
First launch consumes this one-time marker and discovers and probes the
`ffmpeg`/`ffprobe` pair. Later launches reprobe the saved selection. Preferences
still provides Browse, Clear, Rescan, and Install; clearing the selection does
not reuse the installer consent. Those in-app Install actions require an
existing WinGet or Homebrew installation.

## Linux

The Debian package declares `Recommends: ffmpeg` without adding it to `Depends`.
APT normally installs recommended packages; users can omit them with
`--no-install-recommends`. The AppImage does not install system dependencies.
Linux startup discovers and probes existing system FFmpeg.

Soundscaper Linux x64 packages also contain the pinned yabridge VST3 runtime,
disabled until the user enables Windows plugins in Effects preferences. Wine
remains an external installation. Startup detects compatible Wine executables;
the same preference page offers Browse, Rescan and a return to automatic
detection. Other desktop targets and Framescaper do not bundle this runtime.

Desktop preparation builds yabridge from
`config/yabridge-native-payload.json` and stages the authenticated result under
`runtime/native/yabridge/linux-x64/`. Local packaging needs Meson, Ninja,
pkg-config, Wine, `wine64-tools`, `libwine-dev`, `libxcb1-dev` and `libdbus-1-dev`.
CI preparation uses the repository's APT installer when tools are missing. The
build uses two compilation jobs. Before-pack and installed-resource checks verify the exact
file inventory. The bundle includes GPL notices, source identities and the
complete corresponding-source archive, including the pinned Meson dependencies
and the repository-owned Wine process launcher. Generated binaries stay under
ignored `.native-build/` and `.desktop-build/` directories.

## Release validation

The macOS PKG contains the same sealed application as the DMG. Package auditing
extracts its payload without executing installation scripts. Signed macOS
releases also require a Developer ID Installer certificate, package
notarization, stapling, and Gatekeeper checks; see [signing](signing.md).
Cross-platform extraction accepts metadata generated without Unix modes by
`productbuild` only after verifying that it extracts as regular files. It
normalizes bounded AppleDouble code-signing attributes paired with regular
application files. It rejects resource forks, unrelated attributes, orphaned
metadata, and symbolic links as signing metadata. The original PKG retains its
signing attributes.

Desktop preview audits each installer on its build runner. For tagged previews
and nightlies, release inventory assembly requires passing receipts for every
selected product and target at the workflow's source revision. It matches each
downloaded installer and runtime manifest against the receipt's SHA-256 and byte
length before collecting those same files. Tags require release-mode receipts
with the full built native payload closure.

Use the focused extractor tests when changing packaging or extraction code.
On Linux, MSI extraction reads the package tables and embedded cabinets with
`msiinfo`. Windows package audits normalize file modes to the Windows read-only
attribute so both runners compute the same installed hashes.

```sh
node --test tests/desktop-package-artifact-extractor.test.js \
  tests/desktop-package-macos-paths.test.ts tests/desktop-msi-extraction.test.ts \
  tests/desktop-package-format-layout.test.js
```

Portable script and package-plan tests do not establish that native installers
or online package-manager bootstraps work on a particular user's machine.

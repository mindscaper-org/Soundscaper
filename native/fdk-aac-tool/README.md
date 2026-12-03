# Third-Party Modified Version of the Fraunhofer FDK AAC Codec Library for Android

This executable runs independently from Soundscaper and exchanges float32
little-endian PCM and ADTS files. Run it without arguments for command syntax.
The frontend exposes AAC-LC and dual-rate HE-AAC v1. The ADTS header carries
the AAC core rate, and the decoder reports whether the PCM clock runs at that
rate or twice that rate.

The accompanying `fdk-aac-2.0.3.tar.gz` contains the complete upstream FDK AAC
v2.0.3 source. `NOTICE` contains the Fraunhofer software license, and `LICENSE`
covers the command-line frontend.

On November 19, 2026, Soundscaper added the standalone frontend for AAC-LC.
On December 2, 2026, Soundscaper switched to the full upstream source for
spectral band replication and extended the frontend to handle the expanded
sample clock.
On December 2, 2026, Soundscaper also restricted the library build to this
frontend's AAC-LC and HE-AAC v1 profiles. The patch excludes the Parametric
Stereo and USAC core implementations from the executable and rejects their
bitstreams in the decoder.

Extract the source archive, then configure and build the frontend in this
directory with Git, CMake and a target-native C++ compiler.

```sh
cmake -S . -B build -DFDK_AAC_SOURCE=/absolute/path/to/fdk-aac-2.0.3
cmake --build build --config Release
```

CMake applies `aac-lc-he-v1.patch` to a build-local source copy and links the
result statically into the command-line executable.

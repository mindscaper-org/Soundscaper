# ReCycle decoder notice

The shared browser and desktop ReCycle import worker bundles a read-only
WebAssembly decoder built from [VelociLoops](https://github.com/kunitoki/VelociLoops)
commit `f77609ec70b7bb6db362ba97030bd9703539fa01` under the
[Unlicense](../../../../LICENSES/VelociLoops-Unlicense.txt). The source snapshot, wrapper,
Emscripten image, payload digest, and exact ABI are pinned in
[`source-manifest.json`](source-manifest.json).

The build extracts the upstream decoder from the vendored translation unit.
It compiles the AIFF sample-rate conversion using double precision to avoid
an unavailable long-double libc function. The application admits integral
8–192 kHz rates. Only the raw decoder and metadata bridge are linked. The
optional FFT is absent from the source snapshot. The build excludes the
authoring API and uses the existing Emscripten, compiler-rt, libc++, libc++abi
and musl terms retained with the [WASM toolchain notices](../staffpad/licenses/).

Use `npm run audit:rex` to verify the retained sources and payload. Rebuild
with `npm run build:rex`, or verify bit-for-bit reproducibility without writing
the checkout with `node scripts/build-rex-wasm.mjs --check`.

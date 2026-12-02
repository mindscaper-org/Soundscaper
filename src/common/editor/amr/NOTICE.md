# OpenCORE AMR and VisualOn AMR-WB WebAssembly

OpenCORE AMR 0.1.6 provides AMR-NB encoding and decoding and AMR-WB decoding.
VisualOn AMR-WB 0.1.3 provides AMR-WB encoding. Both are distributed under
Apache License 2.0. The upstream NOTICE files and license text are in
`licenses/`. OpenCORE retains the copyright and permission notices for its
3GPP-derived source files. The corresponding source includes both original
archives and the Soundscaper wrapper and build recipe.

The standalone WASM exposes only the speech codec interfaces and runs in an
authenticated desktop utility process. It handles RFC 4867 single-channel file
storage for AMR-NB and AMR-WB.

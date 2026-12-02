# Publishing the additional local models

## Basic Pitch and VoiceFixer identity mirrors

`config/basic-pitch-model-source.json` and `config/voicefixer-model-source.json`
pin the upstream ONNX graphs, model files, and notices. Model Manager offers
each model after its verified catalog update is committed and shipped.

From `main`, dispatch **Update AI assets** with **Publish Basic Pitch**,
**Publish VoiceFixer**, or both enabled. Select `models-only` to skip runtime
builds. The model job uses the existing `R2_MODELS_*` secrets, uploads the exact
upstream bytes, and requires public HEAD, byte-range, CORS and full SHA-256
readback. Download `local-model-catalog-update` when VoiceFixer is selected or
`basic-pitch-model-catalog-update` for Basic Pitch alone. The artifact contains
the updated catalog, licensing matrix, publication receipts, real-model cases,
and generated handbook instructions. Review and commit those files together.

Verify the pinned files locally in ignored staging.

```sh
node scripts/models/basic-pitch-model-assets.mjs
node scripts/models/voicefixer-model-assets.mjs
```

The release job runs the selected publishers with `--publish --write-catalog`,
then runs `node scripts/docs-local-models.mjs`. The packaged Basic Pitch case
requires the expected pitches, valid timing, and velocities from the synthesized
melody and chord fixture. The packaged VoiceFixer case requires finite, changed
audio with the original duration and channel count from the clipped-speech
fixture. Packaged GPU execution requires target-specific real-model results.

## Existing conversion-backed models

The eight additional models now have real conversion or native-worker evidence,
required nightly execution cases, and machine-verified entries in the checked-in
production catalog. Model Manager may install their SHA-256-pinned artifacts;
execution remains separately fail-closed on the selected target's authenticated
runtime closure. Target builds generate and verify that closure before R2
publication, so the
catalog-task register records both catalog and activation status as `ready`.

All eight artifacts have been uploaded to the versioned product asset server and
verified with public HEAD, byte-range, CORS, and full SHA-256 readback. Their
receipts are in `evidence/local-model-publication/`. Room dereverberation is
declared GPL-3.0 in its upstream model card. The retained card, full license,
source links, and conversion notices are in `LICENSES/local-models/` and
`THIRD_PARTY_LICENSES.md`. Its dry training corpus and base-checkpoint lineage
remain explicitly unknown; publication does not claim otherwise.

The [complete dereverb source archive](https://assets.soundscaper.org/models/dereverb-room/1.0.0/corresponding-source.tar.gz)
is published beside the model. It includes the original checkpoint, configuration,
upstream and repository conversion code, frozen dependencies, fixtures, and
licenses. Its instructions reproduce the exact distributed model bytes; public
readback and clean-extraction verification are in `evidence/model-source-publication/`.
Keep this source link with the model's download and offline notices.

## Repository verification

Run the complete catalog-inclusion check from an ordinary checkout:

```console
npm run audit:local-model-release
```

The command derives each of the eight release-task entries from the checked-in
model-supply and conversion registers, retained conversion and parity evidence,
complete licensing rows, exact offline notices, and digest-pinned public
read-back receipts. It then requires the production catalog entry to equal that
derived value and its canonical SHA-256 to equal the task register pin. Use
`--models qwen3-4b-q4-k-m` (or another comma-separated subset) for a focused
check.

Success prints a `catalog-inclusion-verified` JSON receipt to standard output.
The verifier neither writes a candidate catalog nor publishes an artifact, and
there is no separate review directory or catalog-acceptance step outside the
checkout. The repository inputs and their exact digests are the complete
catalog-inclusion authority. Generated model guides reflect the checked-in
catalog state; all published entries now include Windows ARM64 where their
downloadable runtime closure is available.

Kokoro v1.0 is a separate 56-artifact identity mirror. Its catalog entry,
licensing row, offline notices, upstream source pins, and retained public
readback are checked with `npm run audit:kokoro-model-release`. Run
`node scripts/models/verify-kokoro-model-release.mjs --verify-public` to repeat
HEAD, byte-range, CORS, and full SHA-256 checks against all 56 live CDN files.
The model files are published. Target builds generate the pinned offline G2P
helper alongside the other four inference engine archives, then publish all five
authenticated archives to R2. The client checks each required runtime's
complete file inventory before inference. Actual speech generation still
requires a passing nine-language text-to-WAV nightly
case from each packaged target; the recipe does not establish a cross-target
result by itself.

The nightly-with-tests real-model phase remains the executable check for actual
installation, Electron IPC, inference, and output validation on a particular
package. A verified downloaded runtime closure establishes runtime availability;
direct Linux worker probes and catalog admission do not substitute for that
package's inference result.

## Asset publishing credentials

The existing model publisher reads `R2_MODELS_ACCESS_KEY_ID`,
`R2_MODELS_SECRET_ACCESS_KEY`, and `R2_MODELS_ENDPOINT` from its environment.
Its token needs object read/write access to `soundscaper-assets`; the endpoint
must address the bucket's EU jurisdiction. Load the ignored environment file
with Node's `--env-file=.env` when using local release tooling. These credentials
authorize asset storage, not catalog changes. Desktop users do not need these
secrets to download an admitted model.

## Desktop runtime archive publication

On each desktop target runner, prepare the application and publish its five
target-specific archives before building a release package:

```console
npm run desktop:prepare
npm run desktop:publish:assistance-runtimes
```

The second command uses the same `R2_MODELS_*` credentials and EU
`soundscaper-assets` bucket as the model publisher. It uploads immutable
content-addressed `.tar.gz` objects under
`https://assets.soundscaper.org/runtime/assistance/`, then requires public
HEAD, CORS and full SHA-256 readback of every archive. The generated
`config/assistance-runtime-distribution.json` in the staged application pins
each archive and its exact extracted file inventory; packaging seals that
manifest in `app.asar`. Release workflows run publication between
preparation and Electron packaging. The installer contains the pinned manifest,
while users download only the engines their selected models require.

Range support is optional for desktop runtime archives. If an edge ignores the
range probe with a full `200` response, publication and build-time verification
cancel that duplicate body without retrying, require CORS and an exact declared
length when present, and rely on the completed full-file length and SHA-256
verification. A `206` response still requires the exact `Content-Range`, CORS
exposure, and one-byte body. The desktop downloader safely restarts a resumed
transfer when the server returns a full response. Model catalog publication
retains its required range-support proof.

Complete verification finishes the streamed archive hash before probing range
support. Build-time downloads keep those authenticated bytes in a temporary file
until HEAD, CORS, and delivery verification also pass; a failed delivery check
removes the temporary file.

Publication readback and build-time archive downloads retry transient HTTP and
connection failures at most twice. A broken response restarts its complete
transfer with a fresh hash and temporary file; failed partial files are removed.
Every successful attempt must still satisfy the pinned length and SHA-256.
Cancellation, incorrect bytes, invalid delivery headers, and permanent HTTP
failures are not retried.

In CI, desktop preparation and runtime publication use HTTP/1.1 for these
transfers to avoid interrupted HTTP/2 streams. The transport retains environment
proxy settings, TLS certificate verification, cancellation, and all archive
integrity checks. Local commands keep their existing transport.

## Verification limits and performance

Actual production-worker probes use Linux x64 under WSL2 and real model files.
They cover timed words, nonzero tag scores, beat positions, a shot boundary,
readable generated text, and changed, non-silent audio. Numerical conversion
comparisons separately cover the source frameworks. These are basic execution
checks, not quality scores or proof that every target has passed inference.

TIGER is expensive on the current CPU path: the 13-second speech/music fixture
took about 531 seconds including model loading on the recorded development
host. Concurrent conversion work affected the measurement. Its nightly case
has a 30-minute timeout; a successful result does not imply interactive speed.
Qwen requires 16 GiB system memory, sufficient free memory, and a separate
2.33 GiB model download. All heavyweight checks remain outside the normal
Node and browser suites.

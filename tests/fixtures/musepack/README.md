# Musepack import fixtures

Both files contain 4,410 frames of original stereo test tones at 44,100 Hz.
The source is signed 16-bit WAV with sample `round(12000 * sin(2 * pi * f * i / 44100))`
for frame `i` and frequencies 500 Hz (left) and 900 Hz (right).

Generate the fixtures with the [Musepack release tools](https://www.musepack.net/index.php?pg=src).
Use Linux `mppenc-static` from the official SV7 archive for `tone-sv7.mpc`
and `mpcenc` compiled from r475 for `tone-sv8.mpc`. Both use `--quality 5`.

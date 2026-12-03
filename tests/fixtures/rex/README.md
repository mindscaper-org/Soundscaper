# Synthetic ReCycle fixture

`stereo-24.rx2` contains generated 24-bit stereo PCM at 8 kHz, with two
2,000-frame slices positioned at quarter-note ticks 0 and 7,680. It was written
with the VelociLoops revision in the [decoder manifest](../../../src/common/editor/rex/source-manifest.json).
Create a stereo file at 120,000 milli-BPM with `vl_create_new`, set 24-bit depth,
a 15,360-tick period, loop end 4,000, and disabled transient processing with
`vl_set_info`. The left sample is `(frame % 31 - 15) / 128`. The right sample is
its negative plus one 24-bit LSB. Add the first slice in that channel order,
then swap channels when adding the second. Save using `vl_save`.

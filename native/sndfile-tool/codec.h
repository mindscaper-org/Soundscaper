/* SPDX-License-Identifier: AGPL-3.0-only */
#ifndef SOUNDSCAPER_SNDFILE_CODEC_H
#define SOUNDSCAPER_SNDFILE_CODEC_H

#include <sndfile.h>

/* The caller owns destinations and supplies seek/write bounds via virtual I/O. */
int scsnd_format(int profile, int bit_depth);
SNDFILE *scsnd_encoder(SF_VIRTUAL_IO *io, void *output, int profile,
    int sample_rate, int channels, int bit_depth, int setting);
SNDFILE *scsnd_vox_decoder(SF_VIRTUAL_IO *io, void *input, int sample_rate);

#endif

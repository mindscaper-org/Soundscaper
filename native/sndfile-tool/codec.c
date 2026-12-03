/* SPDX-License-Identifier: AGPL-3.0-only */
#include "codec.h"

SNDFILE *scsnd_encoder(SF_VIRTUAL_IO *io, void *output, int profile,
    int sample_rate, int channels, int bit_depth)
{
    const int container = profile == 1 ? SF_FORMAT_WAV : SF_FORMAT_AIFF;
    const int subtype = bit_depth == 16 ? SF_FORMAT_PCM_16 : SF_FORMAT_PCM_24;
    SF_INFO info = {.samplerate = sample_rate, .channels = channels, .format = container | subtype};
    if (!sf_format_check(&info)) return NULL;
    return sf_open_virtual(io, SFM_WRITE, &info, output);
}

int scsnd_is_linear_pcm(int format)
{
    const int subtype = format & SF_FORMAT_SUBMASK;
    return subtype >= SF_FORMAT_PCM_S8 && subtype <= SF_FORMAT_DOUBLE;
}

SNDFILE *scsnd_vox_decoder(SF_VIRTUAL_IO *io, void *input, int sample_rate)
{
    SF_INFO info = {.samplerate = sample_rate, .channels = 1, .format = SF_FORMAT_RAW | SF_FORMAT_VOX_ADPCM};
    return sf_open_virtual(io, SFM_READ, &info, input);
}

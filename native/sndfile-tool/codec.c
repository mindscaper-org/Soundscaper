/* SPDX-License-Identifier: AGPL-3.0-only */
#include "codec.h"

#include <stddef.h>

int scsnd_format(int profile, int bit_depth)
{
    const int pcm = bit_depth == 16 ? SF_FORMAT_PCM_16 : bit_depth == 24 ? SF_FORMAT_PCM_24 : 0;
    switch (profile) {
        case 1: return pcm ? SF_FORMAT_WAV | pcm : 0;
        case 2: return pcm ? SF_FORMAT_AIFF | pcm : 0;
        case 3: return pcm ? SF_FORMAT_FLAC | pcm : 0;
        case 4: return SF_FORMAT_OGG | SF_FORMAT_VORBIS;
        case 5: return SF_FORMAT_WAV | SF_FORMAT_ALAW;
        case 6: return SF_FORMAT_WAV | SF_FORMAT_ULAW;
        case 7: return SF_FORMAT_OGG | SF_FORMAT_OPUS;
        default: return 0;
    }
}

SNDFILE *scsnd_encoder(SF_VIRTUAL_IO *io, void *output, int profile,
    int sample_rate, int channels, int bit_depth, int setting)
{
    SF_INFO info = {0};
    info.format = scsnd_format(profile, bit_depth);
    info.samplerate = sample_rate;
    info.channels = channels;
    if (sample_rate < (profile == 1 || profile == 2 ? 1000 : 8000) || sample_rate > 192000 || channels < 1 || channels > 8
        || !info.format || !sf_format_check(&info)) return NULL;
    if (profile == 3 && (setting < 0 || setting > 8)) return NULL;
    if (profile == 4 && (channels > 2 || setting < 0 || setting > 10)) return NULL;
    if ((profile == 5 || profile == 6) && (channels != 1 || sample_rate != 8000)) return NULL;
    if (profile == 7 && (sample_rate != 48000 || channels > 2 || setting < 16 || setting > 256)) return NULL;
    SNDFILE *encoder = sf_open_virtual(io, SFM_WRITE, &info, output);
    if (!encoder) return NULL;
    double compression = profile == 3 ? setting / 8.0 : 1.0 - setting / 10.0;
    /* libsndfile truncates the internal per-channel target to integer bps. */
    if (profile == 7) compression = 1.0 - (setting * 1000.0 / channels + 0.25 - 6000.0) / 250000.0;
    if ((profile == 3 || profile == 4 || profile == 7)
        && sf_command(encoder, SFC_SET_COMPRESSION_LEVEL, &compression, sizeof(compression)) != SF_TRUE) {
        sf_close(encoder);
        return NULL;
    }
    sf_command(encoder, SFC_SET_CLIPPING, NULL, SF_TRUE);
    return encoder;
}

SNDFILE *scsnd_vox_decoder(SF_VIRTUAL_IO *io, void *input, int sample_rate)
{
    if (sample_rate < 1000 || sample_rate > 192000) return NULL;
    SF_INFO info = {0};
    info.format = SF_FORMAT_RAW | SF_FORMAT_VOX_ADPCM;
    info.samplerate = sample_rate;
    info.channels = 1;
    return sf_open_virtual(io, SFM_READ, &info, input);
}

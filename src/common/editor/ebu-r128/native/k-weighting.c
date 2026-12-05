/* SPDX-License-Identifier: AGPL-3.0-only */

#include "ebur128.c"

ebur128_state *scebu_open(unsigned int channels, unsigned long samplerate) {
    ebur128_state *state = ebur128_init(channels, samplerate, EBUR128_MODE_M);
    if (!state) return NULL;
    for (unsigned int channel = 0; channel < channels; channel++) {
        ebur128_set_channel(state, channel, EBUR128_LEFT);
    }
    return state;
}

int scebu_weight(ebur128_state *state, const double *samples, size_t frames,
                 const double *weights, double *energy) {
    if (frames > state->d->audio_data_frames) return 0;
    ebur128_filter_double(state, samples, frames);

    /* Preserve the editor's unit-gain calibration of the RLB high-pass stage. */
    const double k = tan(M_PI * 38.13547087602444 / state->samplerate);
    const double a0 = 1.0 + k / 0.5003270373238773 + k * k;
    const double correction = 1.0 / (a0 * a0);
    for (size_t frame = 0; frame < frames; frame++) {
        double sum = 0;
        for (size_t channel = 0; channel < state->channels; channel++) {
            double sample = state->d->audio_data[frame * state->channels + channel];
            sum += sample * sample * weights[channel];
        }
        energy[frame] = sum * correction;
    }
    return 1;
}

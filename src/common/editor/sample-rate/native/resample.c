/* SPDX-License-Identifier: AGPL-3.0-only */

#include <samplerate.h>

SRC_STATE *scsrc_open(int channels, double ratio) {
    SRC_STATE *state = src_new(SRC_SINC_FASTEST, channels, 0);
    if (state && src_set_ratio(state, ratio) != 0) return src_delete(state);
    return state;
}

int scsrc_process(SRC_STATE *state, const float *input, int input_frames, float *output,
                  int output_capacity, double ratio, int finish) {
    SRC_DATA block = {
        .data_in = input, .data_out = output, .input_frames = input_frames,
        .output_frames = output_capacity, .end_of_input = finish, .src_ratio = ratio
    };
    if (src_process(state, &block) != 0 || block.input_frames_used != input_frames) return -1;
    return block.output_frames_gen;
}

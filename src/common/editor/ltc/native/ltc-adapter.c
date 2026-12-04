/* SPDX-License-Identifier: AGPL-3.0-only */

#include <stdint.h>
#include <string.h>
#include <ltc.h>

_Static_assert(sizeof(LTCFrame) == 12, "LTC wire layout changed");

static uint32_t read_label(LTCFrame *frame) {
    if (frame->hours_units > 9 || frame->mins_units > 9 ||
        frame->secs_units > 9 || frame->frame_units > 9) return UINT32_MAX;
    SMPTETimecode time;
    ltc_frame_to_time(&time, frame, 0);
    return (uint32_t)time.hours << 24 | (uint32_t)time.mins << 16 |
           (uint32_t)time.secs << 8 | time.frame;
}

uint64_t scltc_pack(uint32_t label, int tv_standard, int drop_frame) {
    LTCFrame frame;
    ltc_frame_reset(&frame);
    frame.dfbit = drop_frame != 0;
    SMPTETimecode time = {.hours = label >> 24, .mins = label >> 16,
                          .secs = label >> 8, .frame = label};
    ltc_time_to_frame(&frame, &time, tv_standard, 0);
    uint64_t bits;
    memcpy(&bits, &frame, sizeof(bits));
    return bits;
}

typedef struct {
    uint32_t label;
    uint32_t drop_frame;
    uint32_t reverse;
    uint32_t reserved;
    double sample;
} LtcReading;

int scltc_read(LTCDecoder *decoder, LtcReading *result) {
    LTCFrameExt frame;
    if (!ltc_decoder_read(decoder, &frame)) return 0;
    result->label = read_label(&frame.ltc);
    result->drop_frame = frame.ltc.dfbit;
    result->reverse = frame.reverse != 0;
    result->sample = (double)frame.off_end;
    return 1;
}

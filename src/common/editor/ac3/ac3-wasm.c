/* SPDX-License-Identifier: AGPL-3.0-only */
#include <stdint.h>
#include <string.h>
#include <time.h>
#include <libavcodec/avcodec.h>
#include <libavutil/channel_layout.h>
#include <libavutil/log.h>
#include <libavutil/opt.h>

#define FRAMES 1536
#define CHANNELS 6
#define PACKET_BYTES 3840

/* File audio has no civil-clock inputs. The upstream logging date path is disabled. */
struct tm *__wrap_localtime_r(const time_t *seconds, struct tm *result) {
    (void)seconds;
    (void)result;
    return NULL;
}
time_t __wrap_mktime(struct tm *value) {
    (void)value;
    return (time_t)-1;
}

static AVCodecContext *context;
static AVFrame *frame;
static AVPacket *packet;
static float pcm[FRAMES * CHANNELS];
static uint8_t bytes[PACKET_BYTES];

uintptr_t scac_pcm(void) { return (uintptr_t)pcm; }
uintptr_t scac_packet(void) { return (uintptr_t)bytes; }
int scac_version(void) { return 1; }
void scac_close(void) {
    av_packet_free(&packet);
    av_frame_free(&frame);
    avcodec_free_context(&context);
}

int scac_open(int encode, int rate, int channels, int kbps) {
    if (context) return -1;
    const AVCodec *codec = encode ? avcodec_find_encoder(AV_CODEC_ID_AC3) : avcodec_find_decoder(AV_CODEC_ID_AC3);
    if (!codec) return -1;
    av_log_set_level(AV_LOG_QUIET);
    context = avcodec_alloc_context3(codec);
    frame = av_frame_alloc();
    packet = av_packet_alloc();
    if (!context || !frame || !packet) goto fail;
    context->thread_count = 1;
    if (encode) {
        if ((rate != 32000 && rate != 44100 && rate != 48000) ||
            !((channels == 1 && kbps == 96) || (channels == 2 && kbps == 192) ||
              (channels == 6 && kbps == 448))) goto fail;
        context->sample_rate = rate;
        context->sample_fmt = AV_SAMPLE_FMT_FLTP;
        context->bit_rate = kbps * 1000;
        if (channels == 6) {
            AVChannelLayout surround = AV_CHANNEL_LAYOUT_5POINT1;
            if (av_channel_layout_copy(&context->ch_layout, &surround) < 0) goto fail;
        } else {
            av_channel_layout_default(&context->ch_layout, channels);
        }
    } else {
        context->err_recognition = AV_EF_CRCCHECK | AV_EF_EXPLODE;
        if (av_opt_set_double(context->priv_data, "drc_scale", 0, 0) < 0) goto fail;
    }
    if (avcodec_open2(context, codec, NULL) < 0) goto fail;
    if (!encode) return 0;
    if (context->frame_size != FRAMES || context->initial_padding != 256) goto fail;
    frame->format = context->sample_fmt;
    frame->sample_rate = rate;
    frame->nb_samples = FRAMES;
    if (av_channel_layout_copy(&frame->ch_layout, &context->ch_layout) < 0 || av_frame_get_buffer(frame, 0) < 0) goto fail;
    return 0;
fail:
    scac_close();
    return -1;
}

int scac_encode(void) {
    if (!context || av_frame_make_writable(frame) < 0) return -1;
    int channels = context->ch_layout.nb_channels;
    for (int channel = 0; channel < channels; channel++) {
        float *plane = (float *)frame->data[channel];
        for (int sample = 0; sample < FRAMES; sample++) plane[sample] = pcm[sample * channels + channel];
    }
    if (avcodec_send_frame(context, frame) < 0 || avcodec_receive_packet(context, packet) < 0) return -1;
    int size = packet->size;
    if (size > 0 && size <= PACKET_BYTES) memcpy(bytes, packet->data, size);
    av_packet_unref(packet);
    return size;
}

int scac_decode(int size, int rate, int channels) {
    if (!context || size < 7 || size > PACKET_BYTES || channels < 1 || channels > CHANNELS ||
        bytes[0] != 0x0b || bytes[1] != 0x77 || bytes[5] >> 3 != 8 || av_new_packet(packet, size) < 0) return -1;
    memcpy(packet->data, bytes, size);
    int result = avcodec_send_packet(context, packet);
    av_packet_unref(packet);
    if (result < 0 || avcodec_receive_frame(context, frame) < 0) return -1;
    if (frame->nb_samples != FRAMES || frame->sample_rate != rate ||
        frame->ch_layout.nb_channels != channels || frame->format != AV_SAMPLE_FMT_FLTP ||
        frame->decode_error_flags) {
        av_frame_unref(frame);
        return -1;
    }
    for (int channel = 0; channel < channels; channel++) {
        const float *plane = (const float *)frame->data[channel];
        for (int sample = 0; sample < FRAMES; sample++) pcm[sample * channels + channel] = plane[sample];
    }
    av_frame_unref(frame);
    return FRAMES;
}

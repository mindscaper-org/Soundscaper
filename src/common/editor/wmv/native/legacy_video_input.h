/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SCV_LEGACY_VIDEO_INPUT_H
#define SCV_LEGACY_VIDEO_INPUT_H

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>

int scv_editing_stream(AVFormatContext *output, AVCodecContext *encoder, const AVCodec *codec, AVStream **stream);
int scv_editing_encode(AVFormatContext *output, AVCodecContext *encoder, AVStream *stream, const AVFrame *frame);
AVCodecContext *scv_editing_decoder(const AVStream *stream);

typedef struct ScvEditingAudio ScvEditingAudio;
ScvEditingAudio *scv_editing_audio_open(AVFormatContext *output, const AVStream *source, int64_t origin);
int scv_editing_audio_decode(ScvEditingAudio *audio, const AVPacket *packet);
void scv_editing_audio_close(ScvEditingAudio *audio);

#endif

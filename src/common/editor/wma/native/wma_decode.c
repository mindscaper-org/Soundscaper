/* SPDX-License-Identifier: AGPL-3.0-only */

#include "wma.h"

#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <libavutil/log.h>

__attribute__((import_module("env"), import_name("scw_read")))
extern int read_input(int offset, uint8_t *bytes, int length);

typedef struct {
	AVFormatContext *format;
	AVIOContext *io;
	AVCodecContext *codec;
	AVPacket *packet;
	AVFrame *frame;
	int size;
	int offset;
	int draining;
} DecodeSession;

void *scw_allocate(int bytes) {
	return bytes > 0 && bytes <= SCW_BYTES ? av_malloc(bytes) : NULL;
}

void scw_free(void *pointer) {
	av_free(pointer);
}

void scw_free_io(AVIOContext **io) {
	if (*io) av_freep(&(*io)->buffer);
	avio_context_free(io);
}

static int read_bytes(void *opaque, uint8_t *bytes, int length) {
	DecodeSession *session = opaque;
	if (session->offset >= session->size) return AVERROR_EOF;
	length = FFMIN(length, session->size - session->offset);
	if (length < 1 || length > SCW_BYTES || read_input(session->offset, bytes, length) != length) {
		return AVERROR(EIO);
	}
	session->offset += length;
	return length;
}

static int64_t seek_input(void *opaque, int64_t offset, int mode) {
	DecodeSession *session = opaque;
	if (mode == AVSEEK_SIZE) return session->size;
	mode &= ~AVSEEK_FORCE;
	if (offset < -session->size || offset > session->size) return AVERROR(EINVAL);
	if (mode == SEEK_CUR) offset += session->offset;
	else if (mode == SEEK_END) offset += session->size;
	else if (mode != SEEK_SET) return AVERROR(EINVAL);
	if (offset < 0 || offset > session->size) return AVERROR(EINVAL);
	session->offset = (int)offset;
	return offset;
}

void scw_decode_close(DecodeSession *session) {
	if (!session) return;
	avformat_close_input(&session->format);
	scw_free_io(&session->io);
	avcodec_free_context(&session->codec);
	av_packet_free(&session->packet);
	av_frame_free(&session->frame);
	av_free(session);
}

static enum AVCodecID codec_id(unsigned tag) {
	switch (tag) {
	case 0x160: return AV_CODEC_ID_WMAV1;
	case 0x161: return AV_CODEC_ID_WMAV2;
	case 0x163: return AV_CODEC_ID_WMALOSSLESS;
	case 0x00a: return AV_CODEC_ID_WMAVOICE;
	default: return AV_CODEC_ID_NONE;
	}
}

DecodeSession *scw_decode_open(int size, unsigned tag, int sample_rate, int channels) {
	const enum AVCodecID id = codec_id(tag);
	if (id == AV_CODEC_ID_NONE || size < 1 || size > 1000000000
	    || sample_rate < 8000 || sample_rate > 192000 || channels < 1 || channels > 8) return NULL;
	av_log_set_level(AV_LOG_QUIET);
	av_max_alloc(16 * SCW_BYTES);
	DecodeSession *session = av_mallocz(sizeof(*session));
	if (!session) return NULL;
	session->size = size;
	const AVCodec *decoder = avcodec_find_decoder(id);
	const AVInputFormat *asf = av_find_input_format("asf");
	session->format = avformat_alloc_context();
	session->packet = av_packet_alloc();
	session->frame = av_frame_alloc();
	if (!decoder || !asf || !session->format || !session->packet || !session->frame) goto fail;
	uint8_t *buffer = av_malloc(SCW_IO_BYTES);
	if (!buffer) goto fail;
	session->io = avio_alloc_context(buffer, SCW_IO_BYTES, 0, session, read_bytes, NULL, seek_input);
	if (!session->io) {
		av_free(buffer);
		goto fail;
	}
	session->format->pb = session->io;
	session->format->flags |= AVFMT_FLAG_CUSTOM_IO;
	session->format->max_streams = 1;
	if (avformat_open_input(&session->format, NULL, asf, NULL) < 0
	    || session->format->nb_streams != 1
	    || av_dict_get(session->format->metadata, "encryption", NULL, 0)) goto fail;
	const AVCodecParameters *parameters = session->format->streams[0]->codecpar;
	if (parameters->codec_type != AVMEDIA_TYPE_AUDIO || parameters->codec_id != id
	    || parameters->codec_tag != tag || parameters->sample_rate != sample_rate
	    || parameters->ch_layout.nb_channels != channels) goto fail;
	session->codec = avcodec_alloc_context3(decoder);
	if (!session->codec || avcodec_parameters_to_context(session->codec, parameters) < 0) goto fail;
	session->codec->err_recognition = AV_EF_EXPLODE;
	if (avcodec_open2(session->codec, decoder, NULL) < 0) goto fail;
	return session;
fail:
	scw_decode_close(session);
	return NULL;
}

static int receive_frame(DecodeSession *session) {
	for (;;) {
		const int result = avcodec_receive_frame(session->codec, session->frame);
		if (result != AVERROR(EAGAIN)) return result;
		if (session->draining) return AVERROR_INVALIDDATA;
		int next = av_read_frame(session->format, session->packet);
		if (next == AVERROR_EOF) {
			session->draining = 1;
			next = avcodec_send_packet(session->codec, NULL);
		} else if (next == 0) {
			next = session->packet->stream_index != 0 || session->packet->size > SCW_BYTES
				|| (session->packet->flags & AV_PKT_FLAG_CORRUPT) ? AVERROR_INVALIDDATA
				: avcodec_send_packet(session->codec, session->packet);
			av_packet_unref(session->packet);
		}
		if (next < 0) return next;
	}
}

static float sample_at(const uint8_t *data, enum AVSampleFormat format, int index) {
	switch (format) {
	case AV_SAMPLE_FMT_FLT: return ((const float *)data)[index];
	case AV_SAMPLE_FMT_S16: return ((const int16_t *)data)[index] / 32768.0f;
	case AV_SAMPLE_FMT_S32: return ((const int32_t *)data)[index] / 2147483648.0f;
	default: return 0.0f;
	}
}

int scw_decode_read(DecodeSession *session, float *output, int capacity) {
	const int result = receive_frame(session);
	if (result == AVERROR_EOF) return 0;
	if (result < 0) return -1;
	const AVFrame *frame = session->frame;
	const int channels = frame->ch_layout.nb_channels;
	const int frames = frame->nb_samples;
	const int planar = av_sample_fmt_is_planar(frame->format);
	const enum AVSampleFormat format = av_get_packed_sample_fmt(frame->format);
	if (channels != session->codec->ch_layout.nb_channels || frame->sample_rate != session->codec->sample_rate
	    || frames <= 0 || frames > capacity / channels
	    || (format != AV_SAMPLE_FMT_FLT && format != AV_SAMPLE_FMT_S16 && format != AV_SAMPLE_FMT_S32)) return -1;
	for (int offset = 0; offset < frames; offset++) {
		for (int channel = 0; channel < channels; channel++) {
			output[offset * channels + channel] = sample_at(frame->extended_data[planar ? channel : 0],
				format, planar ? offset : offset * channels + channel);
		}
	}
	av_frame_unref(session->frame);
	return frames;
}

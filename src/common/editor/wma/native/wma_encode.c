/* SPDX-License-Identifier: AGPL-3.0-only */

#include "wma.h"

#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <libavutil/log.h>

typedef struct {
	AVFormatContext *format;
	AVIOContext *io;
	AVCodecContext *codec;
	AVStream *stream;
	AVPacket *packet;
	AVFrame *frame;
	uint8_t *bytes;
	uint8_t *patch;
	int length;
	int patch_length;
	int committed;
	int cursor;
	int frame_used;
	int64_t frames_sent;
} EncodeSession;

static int pad_frame(EncodeSession *session);

static int write_output(void *opaque, const uint8_t *bytes, int length) {
	EncodeSession *session = opaque;
	if (length < 0 || length > SCW_BYTES) return AVERROR(EINVAL);
	const int offset = session->cursor - session->committed;
	if (offset < 0) {
		if (session->cursor > SCW_BYTES - length || length > -offset) return AVERROR(EIO);
		memcpy(session->patch + session->cursor, bytes, length);
		session->patch_length = FFMAX(session->patch_length, session->cursor + length);
	} else {
		if (offset > session->length || offset > SCW_BYTES - length) return AVERROR(EIO);
		memcpy(session->bytes + offset, bytes, length);
		session->length = FFMAX(session->length, offset + length);
	}
	session->cursor += length;
	return length;
}

static int64_t seek_output(void *opaque, int64_t offset, int mode) {
	EncodeSession *session = opaque;
	const int size = session->committed + session->length;
	if (mode == AVSEEK_SIZE) return size;
	mode &= ~AVSEEK_FORCE;
	if (offset < -size || offset > size) return AVERROR(EINVAL);
	if (mode == SEEK_CUR) offset += session->cursor;
	else if (mode == SEEK_END) offset += size;
	else if (mode != SEEK_SET) return AVERROR(EINVAL);
	if (offset < 0 || offset > size) return AVERROR(EINVAL);
	session->cursor = (int)offset;
	return offset;
}

void scw_stream_close(EncodeSession *session) {
	if (!session) return;
	avformat_free_context(session->format);
	scw_free_io(&session->io);
	avcodec_free_context(&session->codec);
	av_packet_free(&session->packet);
	av_frame_free(&session->frame);
	av_free(session->bytes);
	av_free(session->patch);
	av_free(session);
}

EncodeSession *scw_stream_open(int frames, int channels, int rate, int kbps, int unused) {
	(void)unused;
	if ((channels != 1 && channels != 2) || (rate != 44100 && rate != 48000)
	    || frames < 1 || frames > rate * 3600
	    || (kbps != 64 && kbps != 96 && kbps != 128 && kbps != 160 && kbps != 192)) return NULL;
	av_log_set_level(AV_LOG_QUIET);
	av_max_alloc(16 * SCW_BYTES);
	const AVCodec *encoder = avcodec_find_encoder(AV_CODEC_ID_WMAV2);
	EncodeSession *session = av_mallocz(sizeof(*session));
	if (!session || !encoder) goto fail;
	session->codec = avcodec_alloc_context3(encoder);
	session->packet = av_packet_alloc();
	session->frame = av_frame_alloc();
	session->bytes = av_malloc(SCW_BYTES);
	session->patch = av_mallocz(SCW_BYTES);
	if (!session->codec || !session->frame || !session->packet || !session->bytes || !session->patch
	    || avformat_alloc_output_context2(&session->format, NULL, "asf", NULL) < 0) goto fail;
	AVCodecContext *codec = session->codec;
	av_channel_layout_default(&codec->ch_layout, channels);
	codec->sample_rate = rate;
	codec->sample_fmt = AV_SAMPLE_FMT_FLTP;
	codec->time_base = (AVRational){1, rate};
	codec->bit_rate = kbps * 1000;
	codec->flags |= AV_CODEC_FLAG_BITEXACT;
	session->format->flags |= AVFMT_FLAG_BITEXACT | AVFMT_FLAG_CUSTOM_IO;
	if (avcodec_open2(codec, encoder, NULL) < 0) goto fail;
	session->stream = avformat_new_stream(session->format, NULL);
	if (!session->stream || avcodec_parameters_from_context(session->stream->codecpar, codec) < 0) goto fail;
	session->stream->time_base = codec->time_base;
	AVFrame *frame = session->frame;
	frame->format = codec->sample_fmt;
	frame->sample_rate = rate;
	frame->nb_samples = codec->frame_size;
	if (av_channel_layout_copy(&frame->ch_layout, &codec->ch_layout) < 0
	    || av_frame_get_buffer(frame, 0) < 0) goto fail;
	uint8_t *buffer = av_malloc(SCW_IO_BYTES);
	if (!buffer) goto fail;
	session->io = avio_alloc_context(buffer, SCW_IO_BYTES, 1, session, NULL, write_output, seek_output);
	if (!session->io) {
		av_free(buffer);
		goto fail;
	}
	session->format->pb = session->io;
	if (avformat_write_header(session->format, NULL) < 0) goto fail;
	avio_flush(session->io);
	/* WMA Standard discards two decoded blocks at startup. The first is inherent to the overlap transform. */
	if (session->io->error || !pad_frame(session)) goto fail;
	return session;
fail:
	scw_stream_close(session);
	return NULL;
}

static int encode_frame(EncodeSession *session, AVFrame *frame) {
	if (avcodec_send_frame(session->codec, frame) < 0) return 0;
	int result;
	while ((result = avcodec_receive_packet(session->codec, session->packet)) == 0) {
		AVPacket *packet = session->packet;
		av_packet_rescale_ts(packet, session->codec->time_base, session->stream->time_base);
		packet->stream_index = session->stream->index;
		result = av_interleaved_write_frame(session->format, packet);
		av_packet_unref(packet);
		if (result < 0) return 0;
	}
	return result == AVERROR(EAGAIN) || result == AVERROR_EOF;
}

static int submit_frame(EncodeSession *session) {
	session->frame->pts = session->frames_sent;
	if (!encode_frame(session, session->frame)) return 0;
	session->frames_sent += session->frame->nb_samples;
	session->frame_used = 0;
	return av_frame_make_writable(session->frame) >= 0;
}

int scw_stream_write(EncodeSession *session, const float *input, int frames) {
	if (frames < 1 || frames > SCW_PACKET_FRAMES) return 0;
	const int channels = session->codec->ch_layout.nb_channels;
	for (int offset = 0; offset < frames; offset++) {
		for (int channel = 0; channel < channels; channel++) {
			((float *)session->frame->data[channel])[session->frame_used] = input[offset * channels + channel];
		}
		if (++session->frame_used == session->frame->nb_samples && !submit_frame(session)) return 0;
	}
	avio_flush(session->io);
	return !session->io->error;
}

static int pad_frame(EncodeSession *session) {
	const int channels = session->codec->ch_layout.nb_channels;
	const int remaining = session->frame->nb_samples - session->frame_used;
	for (int channel = 0; channel < channels; channel++) {
		memset((float *)session->frame->data[channel] + session->frame_used, 0, remaining * sizeof(float));
	}
	return submit_frame(session);
}

int scw_stream_finish(EncodeSession *session) {
	if (session->frame_used && !pad_frame(session)) return 0;
	/* A zero block supplies the final overlap. The encoder has no delayed-encoder flush. */
	if (!pad_frame(session) || !encode_frame(session, NULL) || av_write_trailer(session->format) < 0) return 0;
	avio_flush(session->io);
	return !session->io->error && session->patch_length > 0;
}

int scw_stream_read(EncodeSession *session, uint8_t *output, int capacity) {
	const int length = session->length;
	if (length > capacity) return -1;
	memcpy(output, session->bytes, length);
	session->committed += length;
	session->length = 0;
	return length;
}

int scw_stream_patch(EncodeSession *session, uint8_t *output, int capacity) {
	if (session->patch_length > capacity) return -1;
	memcpy(output, session->patch, session->patch_length);
	return session->patch_length;
}

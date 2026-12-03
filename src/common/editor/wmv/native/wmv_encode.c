/* SPDX-License-Identifier: AGPL-3.0-only */

#include <errno.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/log.h>

#define OUTPUT_CAPACITY (8 * 1024 * 1024)
#define PREFIX_CAPACITY (64 * 1024)
#define AVIO_CAPACITY (32 * 1024)
#define AUDIO_PACKET_FRAMES 16384

typedef struct {
	AVCodecContext *codec;
	AVStream *stream;
	AVFrame *frame;
	int64_t submitted;
} Track;

typedef struct {
	AVFormatContext *format;
	AVIOContext *io;
	AVPacket *packet;
	Track video;
	Track audio;
	uint8_t *output;
	uint8_t prefix[PREFIX_CAPACITY];
	int audio_used;
	int length;
	int prefix_length;
	int committed;
	int cursor;
	int64_t audio_input;
	int64_t frame_count;
	int64_t audio_frame_count;
} Session;

typedef struct {
	int code;
	const char *muxer;
	enum AVCodecID video;
	enum AVCodecID audio;
	enum AVPixelFormat pixel;
} Delivery;

static const Delivery deliveries[] = {
	{7, "asf", AV_CODEC_ID_WMV1, AV_CODEC_ID_WMAV2, AV_PIX_FMT_YUV420P},
	{8, "asf", AV_CODEC_ID_WMV2, AV_CODEC_ID_WMAV2, AV_PIX_FMT_YUV420P},
	{11, "h261", AV_CODEC_ID_H261, AV_CODEC_ID_NONE, AV_PIX_FMT_YUV420P},
	{12, "h263", AV_CODEC_ID_H263, AV_CODEC_ID_NONE, AV_PIX_FMT_YUV420P},
	{13, "h263", AV_CODEC_ID_H263P, AV_CODEC_ID_NONE, AV_PIX_FMT_YUV420P},
	{14, "flv", AV_CODEC_ID_FLV1, AV_CODEC_ID_AAC, AV_PIX_FMT_YUV420P},
	{15, "mpeg", AV_CODEC_ID_MPEG1VIDEO, AV_CODEC_ID_MP2, AV_PIX_FMT_YUV420P},
	{16, "vob", AV_CODEC_ID_MPEG2VIDEO, AV_CODEC_ID_MP2, AV_PIX_FMT_YUV420P},
	{17, "avi", AV_CODEC_ID_MJPEG, AV_CODEC_ID_PCM_S16LE, AV_PIX_FMT_YUVJ420P},
	{18, "dv", AV_CODEC_ID_DVVIDEO, AV_CODEC_ID_PCM_S16LE, AV_PIX_FMT_YUV420P},
	{19, "mov", AV_CODEC_ID_JPEG2000, AV_CODEC_ID_PCM_S16LE, AV_PIX_FMT_YUV420P},
	{20, "rm", AV_CODEC_ID_RV10, AV_CODEC_ID_NONE, AV_PIX_FMT_YUV420P},
	{21, "rm", AV_CODEC_ID_RV20, AV_CODEC_ID_NONE, AV_PIX_FMT_YUV420P},
	{22, "mp4", AV_CODEC_ID_MPEG4, AV_CODEC_ID_AAC, AV_PIX_FMT_YUV420P},
};

static const Delivery *delivery_profile(int code) {
	for (size_t index = 0; index < sizeof(deliveries) / sizeof(*deliveries); index++) {
		if (deliveries[index].code == code) return &deliveries[index];
	}
	return NULL;
}

static int write_output(void *opaque, const uint8_t *data, int length) {
	Session *session = opaque;
	if (length < 0 || length > OUTPUT_CAPACITY || session->cursor > INT32_MAX - length) return AVERROR(EINVAL);
	const int offset = session->cursor - session->committed;
	if (offset < 0) {
		if (session->cursor > PREFIX_CAPACITY - length || length > -offset) return AVERROR(EIO);
		memcpy(session->prefix + session->cursor, data, length);
		session->prefix_length = FFMAX(session->prefix_length, session->cursor + length);
	} else {
		if (offset > session->length || offset > OUTPUT_CAPACITY - length) return AVERROR(EIO);
		memcpy(session->output + offset, data, length);
		if (session->cursor < PREFIX_CAPACITY) {
			memcpy(session->prefix + session->cursor, data, FFMIN(length, PREFIX_CAPACITY - session->cursor));
		}
		session->length = FFMAX(session->length, offset + length);
	}
	session->cursor += length;
	return length;
}

static int64_t seek_output(void *opaque, int64_t offset, int mode) {
	Session *session = opaque;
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

static void close_track(Track *track) {
	av_frame_free(&track->frame);
	avcodec_free_context(&track->codec);
}

void scv_close(Session *session) {
	if (!session) return;
	avformat_free_context(session->format);
	if (session->io) av_freep(&session->io->buffer);
	avio_context_free(&session->io);
	av_packet_free(&session->packet);
	close_track(&session->video);
	close_track(&session->audio);
	av_free(session->output);
	av_free(session);
}

void *scv_allocate(size_t size) { return av_malloc(size); }
void scv_free(void *pointer) { av_free(pointer); }

static const AVCodec *init_track(Track *track, enum AVCodecID id) {
	const AVCodec *encoder = avcodec_find_encoder(id);
	if (!encoder) return NULL;
	track->codec = avcodec_alloc_context3(encoder);
	track->frame = av_frame_alloc();
	if (!track->codec || !track->frame) return NULL;
	track->codec->flags |= AV_CODEC_FLAG_BITEXACT;
	track->codec->thread_count = 1;
	return encoder;
}

static int open_track(Session *session, Track *track, const AVCodec *encoder) {
	AVCodecContext *codec = track->codec;
	if (session->format->oformat->flags & AVFMT_GLOBALHEADER) codec->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
	if (avcodec_open2(codec, encoder, NULL) < 0) return 0;
	track->stream = avformat_new_stream(session->format, NULL);
	if (!track->stream || avcodec_parameters_from_context(track->stream->codecpar, codec) < 0) return 0;
	track->stream->time_base = codec->time_base;
	track->stream->avg_frame_rate = codec->framerate;
	return 1;
}

static int open_video(Session *session, const Delivery *delivery, int width, int height, AVRational rate, int bitrate) {
	Track *track = &session->video;
	const AVCodec *encoder = init_track(track, delivery->video);
	if (!encoder) return 0;
	AVCodecContext *codec = track->codec;
	codec->width = width;
	codec->height = height;
	codec->time_base = av_inv_q(rate);
	codec->framerate = rate;
	codec->bit_rate = bitrate;
	codec->gop_size = (rate.num * 2 + rate.den - 1) / rate.den;
	codec->pix_fmt = delivery->pixel;
	codec->color_range = delivery->pixel == AV_PIX_FMT_YUVJ420P ? AVCOL_RANGE_JPEG : AVCOL_RANGE_MPEG;
	codec->colorspace = AVCOL_SPC_SMPTE170M;
	codec->color_primaries = AVCOL_PRI_SMPTE170M;
	codec->color_trc = AVCOL_TRC_BT709;
	if (delivery->video == AV_CODEC_ID_MPEG1VIDEO || delivery->video == AV_CODEC_ID_MPEG2VIDEO) {
		codec->rc_buffer_size = delivery->video == AV_CODEC_ID_MPEG1VIDEO ? 327680 : 1835008;
		codec->rc_max_rate = bitrate;
	}
	if (!open_track(session, track, encoder)) return 0;
	track->frame->format = codec->pix_fmt;
	track->frame->width = width;
	track->frame->height = height;
	track->frame->duration = 1;
	return av_frame_get_buffer(track->frame, 0) >= 0;
}

static int open_audio(Session *session, enum AVCodecID id, int rate, int channels) {
	Track *track = &session->audio;
	const AVCodec *encoder = init_track(track, id);
	if (!encoder) return 0;
	AVCodecContext *codec = track->codec;
	codec->sample_rate = rate;
	codec->sample_fmt = id == AV_CODEC_ID_MP2 || id == AV_CODEC_ID_PCM_S16LE ? AV_SAMPLE_FMT_S16 : AV_SAMPLE_FMT_FLTP;
	codec->time_base = (AVRational){1, rate};
	codec->bit_rate = channels == 1 ? 96000 : 128000;
	av_channel_layout_default(&codec->ch_layout, channels);
	if (!open_track(session, track, encoder)) return 0;
	track->frame->format = codec->sample_fmt;
	track->frame->sample_rate = rate;
	track->frame->nb_samples = codec->frame_size > 0 ? codec->frame_size : 1024;
	/* Shift priming packets before picture zero. The first decoded block starts at zero. */
	track->submitted = id == AV_CODEC_ID_WMAV2 ? -codec->frame_size : 0;
	return av_channel_layout_copy(&track->frame->ch_layout, &codec->ch_layout) >= 0
		&& av_frame_get_buffer(track->frame, 0) >= 0;
}

static int encode_frame(Session *session, Track *track, AVFrame *frame) {
	if (avcodec_send_frame(track->codec, frame) < 0) return 0;
	int result;
	AVPacket *packet = session->packet;
	while ((result = avcodec_receive_packet(track->codec, packet)) == 0) {
		if (packet->duration == 0) {
			packet->duration = track->codec->codec_type == AVMEDIA_TYPE_VIDEO ? 1 : track->codec->frame_size;
		}
		av_packet_rescale_ts(packet, track->codec->time_base, track->stream->time_base);
		packet->stream_index = track->stream->index;
		result = av_interleaved_write_frame(session->format, packet);
		av_packet_unref(packet);
		if (result < 0) return 0;
	}
	return result == AVERROR(EAGAIN) || result == AVERROR_EOF;
}

static int submit_audio(Session *session) {
	Track *track = &session->audio;
	track->frame->pts = track->submitted;
	track->frame->duration = track->frame->nb_samples;
	if (!encode_frame(session, track, track->frame)) return 0;
	track->submitted += track->frame->nb_samples;
	session->audio_used = 0;
	return av_frame_make_writable(track->frame) >= 0;
}

static int pad_audio(Session *session) {
	const Track *track = &session->audio;
	const int start = session->audio_used;
	const int remaining = track->frame->nb_samples - start;
	av_samples_set_silence(track->frame->data, start, remaining, track->codec->ch_layout.nb_channels, track->codec->sample_fmt);
	return submit_audio(session);
}

Session *scv_open(int version, int width, int height, int rate_num, int rate_den, int bitrate, int frames,
	int audio_rate, int channels, int audio_frames) {
	const Delivery *delivery = delivery_profile(version);
	const int wmv = version == 7 || version == 8;
	if (!delivery || width < 2 || width > (version == 16 ? 1920 : 1280) || height < 2 || height > (version == 16 ? 1080 : 720)
	    || width % 2 || height % 2 || rate_den < 1 || rate_den > 1000000
	    || rate_num < rate_den || rate_num > (wmv ? 30 : 60) * rate_den || bitrate < 64000 || bitrate > 8000000
	    || frames < 1 || frames > (int64_t)3600 * rate_num / rate_den
	    || (channels == 0 ? audio_rate != 0 || audio_frames != 0
	        : delivery->audio == AV_CODEC_ID_NONE || channels < 1 || channels > 2 || (audio_rate != 44100 && audio_rate != 48000)
	          || audio_frames < 1 || audio_frames > 3600 * audio_rate)) return NULL;
	av_log_set_level(AV_LOG_QUIET);
	av_max_alloc(32 * 1024 * 1024);
	Session *session = av_mallocz(sizeof(*session));
	if (!session) return NULL;
	session->frame_count = frames;
	session->audio_frame_count = audio_frames;
	session->packet = av_packet_alloc();
	session->output = av_malloc(OUTPUT_CAPACITY);
	if (!session->packet || !session->output
	    || avformat_alloc_output_context2(&session->format, NULL, delivery->muxer, NULL) < 0) goto fail;
	session->format->flags |= AVFMT_FLAG_BITEXACT | AVFMT_FLAG_CUSTOM_IO;
	session->format->avoid_negative_ts = version == 14 ? AVFMT_AVOID_NEG_TS_MAKE_NON_NEGATIVE : AVFMT_AVOID_NEG_TS_DISABLED;
	session->format->max_interleave_delta = AV_TIME_BASE / 2;
	const AVRational rate = {rate_num, rate_den};
	if (!open_video(session, delivery, width, height, rate, bitrate)
	    || (channels && !open_audio(session, delivery->audio, audio_rate, channels))) goto fail;
	// The H.263 elementary muxer uses the family ID. H.263+ writes its own extended picture header.
	if (delivery->video == AV_CODEC_ID_H263P) session->video.stream->codecpar->codec_id = AV_CODEC_ID_H263;
	uint8_t *buffer = av_malloc(AVIO_CAPACITY);
	if (!buffer) goto fail;
	session->io = avio_alloc_context(buffer, AVIO_CAPACITY, 1, session, NULL, write_output, seek_output);
	if (!session->io) {
		av_free(buffer);
		goto fail;
	}
	session->format->pb = session->io;
	if (avformat_write_header(session->format, NULL) < 0) goto fail;
	avio_flush(session->io);
	/* Supply the startup overlap consumed by a WMA Standard decoder. */
	if (session->io->error || (wmv && channels && !pad_audio(session))) goto fail;
	return session;
fail:
	scv_close(session);
	return NULL;
}

/* BT.601 limited-range luma and chroma with a box filter over each 2x2 cell. */
static void convert_rgba(AVFrame *frame, const uint8_t *rgba) {
	const int width = frame->width;
	const int full = frame->format == AV_PIX_FMT_YUVJ420P;
	for (int y = 0; y < frame->height; y += 2) {
		for (int x = 0; x < width; x += 2) {
			int r = 0, g = 0, b = 0;
			for (int dy = 0; dy < 2; dy++) {
				for (int dx = 0; dx < 2; dx++) {
					const uint8_t *pixel = rgba + ((y + dy) * width + x + dx) * 4;
					frame->data[0][(y + dy) * frame->linesize[0] + x + dx] =
						full ? (77 * pixel[0] + 150 * pixel[1] + 29 * pixel[2] + 128) / 256
						: 16 + (66 * pixel[0] + 129 * pixel[1] + 25 * pixel[2] + 128) / 256;
					r += pixel[0];
					g += pixel[1];
					b += pixel[2];
				}
			}
			frame->data[1][y / 2 * frame->linesize[1] + x / 2] =
				full ? av_clip_uint8((131072 - 43 * r - 85 * g + 128 * b + 512) / 1024)
				: (131072 - 38 * r - 74 * g + 112 * b + 512) / 1024;
			frame->data[2][y / 2 * frame->linesize[2] + x / 2] =
				full ? av_clip_uint8((131072 + 128 * r - 107 * g - 21 * b + 512) / 1024)
				: (131072 + 112 * r - 94 * g - 18 * b + 512) / 1024;
		}
	}
}

int scv_video(Session *session, const uint8_t *input, int length) {
	Track *track = &session->video;
	AVFrame *frame = track->frame;
	if (length != frame->width * frame->height * 4 || track->submitted >= session->frame_count
	    || av_frame_make_writable(frame) < 0) return 0;
	convert_rgba(frame, input);
	frame->pts = track->submitted++;
	if (!encode_frame(session, track, frame)) return 0;
	avio_flush(session->io);
	return !session->io->error;
}

int scv_audio(Session *session, const float *input, int frames) {
	const Track *track = &session->audio;
	if (!track->codec || frames < 1 || frames > AUDIO_PACKET_FRAMES
	    || frames > session->audio_frame_count - session->audio_input) return 0;
	const int channels = track->codec->ch_layout.nb_channels;
	for (int frame = 0; frame < frames; frame++) {
		for (int channel = 0; channel < channels; channel++) {
			const float sample = input[frame * channels + channel];
			if (!isfinite(sample)) return 0;
			if (track->codec->sample_fmt == AV_SAMPLE_FMT_S16) {
				((int16_t *)track->frame->data[0])[session->audio_used * channels + channel] =
					av_clip_int16((int)lrintf(av_clipf(sample, -1.0f, 1.0f) * 32768.0f));
			} else ((float *)track->frame->data[channel])[session->audio_used] = sample;
		}
		if (++session->audio_used == track->frame->nb_samples && !submit_audio(session)) return 0;
	}
	session->audio_input += frames;
	avio_flush(session->io);
	return !session->io->error;
}

int scv_finish(Session *session) {
	if (session->video.submitted != session->frame_count || session->audio_input != session->audio_frame_count) return 0;
	Track *audio = &session->audio;
	if (audio->codec) {
		if (session->audio_used && audio->codec->codec_id == AV_CODEC_ID_PCM_S16LE) {
			audio->frame->nb_samples = session->audio_used;
			if (!submit_audio(session)) return 0;
		} else if (session->audio_used && !pad_audio(session)) return 0;
		if (audio->codec->codec_id == AV_CODEC_ID_WMAV2 && !pad_audio(session)) return 0;
		if (!encode_frame(session, audio, NULL)) return 0;
	}
	if (!encode_frame(session, &session->video, NULL) || av_write_trailer(session->format) < 0) return 0;
	avio_flush(session->io);
	return !session->io->error;
}

int scv_read(Session *session, uint8_t *output, int capacity) {
	const int length = session->length;
	if (length > capacity) return -1;
	memcpy(output, session->output, length);
	session->committed += length;
	session->length = 0;
	return length;
}

int scv_prefix(Session *session, uint8_t *output, int capacity) {
	if (session->prefix_length > capacity) return -1;
	memcpy(output, session->prefix, session->prefix_length);
	return session->prefix_length;
}

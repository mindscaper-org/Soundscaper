/* SPDX-License-Identifier: AGPL-3.0-only */

#include "legacy_video_input.h"

#include <limits.h>
#include <stdio.h>
#include <string.h>

#include <libavfilter/avfilter.h>
#include <libavfilter/buffersink.h>
#include <libavfilter/buffersrc.h>
#include <libavutil/opt.h>
#include <libavutil/pixdesc.h>
#include <libswscale/swscale.h>

#define INPUT_LIMIT (32 * 1024 * 1024)
#define OUTPUT_LIMIT (256 * 1024 * 1024)
#define IO_BUFFER 32768
#define PICTURE_PIXELS (1920 * 1080)
#define DURATION_LIMIT 3600

static const AVRational picture_clock = {1, 1000};

// The worker copies each bounded write into its private output. No host paths or descriptors are available.
__attribute__((import_module("env"), import_name("scv_write_ingest")))
extern int scv_write_ingest(const uint8_t *input, int offset, int count);

typedef struct {
	const uint8_t *data;
	int position;
	int length;
} Input;

typedef struct {
	int position;
	int length;
} Output;

typedef struct {
	AVFormatContext *output;
	const AVStream *source;
	AVStream *stream;
	AVCodecContext *decoder;
	AVCodecContext *encoder;
	SwsContext *scaler;
	AVFilterGraph *filter;
	AVFilterContext *filter_input;
	AVFilterContext *filter_output;
	AVFrame *decoded;
	AVFrame *converted;
	AVFrame *deinterlaced;
	AVRational rate;
	int64_t origin;
	int64_t previous_pts;
	int count;
	int raw;
} Picture;

static int input_read(void *opaque, uint8_t *output, int count) {
	Input *input = opaque;
	count = FFMIN(count, input->length - input->position);
	if (count <= 0) return AVERROR_EOF;
	memcpy(output, input->data + input->position, count);
	input->position += count;
	return count;
}

static int output_write(void *opaque, const uint8_t *input, int count) {
	Output *output = opaque;
	if (count < 1 || count > IO_BUFFER || output->position > OUTPUT_LIMIT - count
		|| scv_write_ingest(input, output->position, count) != count) return AVERROR(EIO);
	output->position += count;
	output->length = FFMAX(output->length, output->position);
	return count;
}

static int64_t seek_buffer(int *position, int length, int64_t offset, int mode) {
	if (mode == AVSEEK_SIZE) return length;
	if (offset < -length || offset > length) return AVERROR(EINVAL);
	switch (mode & ~AVSEEK_FORCE) {
		case SEEK_SET: break;
		case SEEK_CUR: offset += *position; break;
		case SEEK_END: offset += length; break;
		default: return AVERROR(EINVAL);
	}
	if (offset < 0 || offset > length) return AVERROR(EINVAL);
	return *position = (int)offset;
}

static int64_t input_seek(void *opaque, int64_t offset, int mode) {
	Input *input = opaque;
	return seek_buffer(&input->position, input->length, offset, mode);
}

static int64_t output_seek(void *opaque, int64_t offset, int mode) {
	Output *output = opaque;
	return seek_buffer(&output->position, output->length, offset, mode);
}

static AVIOContext *custom_io(void *opaque, int write) {
	uint8_t *buffer = av_malloc(IO_BUFFER);
	if (!buffer) return NULL;
	AVIOContext *io = avio_alloc_context(buffer, IO_BUFFER, write, opaque, write ? NULL : input_read,
		write ? output_write : NULL, write ? output_seek : input_seek);
	if (!io) av_free(buffer);
	return io;
}

static void free_io(AVIOContext **io) {
	if (*io) av_freep(&(*io)->buffer);
	avio_context_free(io);
}

static int deny_io(AVFormatContext *format, AVIOContext **io, const char *path, int flags, AVDictionary **options) {
	return AVERROR(EACCES);
}

static int admitted_picture(enum AVCodecID id) {
	switch (id) {
		case AV_CODEC_ID_H261: case AV_CODEC_ID_H263: case AV_CODEC_ID_H263P: case AV_CODEC_ID_FLV1:
		case AV_CODEC_ID_MPEG1VIDEO: case AV_CODEC_ID_MPEG2VIDEO: case AV_CODEC_ID_MJPEG: case AV_CODEC_ID_DVVIDEO:
		case AV_CODEC_ID_JPEG2000: case AV_CODEC_ID_RV10: case AV_CODEC_ID_RV20: case AV_CODEC_ID_RV30:
		case AV_CODEC_ID_RV40: case AV_CODEC_ID_MPEG4: case AV_CODEC_ID_WMV1: case AV_CODEC_ID_WMV2: return 1;
		default: return 0;
	}
}

AVCodecContext *scv_editing_decoder(const AVStream *stream) {
	const AVCodec *codec = avcodec_find_decoder(stream->codecpar->codec_id);
	if (!codec) return NULL;
	AVCodecContext *decoder = avcodec_alloc_context3(codec);
	if (!decoder) return NULL;
	decoder->thread_count = 1;
	decoder->max_pixels = PICTURE_PIXELS * 2;
	decoder->pkt_timebase = stream->time_base;
	if (avcodec_parameters_to_context(decoder, stream->codecpar) < 0 || avcodec_open2(decoder, codec, NULL) < 0) {
		avcodec_free_context(&decoder);
	}
	return decoder;
}

int scv_editing_stream(AVFormatContext *output, AVCodecContext *encoder, const AVCodec *codec, AVStream **stream) {
	if (output->oformat->flags & AVFMT_GLOBALHEADER) encoder->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
	encoder->thread_count = 1;
	int result = avcodec_open2(encoder, codec, NULL);
	if (result < 0) return result;
	*stream = avformat_new_stream(output, NULL);
	if (!*stream) return AVERROR(ENOMEM);
	(*stream)->time_base = encoder->time_base;
	(*stream)->avg_frame_rate = encoder->framerate;
	(*stream)->sample_aspect_ratio = encoder->sample_aspect_ratio;
	return avcodec_parameters_from_context((*stream)->codecpar, encoder);
}

int scv_editing_encode(AVFormatContext *output, AVCodecContext *encoder, AVStream *stream, const AVFrame *frame) {
	int result = avcodec_send_frame(encoder, frame);
	if (result < 0) return result;
	AVPacket *packet = av_packet_alloc();
	if (!packet) return AVERROR(ENOMEM);
	while ((result = avcodec_receive_packet(encoder, packet)) >= 0) {
		packet->stream_index = stream->index;
		av_packet_rescale_ts(packet, encoder->time_base, stream->time_base);
		result = av_interleaved_write_frame(output, packet);
		if (result < 0) break;
	}
	av_packet_free(&packet);
	return result == AVERROR(EAGAIN) || result == AVERROR_EOF ? 0 : result;
}

static int picture_open(Picture *picture, AVFormatContext *input, const AVStream *source, AVFormatContext *output) {
	picture->output = output;
	picture->source = source;
	const char *format = input->iformat->name;
	picture->raw = !strcmp(format, "h261") || !strcmp(format, "h263")
		|| !strcmp(format, "mpegvideo") || !strcmp(format, "m4v") || !strcmp(format, "mjpeg");
	picture->rate = av_guess_frame_rate(input, (AVStream *)source, NULL);
	if (!strcmp(format, "h261")) picture->rate = (AVRational){30000, 1001};
	if (!strcmp(format, "h263")) {
		const AVRational header_rate = source->codecpar->framerate;
		picture->rate = header_rate.num > 0 && header_rate.den > 0 ? header_rate : (AVRational){30000, 1001};
	}
	if (picture->rate.num < 1 || picture->rate.den < 1 || av_q2d(picture->rate) < 1 || av_q2d(picture->rate) > 60) {
		return AVERROR_INVALIDDATA;
	}
	picture->origin = source->start_time != AV_NOPTS_VALUE ? source->start_time : 0;
	picture->previous_pts = -1;
	picture->decoder = scv_editing_decoder(source);
	const AVCodec *vp9 = avcodec_find_encoder_by_name("libvpx-vp9");
	picture->encoder = avcodec_alloc_context3(vp9);
	picture->decoded = av_frame_alloc();
	picture->converted = av_frame_alloc();
	picture->deinterlaced = av_frame_alloc();
	if (!picture->decoder || !vp9 || !picture->encoder || !picture->decoded || !picture->converted || !picture->deinterlaced) {
		return AVERROR(ENOMEM);
	}
	const int width = picture->decoder->width;
	const int height = picture->decoder->height;
	if (width < 2 || height < 2 || width > 1920 || height > 1080 || (int64_t)width * height > PICTURE_PIXELS) {
		return AVERROR_INVALIDDATA;
	}
	const AVPacketSideData *rotation = av_packet_side_data_get(source->codecpar->coded_side_data,
		source->codecpar->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
	if (rotation) return AVERROR_INVALIDDATA;
	AVCodecContext *encoder = picture->encoder;
	encoder->time_base = picture_clock;
	encoder->framerate = picture->rate;
	encoder->width = width;
	encoder->height = height;
	encoder->pix_fmt = AV_PIX_FMT_YUV420P;
	encoder->gop_size = 30;
	encoder->sample_aspect_ratio = av_guess_sample_aspect_ratio(input, (AVStream *)source, NULL);
	encoder->color_primaries = picture->decoder->color_primaries;
	encoder->color_trc = picture->decoder->color_trc;
	encoder->colorspace = picture->decoder->colorspace;
	encoder->color_range = AVCOL_RANGE_MPEG;
	if (av_opt_set(encoder->priv_data, "lossless", "1", 0) < 0
		|| av_opt_set(encoder->priv_data, "lag-in-frames", "0", 0) < 0
		|| av_opt_set(encoder->priv_data, "cpu-used", "5", 0) < 0) return AVERROR(EINVAL);
	const int result = scv_editing_stream(output, encoder, vp9, &picture->stream);
	if (result < 0) return result;
	picture->converted->format = encoder->pix_fmt;
	picture->converted->width = width;
	picture->converted->height = height;
	return av_frame_get_buffer(picture->converted, 32);
}

static int picture_write(Picture *picture, const AVFrame *frame) {
	AVFrame *output = picture->converted;
	int result = av_frame_make_writable(output);
	if (result < 0) return result;
	picture->scaler = sws_getCachedContext(picture->scaler, frame->width, frame->height, frame->format,
		output->width, output->height, output->format, SWS_BICUBIC, NULL, NULL, NULL);
	if (!picture->scaler) return AVERROR(ENOMEM);
	const int *matrix = sws_getCoefficients(frame->colorspace == AVCOL_SPC_UNSPECIFIED ? SWS_CS_DEFAULT : frame->colorspace);
	result = sws_setColorspaceDetails(picture->scaler, matrix, frame->color_range == AVCOL_RANGE_JPEG,
		matrix, 0, 0, 1 << 16, 1 << 16);
	if (result < 0) return result;
	result = sws_scale(picture->scaler, (const uint8_t *const *)frame->data, frame->linesize, 0, frame->height,
		output->data, output->linesize);
	if (result != output->height) return AVERROR_INVALIDDATA;
	output->pts = frame->pts;
	output->duration = frame->duration;
	return scv_editing_encode(picture->output, picture->encoder, picture->stream, output);
}

static int picture_deinterlace_open(Picture *picture, const AVFrame *frame) {
	picture->filter = avfilter_graph_alloc();
	if (!picture->filter) return AVERROR(ENOMEM);
	picture->filter->nb_threads = 1;
	char settings[160];
	const AVRational aspect = frame->sample_aspect_ratio.num > 0 ? frame->sample_aspect_ratio : (AVRational){1, 1};
	snprintf(settings, sizeof(settings), "video_size=%dx%d:pix_fmt=%d:time_base=1/1000:pixel_aspect=%d/%d",
		frame->width, frame->height, frame->format, aspect.num, aspect.den);
	AVFilterContext *yadif = NULL;
	int result = avfilter_graph_create_filter(&picture->filter_input, avfilter_get_by_name("buffer"),
		"picture", settings, NULL, picture->filter);
	if (result < 0) return result;
	result = avfilter_graph_create_filter(&yadif, avfilter_get_by_name("yadif"),
		"deinterlace", "mode=send_frame:parity=auto:deint=interlaced", NULL, picture->filter);
	if (result < 0) return result;
	result = avfilter_graph_create_filter(&picture->filter_output, avfilter_get_by_name("buffersink"),
		"progressive", NULL, NULL, picture->filter);
	if (result < 0) return result;
	result = avfilter_link(picture->filter_input, 0, yadif, 0);
	if (result >= 0) result = avfilter_link(yadif, 0, picture->filter_output, 0);
	return result < 0 ? result : avfilter_graph_config(picture->filter, NULL);
}

static int picture_deinterlace(Picture *picture, AVFrame *frame) {
	int result = av_buffersrc_add_frame_flags(picture->filter_input, frame, AV_BUFFERSRC_FLAG_KEEP_REF);
	if (result < 0) return result;
	AVFrame *filtered = picture->deinterlaced;
	const AVRational filtered_clock = av_buffersink_get_time_base(picture->filter_output);
	while ((result = av_buffersink_get_frame(picture->filter_output, filtered)) >= 0) {
		filtered->pts = av_rescale_q(filtered->pts, filtered_clock, picture_clock);
		filtered->duration = av_rescale_q(filtered->duration, filtered_clock, picture_clock);
		result = picture_write(picture, filtered);
		av_frame_unref(filtered);
		if (result < 0) return result;
	}
	return result == AVERROR(EAGAIN) || result == AVERROR_EOF ? 0 : result;
}

static int picture_receive(Picture *picture, AVFrame *frame) {
	const AVPixFmtDescriptor *pixel = av_pix_fmt_desc_get(frame->format);
	const enum AVCodecID id = picture->decoder->codec_id;
	const int profile = picture->decoder->profile;
	if (frame->width != picture->encoder->width || frame->height != picture->encoder->height
		|| frame->color_trc == AVCOL_TRC_SMPTE2084 || frame->color_trc == AVCOL_TRC_ARIB_STD_B67
		|| !pixel || (pixel->flags & AV_PIX_FMT_FLAG_ALPHA)
		|| (id == AV_CODEC_ID_MJPEG && profile != AV_PROFILE_MJPEG_HUFFMAN_BASELINE_DCT)
		|| (id == AV_CODEC_ID_MPEG4 && profile != AV_PROFILE_MPEG4_SIMPLE && profile != AV_PROFILE_MPEG4_ADVANCED_SIMPLE)) {
		return AVERROR_INVALIDDATA;
	}
	const AVRational cadence = av_inv_q(picture->rate);
	const int ordinal = picture->count++;
	const int64_t nominal_pts = av_rescale_q(ordinal, cadence, picture_clock);
	const int64_t nominal_end = av_rescale_q(ordinal + 1, cadence, picture_clock);
	const AVRational source_clock = picture->source->time_base;
	const int64_t pts = picture->raw || frame->best_effort_timestamp == AV_NOPTS_VALUE ? nominal_pts
		: av_rescale_q(av_sat_sub64(frame->best_effort_timestamp, picture->origin), source_clock, picture_clock);
	if (pts <= picture->previous_pts || pts > DURATION_LIMIT * 1000LL || ordinal >= DURATION_LIMIT * 60) {
		return AVERROR_INVALIDDATA;
	}
	picture->previous_pts = pts;
	frame->pts = pts;
	frame->duration = !picture->raw && frame->duration > 0
		? FFMAX(1, av_rescale_q(frame->duration, source_clock, picture_clock)) : nominal_end - nominal_pts;
	if (frame->duration > 1000) return AVERROR_INVALIDDATA;
	if (!picture->filter && (frame->flags & AV_FRAME_FLAG_INTERLACED)) {
		const int result = picture_deinterlace_open(picture, frame);
		if (result < 0) return result;
	}
	return picture->filter ? picture_deinterlace(picture, frame) : picture_write(picture, frame);
}

static int picture_decode(Picture *picture, const AVPacket *packet) {
	int result = avcodec_send_packet(picture->decoder, packet);
	if (result < 0) return result;
	while ((result = avcodec_receive_frame(picture->decoder, picture->decoded)) >= 0) {
		result = picture_receive(picture, picture->decoded);
		av_frame_unref(picture->decoded);
		if (result < 0) return result;
	}
	if (result != AVERROR(EAGAIN) && result != AVERROR_EOF) return result;
	if (packet) return 0;
	if (!picture->count) return AVERROR_INVALIDDATA;
	if (picture->filter && (result = picture_deinterlace(picture, NULL)) < 0) return result;
	return scv_editing_encode(picture->output, picture->encoder, picture->stream, NULL);
}

static void picture_close(Picture *picture) {
	sws_freeContext(picture->scaler);
	avfilter_graph_free(&picture->filter);
	avcodec_free_context(&picture->decoder);
	avcodec_free_context(&picture->encoder);
	av_frame_free(&picture->decoded);
	av_frame_free(&picture->converted);
	av_frame_free(&picture->deinterlaced);
}

int scv_ingest(const uint8_t *source, int length, int picture_only) {
	if (!source || length < 1 || length > INPUT_LIMIT || (picture_only != 0 && picture_only != 1)) return -1;
	av_log_set_level(AV_LOG_QUIET);
	Input input_bytes = {source, 0, length};
	Output output_bytes = {0};
	Picture picture = {0};
	ScvEditingAudio *audio = NULL;
	AVIOContext *in = custom_io(&input_bytes, 0);
	AVIOContext *out = custom_io(&output_bytes, 1);
	AVFormatContext *input = avformat_alloc_context();
	AVFormatContext *output = NULL;
	AVPacket *packet = av_packet_alloc();
	int result = -1;
	if (!in || !out || !input || !packet) goto finish;
	input->pb = in;
	input->flags |= AVFMT_FLAG_CUSTOM_IO;
	input->io_open = deny_io;
	input->probesize = FFMIN(length, 1024 * 1024);
	input->max_streams = 16;
	input->max_analyze_duration = 5 * AV_TIME_BASE;
	input->max_probe_packets = 512;
	if (avformat_open_input(&input, NULL, NULL, NULL) < 0 || avformat_find_stream_info(input, NULL) < 0) goto finish;
	const int video = av_find_best_stream(input, AVMEDIA_TYPE_VIDEO, -1, -1, NULL, 0);
	if (video < 0 || input->streams[video]->disposition & AV_DISPOSITION_ATTACHED_PIC
		|| !admitted_picture(input->streams[video]->codecpar->codec_id)) goto finish;
	result = -2;
	if (avformat_alloc_output_context2(&output, NULL, "webm", NULL) < 0 || !output) goto finish;
	output->pb = out;
	output->flags |= AVFMT_FLAG_CUSTOM_IO | AVFMT_FLAG_BITEXACT;
	output->max_interleave_delta = AV_TIME_BASE;
	if (picture_open(&picture, input, input->streams[video], output) < 0) goto finish;
	const int sound = picture_only ? -1 : av_find_best_stream(input, AVMEDIA_TYPE_AUDIO, -1, video, NULL, 0);
	if (sound >= 0) {
		result = -3;
		const int64_t origin = av_rescale_q(picture.origin, picture.source->time_base, (AVRational){1, 48000});
		audio = scv_editing_audio_open(output, input->streams[sound], origin);
		if (!audio) goto finish;
	}
	result = -4;
	if (avformat_write_header(output, NULL) < 0) goto finish;
	int read;
	while ((read = av_read_frame(input, packet)) >= 0) {
		int decoded = 0;
		if (packet->stream_index == video) decoded = picture_decode(&picture, packet);
		else if (audio && packet->stream_index == sound) decoded = scv_editing_audio_decode(audio, packet);
		const int picture_packet = packet->stream_index == video;
		av_packet_unref(packet);
		if (decoded < 0) { result = picture_packet ? -5 : -6; goto finish; }
	}
	if (read != AVERROR_EOF) goto finish;
	if (picture_decode(&picture, NULL) < 0) { result = -5; goto finish; }
	if (audio && scv_editing_audio_decode(audio, NULL) < 0) { result = -6; goto finish; }
	if (av_write_trailer(output) < 0 || out->error < 0) goto finish;
	result = output_bytes.length;
finish:
	av_packet_free(&packet);
	scv_editing_audio_close(audio);
	picture_close(&picture);
	avformat_free_context(output);
	avformat_close_input(&input);
	free_io(&in);
	free_io(&out);
	return result;
}

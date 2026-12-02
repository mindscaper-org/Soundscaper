// SPDX-License-Identifier: AGPL-3.0-only
#pragma once

extern "C" {
#include <libavfilter/avfilter.h>
#include <libavfilter/buffersink.h>
#include <libavfilter/buffersrc.h>
}

#include <array>
#include <cerrno>
#include <cstdio>

namespace framescaper::media {

class ingest_deinterlace final {
public:
	~ingest_deinterlace() {
		av_frame_free(&frame_);
		avfilter_graph_free(&graph_);
	}

	template<typename Require, typename Consume>
	void submit(AVFrame* input, const AVRational time_base, Require require, Consume consume) {
		if (graph_ == nullptr) initialize(*input, time_base, require);
		require(av_buffersrc_add_frame_flags(source_, input, AV_BUFFERSRC_FLAG_KEEP_REF), "Deinterlace the editing picture");
		while (true) {
			const auto status = av_buffersink_get_frame(sink_, frame_);
			if (status == AVERROR(EAGAIN) || status == AVERROR_EOF) break;
			require(status, "Receive a progressive editing picture");
			const auto filtered_base = av_buffersink_get_time_base(sink_);
			frame_->pts = av_rescale_q(frame_->pts, filtered_base, time_base);
			frame_->duration = av_rescale_q(frame_->duration, filtered_base, time_base);
			consume(*frame_);
			av_frame_unref(frame_);
		}
	}

private:
	template<typename Require>
	void initialize(const AVFrame& input, const AVRational base, Require require) {
		graph_ = avfilter_graph_alloc();
		frame_ = av_frame_alloc();
		if (graph_ == nullptr || frame_ == nullptr) require(AVERROR(ENOMEM), "Allocate deinterlacing");
		graph_->nb_threads = 1;
		std::array<char, 160> parameters{};
		const auto aspect = input.sample_aspect_ratio.num > 0 ? input.sample_aspect_ratio : AVRational{1, 1};
		std::snprintf(parameters.data(), parameters.size(), "video_size=%dx%d:pix_fmt=%d:time_base=%d/%d:pixel_aspect=%d/%d",
			input.width, input.height, input.format, base.num, base.den, aspect.num, aspect.den);
		AVFilterContext* yadif = nullptr;
		require(avfilter_graph_create_filter(&source_, avfilter_get_by_name("buffer"), "picture",
			parameters.data(), nullptr, graph_), "Open the editing picture filter input");
		require(avfilter_graph_create_filter(&yadif, avfilter_get_by_name("yadif"), "deinterlace",
			"mode=send_frame:parity=auto:deint=interlaced", nullptr, graph_), "Open the editing deinterlacer");
		require(avfilter_graph_create_filter(&sink_, avfilter_get_by_name("buffersink"), "progressive",
			nullptr, nullptr, graph_), "Open the editing picture filter output");
		require(avfilter_link(source_, 0, yadif, 0), "Link the input deinterlacer");
		require(avfilter_link(yadif, 0, sink_, 0), "Link the progressive editing output");
		require(avfilter_graph_config(graph_, nullptr), "Configure deinterlacing");
	}

	AVFilterGraph* graph_{};
	AVFilterContext* source_{};
	AVFilterContext* sink_{};
	AVFrame* frame_{};
};

} // namespace framescaper::media

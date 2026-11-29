# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_warp_source source destination)
	# Offline segment rendering primes Signalsmith so the rendered output starts
	# at the source boundary. Realtime processing keeps its existing input demand.
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/timestretch/tracktion_TimeStretch.h"
		"8714b1c76395b671f77cf8d91e3f8686bdc8ed3d1b1f38faf20e9f7c992328ee"
		"    int getFramesNeeded() const;"
		[=[    int getFramesNeeded() const;

    /** Source frames needed to prime offline output, or -1 when block demand exceeds the reader limit. */
    int getPrerollFrames (int maxFramesPerRead, int* inputLatency = nullptr) const;
    void preroll (const float* const* inChannels, int frames);]=])
	set(stretch "modules/tracktion_engine/timestretch/tracktion_TimeStretch.cpp")
	soundscaper_read_tracktion_source("${source}" "${stretch}"
		"b2a3ca555d7817dc6e3faf0c5e4daf28adf472288e22010ebf2ecace01e06aa9" code)
	string(REPLACE "    virtual int getLatencySamples() const { return 0; }"
		[=[    virtual int getLatencySamples() const { return 0; }
    virtual int getPrerollFrames (int, int*) const { return 0; }
    virtual void preroll (const float* const*, int) {}]=] code "${code}")
	string(REPLACE "    int getMaxFramesNeeded() const override\n    {\n        return stretch.inputLatency() + stretch.outputLatency();"
		[=[    int getPrerollFrames (int maxFramesPerRead, int* inputLatency) const override
    {
        const auto demand = std::round (samplesPerOutputBuffer / speedRatio);
        if (! (demand >= 1.0f && demand <= maxFramesPerRead))
            return -1;
        if (inputLatency != nullptr)
            *inputLatency = stretch.inputLatency();
        return stretch.outputSeekLength (1.0f / speedRatio);
    }

    void preroll (const float* const* inChannels, int frames) override { stretch.outputSeek (inChannels, frames); }

    int getMaxFramesNeeded() const override
    {
        return stretch.inputLatency() + stretch.outputLatency();]=] code "${code}")
	string(REPLACE "int TimeStretcher::getFramesNeeded() const"
		[=[int TimeStretcher::getPrerollFrames (int maxFramesPerRead, int* inputLatency) const
{
    return stretcher != nullptr ? stretcher->getPrerollFrames (maxFramesPerRead, inputLatency) : 0;
}

void TimeStretcher::preroll (const float* const* inChannels, int frames)
{
    if (stretcher != nullptr)
        stretcher->preroll (inChannels, frames);
}

int TimeStretcher::getFramesNeeded() const]=] code "${code}")
	# Use the clip's existing formant option for the bundled Signalsmith backend.
	string(REPLACE "TimeStretcher::Mode mode, bool realtime)"
		"TimeStretcher::Mode mode, bool realtime, bool preserveFormants)"
		code "${code}")
	string(REPLACE "        const bool splitComputation = realtime;"
		"        stretch.setFormantFactor (1.0f, preserveFormants);\n        const bool splitComputation = realtime;"
		code "${code}")
	string(REPLACE [=[            juce::ignoreUnused (options);
            stretcher = std::make_unique<SignalsmithStretcher> (sourceSampleRate, samplesPerBlock, numChannels,
                                                                mode, realtime);]=]
		[=[            stretcher = std::make_unique<SignalsmithStretcher> (sourceSampleRate, samplesPerBlock, numChannels,
                                                                mode, realtime, options.preserveFormants);]=]
		code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${stretch}" CONTENT "${code}" @ONLY)

	# The original file belongs to Soundscaper's project, so there may be no
	# Tracktion Project item from which to read its format before the proxy exists.
	set(warp_job "modules/tracktion_engine/model/clips/tracktion_WarpTimeRenderJob.h")
	soundscaper_read_tracktion_source("${source}" "${warp_job}"
		"00d85b2dca993464f99df47f1174538623553bfa0fd204295f456fce51cba8c7" code)
	string(REPLACE "protected:\n    bool setUpRender() override"
		[=[    static std::unique_ptr<AudioClipBase::ProxyRenderingInfo> prepareRenderingInfo (AudioClipBase& clip, const AudioFile& source)
    {
        const auto mode = clip.getTimeStretchMode();
        auto& warp = clip.getWarpTimeManager();
        auto info = std::make_unique<AudioClipBase::ProxyRenderingInfo>();
        info->audioSegmentList = AudioSegmentList::create (clip, warp, source.getInfo(), clip.getLoopInfo());
        info->clipTime = { {}, warp.getWarpEndMarkerTime() };
        info->speedRatio = 1.0;
        info->mode = mode != TimeStretcher::disabled && mode != TimeStretcher::ara ? mode : TimeStretcher::defaultMode;
        return info;
    }

protected:
    bool setUpRender() override]=] code "${code}")
	string(REPLACE [=[        auto tm = clip.getTimeStretchMode();
        proxyInfo = std::make_unique<AudioClipBase::ProxyRenderingInfo>();
        proxyInfo->audioSegmentList  = AudioSegmentList::create (clip);
        proxyInfo->clipTime          = { {}, clip.getWarpTimeManager().getWarpEndMarkerTime() };
        proxyInfo->speedRatio        = 1.0;
        proxyInfo->mode              = (tm != TimeStretcher::disabled && tm != TimeStretcher::ara)
                                         ? tm : TimeStretcher::defaultMode;]=]
		"        proxyInfo = prepareRenderingInfo (clip, source);" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${warp_job}" CONTENT "${code}" @ONLY)
endfunction()

function(soundscaper_patch_tracktion_warp_segments input output)
	set(code "${input}")
	# The detached Edit shares the same warp renderer and cancellation contract.
	string(REPLACE "juce::ThreadPoolJob* const& job, std::atomic<float>& progress) const"
		"juce::ThreadPoolJob* const& job, std::atomic<float>& progress, const std::atomic_bool* cancelled) const"
		code "${code}")
	string(REPLACE "if (job != nullptr && job->shouldExit())"
		"if ((job != nullptr && job->shouldExit()) || (cancelled != nullptr && cancelled->load()))"
		code "${code}")
	string(REPLACE "        if (reader != nullptr)\n        {\n            auto sampleRange = segment.getSampleRange();"
		[=[        // Use Soundscaper's supported WAV import rate bounds before initialising the stretcher.
        if (! (fileInfo.sampleRate >= 8000.0 && fileInfo.sampleRate <= 192000.0))
            reader = nullptr;

        if (reader != nullptr)
        {
            auto sampleRange = segment.getSampleRange();]=] code "${code}")
	string(REPLACE [=[            timestretcher.setSpeedAndPitch ((float) (1.0 / segment.getStretchRatio()),
                                            segment.getTranspose());
        }
    }

    void renderNextBlock]=] [=[            const auto ratio = segment.getStretchRatio();
            if (! std::isfinite (ratio) || ratio <= 0.0f
                || ! timestretcher.setSpeedAndPitch (1.0f / ratio, segment.getTranspose()))
            {
                reader = nullptr;
                return;
            }

            // AudioFileCache::Reader requires each read to stay below its 48k read-ahead.
            constexpr int maxFramesPerRead = 47999;
            const auto preroll = timestretcher.getPrerollFrames (maxFramesPerRead);
            if (preroll < 0)
            {
                reader = nullptr;
                return;
            }

            if (preroll > 0)
            {
                AudioScratchBuffer scratch (numChannelsToUse, preroll);
                scratch.buffer.clear();
                const auto channels = ChannelConfiguration::canonical (numChannelsToUse);
                for (int offset = 0; offset < preroll;)
                {
                    const auto count = std::min (maxFramesPerRead, preroll - offset);
                    if (! reader->readSamples (count, scratch.buffer, channels, offset, channels, 5000))
                    {
                        reader = nullptr;
                        return;
                    }
                    offset += count;
                }
                timestretcher.preroll (scratch.buffer.getArrayOfReadPointers(), preroll);
            }
        }
    }

    bool isReady() const { return reader != nullptr && timestretcher.isInitialised(); }

    void renderNextBlock]=] code "${code}")
	string(REPLACE [=[    for (auto& segment : audioSegmentList->getSegments())
        segments.add (new StretchSegment (engine, sourceFile, *this, sampleRate, segment));]=]
		[=[    for (auto& segment : audioSegmentList->getSegments())
    {
        if ((job != nullptr && job->shouldExit()) || (cancelled != nullptr && cancelled->load()))
            return false;
        if (! segments.add (new StretchSegment (engine, sourceFile, *this, sampleRate, segment))->isReady())
            return false;
    }]=] code "${code}")
	set(${output} "${code}" PARENT_SCOPE)
endfunction()

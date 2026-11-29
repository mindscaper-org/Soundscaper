# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_patch_tracktion_working_clock input output)
	string(REPLACE "#include \"soundscaper_split_stretch.inc\""
		"#include \"soundscaper_split_stretch.inc\"\n#include \"soundscaper_working_clock.inc\""
		code "${input}")
	string(REPLACE "sourceInfo.numChannels, sourceInfo.sampleRate,"
		"sourceInfo.numChannels, proxyInfo != nullptr ? proxyInfo->outputSampleRate (sourceInfo.sampleRate) : sourceInfo.sampleRate,"
		code "${code}")
	string(REPLACE "    p->options = elastiqueProOptions;"
		"    p->options = elastiqueProOptions;\n    p->workingSampleRate = soundscaper_working_clock::requestedRate (*this);"
		code "${code}")
	string(REPLACE "    auto needsPlainStretch ="
		"    if (const auto rate = soundscaper_working_clock::requestedRate (*this); rate > 0.0)\n        hash ^= static_cast<HashCode> (rate) * 2088545921;\n\n    auto needsPlainStretch ="
		code "${code}")
	string(REPLACE "    auto sampleRate = sourceFile.getSampleRate();"
		"    const auto sampleRate = outputSampleRate (sourceFile.getSampleRate());"
		code "${code}")
	string(REPLACE "            timestretcher.initialise (fileInfo.sampleRate, outputBufferSize, numChannelsToUse,"
		[=[            if (sampleRate > fileInfo.sampleRate)
            {
                if (! segment.isFollowedBySilence() || sampleRange.isEmpty())
                {
                    reader = nullptr;
                    return;
                }
                workingInput.emplace (sampleRange, fileInfo.sampleRate, sampleRate);
            }

            timestretcher.initialise (sampleRate, outputBufferSize, numChannelsToUse,]=] code "${code}")
	string(REPLACE "            const auto preroll = timestretcher.getPrerollFrames (maxFramesPerRead);"
		[=[            int inputLatency = 0;
            const auto preroll = timestretcher.getPrerollFrames (maxFramesPerRead, &inputLatency);
            if (workingInput)
                workingInput->setLeadingSilence (inputLatency);]=] code "${code}")
	string(REPLACE "                const auto channels = ChannelConfiguration::canonical (numChannelsToUse);\n"
		"" code "${code}")
	string(REPLACE "reader->readSamples (count, scratch.buffer, channels, offset, channels, 5000)"
		"readInput (count, scratch.buffer, offset)" code "${code}")
	string(REPLACE "    bool isReady() const { return reader != nullptr && timestretcher.isInitialised(); }"
		[=[    bool readInput (int frames, juce::AudioBuffer<float>& buffer, int offset)
    {
        if (workingInput)
            return workingInput->read (*reader, buffer, offset, frames);

        const auto channels = ChannelConfiguration::canonical (numChannelsToUse);
        return reader->readSamples (frames, buffer, channels, offset, channels, 5000);
    }

    bool isReady() const { return reader != nullptr && timestretcher.isInitialised() && ! workingInputFailed; }]=] code "${code}")
	string(REPLACE [=[            auto bufferChannels = ChannelConfiguration::canonical (numChannelsToUse);
            auto sourceChannelsToUse = bufferChannels;

            if (needed > 0)
            {
               #if JUCE_DEBUG
                jassert (reader->readSamples (needed, scratch.buffer, bufferChannels, 0, sourceChannelsToUse, 5000));
               #else
                reader->readSamples (needed, scratch.buffer, bufferChannels, 0, sourceChannelsToUse, 5000);
               #endif
            }]=]
		[=[            if (needed > 0 && ! readInput (needed, scratch.buffer, 0))
            {
                jassertfalse;
                workingInputFailed = workingInput.has_value();
            }]=] code "${code}")
	string(REPLACE "    AudioFileInfo fileInfo;\n    AudioFileCache::Reader::Ptr reader;"
		"    AudioFileInfo fileInfo;\n    AudioFileCache::Reader::Ptr reader;\n    std::optional<soundscaper_working_clock::Input> workingInput;\n    bool workingInputFailed = false;"
		code "${code}")
	string(REPLACE "            s->renderNextBlock (buffer, editTime, samplesPerBlock);"
		[=[        {
            s->renderNextBlock (buffer, editTime, samplesPerBlock);
            if (! s->isReady())
                return false;
        }]=] code "${code}")
	set(${output} "${code}" PARENT_SCOPE)
endfunction()

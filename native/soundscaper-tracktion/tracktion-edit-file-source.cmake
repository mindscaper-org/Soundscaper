# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_edit_files source destination)
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/model/edit/tracktion_EditFileOperations.h"
		"80a60b815aa6a02bbfe38c8d1a6507508cb24e86bbdb058551b730968f7c01f9"
		[=[    bool writeToFile (const juce::File&, bool writeQuickBinaryVersion);]=]
		[=[    bool writeToFile (const juce::File&, bool writeQuickBinaryVersion);

    // Hosts that own the Edit files can publish XML without opening a ProjectManager snapshot.
    static bool writeStandaloneXml (Edit&, const juce::File&, const std::function<void (juce::int64)>& checkXmlSize);]=])

	set(edit_file "modules/tracktion_engine/model/edit/tracktion_EditFileOperations.cpp")
	soundscaper_read_tracktion_source("${source}" "${edit_file}"
		"35d860cf315935251fd132ee094d0cdac3bdee26cb5063f872890c85b6778305" original)
	string(REPLACE
		[=[bool EditFileOperations::writeToFile (const juce::File& file, bool writeQuickBinaryVersion)]=]
		[=[static bool writeEditStateXml (const juce::ValueTree& state, const juce::File& file,
                               const std::function<void (juce::int64)>& checkXmlSize)
{
    const auto xml = state.createXml();
    if (xml == nullptr)
        return false;

    juce::MemoryOutputStream bytes;
    xml->writeTo (bytes, {});
    const auto byteCount = static_cast<juce::int64> (bytes.getDataSize());
    if (checkXmlSize)
        checkXmlSize (byteCount);

    juce::TemporaryFile staging (file);
    const auto& path = staging.getFile();
    {
        juce::FileOutputStream out (path, 0);
        if (! out.openedOk() || ! out.write (bytes.getData(), bytes.getDataSize()))
            return false;
        out.flush();
        if (out.getStatus().failed() || path.getSize() != byteCount)
            return false;
    }

    return staging.overwriteTargetFileWithTemporary();
}

bool EditFileOperations::writeStandaloneXml (Edit& edit, const juce::File& file,
                                             const std::function<void (juce::int64)>& checkXmlSize)
{
    TRACKTION_ASSERT_MESSAGE_THREAD
    if (! file.hasWriteAccess() || file.isDirectory())
        return false;

    edit.flushState();
    return writeEditStateXml (edit.state, file, checkXmlSize);
}

bool EditFileOperations::writeToFile (const juce::File& file, bool writeQuickBinaryVersion)]=]
		code "${original}")
	if(code STREQUAL original)
		message(FATAL_ERROR "The Tracktion standalone XML writer patch no longer matches")
	endif()

	# Keep size-checked atomic publication on the general XML path as well.
	string(REPLACE [=[
            if (auto xml = edit.state.createXml())
                ok = xml->writeTo (file);

            jassert (ok);
]=] [=[
            ok = writeEditStateXml (edit.state, file, {});
]=] changed "${code}")
	if(changed STREQUAL code)
		message(FATAL_ERROR "The Tracktion atomic XML writer patch no longer matches")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${edit_file}" CONTENT "${changed}" @ONLY)
endfunction()

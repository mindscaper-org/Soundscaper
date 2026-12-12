# SPDX-License-Identifier: AGPL-3.0-only

# JUCE 9.0.1 constructs the LADSPA handle before applying the opened stream rate.
# Pass that rate to instantiate in the build copy of the authenticated module.
function(soundscaper_write_juce_ladspa_module source_module build_module)
	set(backend format_types/juce_LADSPAPluginFormatHeadless.cpp)
	set(module juce_audio_processors_headless.cpp)
	file(SHA256 "${source_module}/${backend}" backend_digest)
	file(SHA256 "${source_module}/${module}" module_digest)
	if(NOT backend_digest STREQUAL "60a0451d36047130fbdbe607d170f28658ab9b5de71a3644013417240e32fef5"
		OR NOT module_digest STREQUAL "db9bb50b2bb9112db69cb74ecfb0bb64588c975d0176f8107ddc433692a6dc44")
		message(FATAL_ERROR "The authenticated JUCE LADSPA source has changed. Requalify the opened sample-rate patch.")
	endif()
	set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
		"${source_module}/${backend}" "${source_module}/${module}")
	file(READ "${source_module}/${backend}" code)
	string(REPLACE "LADSPAPluginInstance (const LADSPAModuleHandle::Ptr& m)"
		"LADSPAPluginInstance (const LADSPAModuleHandle::Ptr& m, double sampleRate)" code "${code}")
	set(old_instantiation [=[
        const auto sampleRate = getSampleRate() > 0 ? getSampleRate()
                                                    : 44100.0;

        handle = plugin->instantiate (plugin, (uint32) sampleRate);
]=])
	set(new_instantiation [=[
        handle = plugin->instantiate (plugin, (uint32) (sampleRate > 0 ? sampleRate : 44100.0));
]=])
	string(FIND "${code}" "${old_instantiation}" position)
	if(position LESS 0)
		message(FATAL_ERROR "The authenticated JUCE LADSPA instantiation does not match the build patch")
	endif()
	string(REPLACE "${old_instantiation}" "${new_instantiation}" code "${code}")
	string(REPLACE "new LADSPAPluginInstance (module)" "new LADSPAPluginInstance (module, sampleRate)" code "${code}")
	file(GENERATE OUTPUT "${build_module}/${backend}" CONTENT "${code}")
	file(READ "${source_module}/${module}" module_code)
	string(REPLACE "<juce_audio_processors_headless/${backend}>" "\"${backend}\"" module_code "${module_code}")
	file(GENERATE OUTPUT "${build_module}/${module}" CONTENT "${module_code}")
endfunction()

function(soundscaper_use_juce_ladspa_rate source_module build_module)
	soundscaper_write_juce_ladspa_module("${source_module}" "${build_module}")
	set(module juce_audio_processors_headless.cpp)
	get_target_property(sources juce_audio_processors_headless INTERFACE_SOURCES)
	file(REAL_PATH "${source_module}/${module}" expected_source)
	set(original_sources)
	foreach(candidate IN LISTS sources)
		file(REAL_PATH "${candidate}" candidate_path)
		if(candidate_path STREQUAL expected_source)
			list(APPEND original_sources "${candidate}")
		endif()
	endforeach()
	if(NOT original_sources)
		message(FATAL_ERROR "The authenticated JUCE headless processor module has an unexpected build source")
	endif()
	list(REMOVE_ITEM sources ${original_sources})
	list(APPEND sources "${build_module}/${module}")
	set_property(TARGET juce_audio_processors_headless PROPERTY INTERFACE_SOURCES "${sources}")
	target_include_directories(juce_audio_processors_headless INTERFACE "${source_module}")
endfunction()

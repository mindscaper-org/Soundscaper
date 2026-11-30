cmake_minimum_required(VERSION 3.22)
project(SoundscaperTracktion VERSION 0.1.0 LANGUAGES C CXX)

if(NOT EXISTS "${SOUNDSCAPER_TRACKTION_SOURCE}/CMakeLists.txt")
	message(FATAL_ERROR "SOUNDSCAPER_TRACKTION_SOURCE must name the provisioned Tracktion source")
endif()
if(NOT EXISTS "${SOUNDSCAPER_TRACKTION_JUCE_SOURCE}/CMakeLists.txt")
	message(FATAL_ERROR "SOUNDSCAPER_TRACKTION_JUCE_SOURCE must name the provisioned JUCE source")
endif()
if(WIN32 AND (NOT SOUNDSCAPER_ASIO_ROOT OR NOT EXISTS "${SOUNDSCAPER_ASIO_ROOT}/common/iasiodrv.h"
		OR NOT EXISTS "${SOUNDSCAPER_ASIO_ROOT}/common/asio.h" OR NOT EXISTS "${SOUNDSCAPER_ASIO_ROOT}/common/asiosys.h"))
	message(FATAL_ERROR "Windows Tracktion builds require SOUNDSCAPER_ASIO_ROOT to name the authenticated ASIO SDK")
endif()

set(TE_ADD_EXAMPLES OFF CACHE BOOL "" FORCE)
add_subdirectory("${SOUNDSCAPER_TRACKTION_JUCE_SOURCE}" juce EXCLUDE_FROM_ALL)
include(tracktion-source.cmake)
include(juce-wave-source.cmake)
soundscaper_use_juce_wave_reader("${SOUNDSCAPER_TRACKTION_JUCE_SOURCE}" "${CMAKE_CURRENT_BINARY_DIR}/juce-wave-source")
set(tracktion_build_source "${CMAKE_CURRENT_BINARY_DIR}/tracktion-source")
soundscaper_prepare_tracktion_source("${SOUNDSCAPER_TRACKTION_SOURCE}" "${tracktion_build_source}")
add_subdirectory("${tracktion_build_source}" tracktion EXCLUDE_FROM_ALL)

find_program(SOUNDSCAPER_TRACKTION_RUSTC NAMES rustc REQUIRED)
set(dsp_dir "${CMAKE_CURRENT_SOURCE_DIR}/dsp")
set(dsp_sources "${dsp_dir}/lib.rs" "${dsp_dir}/bass_treble.rs" "${dsp_dir}/noise_gate.rs" "${dsp_dir}/classic_filter.rs" "${dsp_dir}/audacity_modulation.rs" "${dsp_dir}/bitcrusher.rs" "${dsp_dir}/curve.rs" "${dsp_dir}/fade.rs" "${dsp_dir}/fader.rs" "${dsp_dir}/filter.rs"
	"${dsp_dir}/audacity_distortion.rs" "${dsp_dir}/audacity_dynamics.rs" "${dsp_dir}/audacity_reverb.rs" "${dsp_dir}/band_dynamics.rs" "${dsp_dir}/click_removal.rs" "${dsp_dir}/gate.rs"
	"${dsp_dir}/fir_equalizer.rs" "${dsp_dir}/graphic_eq_curve.rs"
	"${dsp_dir}/auto_duck.rs"
	"${dsp_dir}/dynamics_lookahead.rs" "${dsp_dir}/dynamics_true_peak.rs" "${dsp_dir}/hum_removal.rs" "${dsp_dir}/playback_effect.rs"
	"${dsp_dir}/multi_tap_delay.rs" "${dsp_dir}/noise_reduction.rs" "${dsp_dir}/spectral_fft.rs"
	"${dsp_dir}/pitch_correction.rs"
	"${dsp_dir}/room_response.rs" "${dsp_dir}/saved_compressor.rs" "${dsp_dir}/saved_limiter.rs" "${dsp_dir}/tremolo.rs"
	"${dsp_dir}/upsample.rs" "${dsp_dir}/vocoder.rs" "${dsp_dir}/warp.rs" "${dsp_dir}/wave_reverse.rs" "${dsp_dir}/rust-toolchain.toml")
set(dsp_object "${CMAKE_CURRENT_BINARY_DIR}/soundscaper_dsp${CMAKE_CXX_OUTPUT_EXTENSION}")
add_custom_command(OUTPUT "${dsp_object}"
	COMMAND "${SOUNDSCAPER_TRACKTION_RUSTC}" --edition=2021 --crate-type=lib --emit=obj -Copt-level=3 -Cpanic=abort
		-o "${dsp_object}" lib.rs
	WORKING_DIRECTORY "${dsp_dir}"
	DEPENDS ${dsp_sources} VERBATIM)
set_source_files_properties("${dsp_object}" PROPERTIES EXTERNAL_OBJECT TRUE GENERATED TRUE)

set(peq_dir "${CMAKE_CURRENT_SOURCE_DIR}/../../src/common/editor/parametric-eq/native")
set(peq_sources "${peq_dir}/parametric_eq_configuration.cpp" "${peq_dir}/parametric_eq_design.cpp"
	"${peq_dir}/parametric_eq_processing.cpp")
include(staffpad-source.cmake)
set(staffpad_build_source "${CMAKE_CURRENT_BINARY_DIR}/staffpad-source")
soundscaper_prepare_staffpad("${CMAKE_CURRENT_SOURCE_DIR}/../../src/common/editor/staffpad" "${staffpad_build_source}")
set(staffpad_sources session_staffpad_pitch.cpp "${staffpad_build_source}/pffft/pffft.c" "${staffpad_build_source}/StaffPad/FourierTransform_pffft.cpp"
	"${staffpad_build_source}/StaffPad/TimeAndPitch.cpp" "${staffpad_build_source}/FormantShifter.cpp")
set_source_files_properties(${staffpad_sources} PROPERTIES COMPILE_DEFINITIONS "STAFFPAD_SCALAR_ONLY=1;PFFFT_SIMD_DISABLE=1")

# Link the pinned engine once for the native peer and the C++ session test.
add_library(soundscaper_tracktion_session STATIC
	session.cpp session_paging.cpp session_automation.cpp session_range.cpp session_clipboard.cpp session_transport.cpp session_recording.cpp
	session_device.cpp session_live_input.cpp session_spectral_output.cpp session_effects.cpp session_midi_audition.cpp session_gate.cpp session_bitcrusher.cpp
	session_tremolo.cpp session_parametric_eq.cpp session_rack_inserts.cpp session_routing.cpp session_media.cpp project_archive.cpp
	${peq_sources} ${staffpad_sources} "${dsp_object}")
if(MSVC)
	set_source_files_properties(${peq_sources} ${staffpad_sources} PROPERTIES COMPILE_OPTIONS "/fp:strict")
else()
	set_source_files_properties(${peq_sources} ${staffpad_sources} PROPERTIES COMPILE_OPTIONS "-ffp-contract=off")
endif()
target_compile_features(soundscaper_tracktion_session PUBLIC cxx_std_20)
target_compile_definitions(soundscaper_tracktion_session PUBLIC
	JUCE_GLOBAL_MODULE_SETTINGS_INCLUDED=1
	JUCE_STANDALONE_APPLICATION=1
	JUCE_USE_CURL=0
	JUCE_WEB_BROWSER=0
	JUCE_MODAL_LOOPS_PERMITTED=0
	TRACKTION_ENABLE_TIMESTRETCH_SIGNALSMITH=1)
target_include_directories(soundscaper_tracktion_session PUBLIC
	"${CMAKE_CURRENT_SOURCE_DIR}"
	"${peq_dir}"
	"${SOUNDSCAPER_TRACKTION_JUCE_SOURCE}/modules")
target_include_directories(soundscaper_tracktion_session PRIVATE "${staffpad_build_source}" "${staffpad_build_source}/pffft")
target_link_libraries(soundscaper_tracktion_session PRIVATE tracktion::tracktion_engine)
if(WIN32)
	target_compile_definitions(soundscaper_tracktion_session PUBLIC JUCE_ASIO=1 JUCE_ASIO_USE_EXTERNAL_SDK=1)
	target_include_directories(soundscaper_tracktion_session PRIVATE "${SOUNDSCAPER_ASIO_ROOT}/common")
elseif(CMAKE_SYSTEM_NAME STREQUAL "Linux")
	target_link_libraries(soundscaper_tracktion_session PRIVATE atomic)
	include(pipewire-transport.cmake)
	soundscaper_add_pipewire(soundscaper_tracktion_session)
endif()

add_executable(soundscaper_tracktion_peer peer_main.cpp peer_commands.cpp peer_effects.cpp)
target_link_libraries(soundscaper_tracktion_peer PRIVATE soundscaper_tracktion_session)

include(CTest)
if(BUILD_TESTING)
	set(dsp_test "${CMAKE_CURRENT_BINARY_DIR}/soundscaper_dsp_test${CMAKE_EXECUTABLE_SUFFIX}")
	add_custom_command(OUTPUT "${dsp_test}"
		COMMAND "${SOUNDSCAPER_TRACKTION_RUSTC}" --edition=2021 --test -o "${dsp_test}" lib.rs
		WORKING_DIRECTORY "${dsp_dir}"
		DEPENDS ${dsp_sources} VERBATIM)
	add_custom_target(soundscaper_dsp_tests ALL DEPENDS "${dsp_test}")
	add_test(NAME soundscaper_tracktion_dsp COMMAND "${dsp_test}")
	add_executable(soundscaper_tracktion_session_test tests/session_test.cpp)
	target_include_directories(soundscaper_tracktion_session_test PRIVATE "${tracktion_build_source}/modules")
	target_link_libraries(soundscaper_tracktion_session_test PRIVATE soundscaper_tracktion_session)
	add_test(NAME soundscaper_tracktion_session COMMAND soundscaper_tracktion_session_test)

	find_program(SOUNDSCAPER_TRACKTION_NODE node REQUIRED)
	function(add_tracktion_peer_tests name)
		add_test(NAME "${name}"
			COMMAND "${CMAKE_COMMAND}" -E env "SOUNDSCAPER_TRACKTION_TEST_PEER=$<TARGET_FILE:soundscaper_tracktion_peer>"
				"${SOUNDSCAPER_TRACKTION_NODE}" --import tsx --test --test-concurrency=1 ${ARGN})
		set_tests_properties("${name}" PROPERTIES WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/../.." TIMEOUT 30)
	endfunction()
	add_tracktion_peer_tests(soundscaper_tracktion_peer
		native/soundscaper-tracktion/tests/peer_test.ts native/soundscaper-tracktion/tests/clipboard_peer_test.ts
		native/soundscaper-tracktion/tests/automation_peer_test.ts)
	add_tracktion_peer_tests(soundscaper_tracktion_peer_projects native/soundscaper-tracktion/tests/import_peer_test.ts)
	set(multichannel_rack_cases "^Tracktion renders the multichannel ")
	set(routing_cases native/soundscaper-tracktion/tests/routing_peer_test.ts)
	add_tracktion_peer_tests(soundscaper_tracktion_peer_multichannel
		"--test-name-pattern=${multichannel_rack_cases}" "${routing_cases}")
	add_tracktion_peer_tests(soundscaper_tracktion_peer_routing
		"--test-skip-pattern=${multichannel_rack_cases}" "${routing_cases}")
	add_tracktion_peer_tests(soundscaper_tracktion_peer_render
		native/soundscaper-tracktion/tests/render_peer_test.ts native/soundscaper-tracktion/tests/parametric_eq_peer_test.ts
		native/soundscaper-tracktion/tests/offline_effect_peer_test.ts native/soundscaper-tracktion/tests/plugin_library_test.ts)
	add_tracktion_peer_tests(soundscaper_tracktion_peer_generated_midi
		native/soundscaper-tracktion/tests/generated_midi_peer_test.ts)
	add_tracktion_peer_tests(soundscaper_tracktion_peer_devices
		native/soundscaper-tracktion/tests/pipewire_output_test.ts native/soundscaper-tracktion/tests/live_input_peer_test.ts
		native/soundscaper-tracktion/tests/hosted_output_peer_test.ts)
	set_tests_properties(soundscaper_tracktion_peer soundscaper_tracktion_peer_devices PROPERTIES RESOURCE_LOCK tracktion_test_audio)
	add_test(NAME soundscaper_tracktion_audio_queue
		COMMAND "${SOUNDSCAPER_TRACKTION_NODE}" --import tsx --test native/soundscaper-tracktion/tests/audio_queue_test.ts)
	set_tests_properties(soundscaper_tracktion_audio_queue PROPERTIES
		WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/../.." TIMEOUT 30)
endif()

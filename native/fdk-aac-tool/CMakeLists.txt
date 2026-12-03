# SPDX-License-Identifier: MIT
cmake_minimum_required(VERSION 3.20)
project(fdk_aac_tool LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded")

# Keep the input source intact and build the restricted static library.
find_package(Git REQUIRED)
if(NOT IS_ABSOLUTE "${FDK_AAC_SOURCE}" OR NOT EXISTS "${FDK_AAC_SOURCE}/libAACdec/src/aacdecoder.cpp")
    message(FATAL_ERROR "FDK_AAC_SOURCE must point to the extracted FDK AAC 2.0.3 source")
endif()
file(REAL_PATH "${FDK_AAC_SOURCE}" upstream_source)
cmake_path(IS_PREFIX upstream_source "${CMAKE_CURRENT_BINARY_DIR}" NORMALIZE build_inside_source)
if(build_inside_source)
    message(FATAL_ERROR "Use a build directory outside the FDK AAC source tree")
endif()
set(restricted_source "${CMAKE_CURRENT_BINARY_DIR}/fdk-source")
cmake_path(IS_PREFIX restricted_source "${upstream_source}" NORMALIZE source_inside_copy)
if(source_inside_copy)
    message(FATAL_ERROR "FDK_AAC_SOURCE must be outside the build-local source copy")
endif()
file(REMOVE_RECURSE "${restricted_source}")
file(MAKE_DIRECTORY "${restricted_source}")
file(COPY "${upstream_source}/" DESTINATION "${restricted_source}")
set(profile_patch "${CMAKE_CURRENT_SOURCE_DIR}/aac-lc-he-v1.patch")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${profile_patch}")
execute_process(
    COMMAND "${CMAKE_COMMAND}" -E env "GIT_CEILING_DIRECTORIES=${CMAKE_CURRENT_BINARY_DIR}"
        "${GIT_EXECUTABLE}" apply "${profile_patch}"
    WORKING_DIRECTORY "${restricted_source}"
    COMMAND_ERROR_IS_FATAL ANY
)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "Build the standalone codec with static FDK AAC" FORCE)
add_subdirectory("${restricted_source}" fdk-aac EXCLUDE_FROM_ALL)
add_executable(fdk-aac-tool main.cpp)
target_link_libraries(fdk-aac-tool PRIVATE FDK-AAC::fdk-aac)
if(MSVC)
    target_compile_definitions(fdk-aac-tool PRIVATE _CRT_SECURE_NO_WARNINGS)
endif()
install(TARGETS fdk-aac-tool RUNTIME DESTINATION .)

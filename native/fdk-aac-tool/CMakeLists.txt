# SPDX-License-Identifier: MIT
cmake_minimum_required(VERSION 3.20)
project(fdk_aac_tool LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded")

# Build the pinned upstream library statically and install only the frontend.
set(BUILD_SHARED_LIBS OFF CACHE BOOL "Build the standalone codec with static FDK AAC" FORCE)
add_subdirectory("${FDK_AAC_SOURCE}" fdk-aac EXCLUDE_FROM_ALL)
add_executable(fdk-aac-tool main.cpp)
target_link_libraries(fdk-aac-tool PRIVATE FDK-AAC::fdk-aac)
if(MSVC)
    target_compile_definitions(fdk-aac-tool PRIVATE _CRT_SECURE_NO_WARNINGS)
endif()
install(TARGETS fdk-aac-tool RUNTIME DESTINATION .)

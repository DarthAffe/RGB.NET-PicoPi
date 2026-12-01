# The tests of the parts of the firmware that don't need the pico-sdk, built for the host under AddressSanitizer (and UndefinedBehaviorSanitizer where there is one).
# The protocol core is tested in RGB.NET, its copy here is compared to it in CI.
# cmake -S Tests -B <build dir> && cmake --build <build dir> --config Release && ctest --test-dir <build dir> -C Release --output-on-failure
cmake_minimum_required(VERSION 3.15)
project(RGBNetPicoPiTests LANGUAGES C)

set(CMAKE_C_STANDARD 99)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS OFF)

set(FIRMWARE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../Firmware")

add_executable(configuration_tests test_configuration.c "${FIRMWARE_DIR}/configuration.c" "${FIRMWARE_DIR}/rgbnet_protocol.c")
target_include_directories(configuration_tests PRIVATE "${FIRMWARE_DIR}")

if(MSVC)
    # the sanitizer doesn't go with the runtime checks of debug builds
    string(REPLACE "/RTC1" "" CMAKE_C_FLAGS_DEBUG "${CMAKE_C_FLAGS_DEBUG}")
    target_compile_options(configuration_tests PRIVATE /W4 /WX /utf-8 /fsanitize=address /Zi)
    target_link_options(configuration_tests PRIVATE /INCREMENTAL:NO /DEBUG)

    # the runtime of the sanitizer lies next to the compiler, the tests need it next to them
    get_filename_component(MSVC_BIN_DIR "${CMAKE_C_COMPILER}" DIRECTORY)
    file(GLOB ASAN_RUNTIME "${MSVC_BIN_DIR}/clang_rt.asan_dynamic-*.dll")
    add_custom_command(TARGET configuration_tests POST_BUILD COMMAND "${CMAKE_COMMAND}" -E copy_if_different ${ASAN_RUNTIME} "$<TARGET_FILE_DIR:configuration_tests>")
else()
    target_compile_options(configuration_tests PRIVATE -Wall -Wextra -Wpedantic -Werror -g -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all)
    target_link_options(configuration_tests PRIVATE -fsanitize=address,undefined)
endif()

enable_testing()
add_test(NAME configuration COMMAND configuration_tests)

cmake_minimum_required( VERSION 3.24 )

project( autoeda-engine LANGUAGES C CXX )

# Independent AutoEDA engine module. KiCad C++ stays untouched in the submodule;
# all new code lives in this module's adapter/command layer. Emscripten is a
# build-time tool only and its version is declared in versions.json, never
# compiled into the WASM binary.

if( NOT EMSCRIPTEN )
    message( FATAL_ERROR "autoeda-engine must be configured with the Emscripten toolchain" )
endif()

set( AUTOEDA_VERSIONS_FILE "${CMAKE_CURRENT_SOURCE_DIR}/versions.json" )
file( READ "${AUTOEDA_VERSIONS_FILE}" AUTOEDA_VERSIONS_JSON )
string( JSON AUTOEDA_DECLARED_EMSCRIPTEN GET "${AUTOEDA_VERSIONS_JSON}" emscripten )
string( JSON AUTOEDA_DECLARED_KICAD GET "${AUTOEDA_VERSIONS_JSON}" kicad )
string( JSON AUTOEDA_DECLARED_ENGINE GET "${AUTOEDA_VERSIONS_JSON}" engine )
string( JSON AUTOEDA_DECLARED_API GET "${AUTOEDA_VERSIONS_JSON}" api )

if( NOT "${EMSCRIPTEN_VERSION}" STREQUAL "${AUTOEDA_DECLARED_EMSCRIPTEN}" )
    message( FATAL_ERROR "Emscripten version mismatch: declared ${AUTOEDA_DECLARED_EMSCRIPTEN}, found ${EMSCRIPTEN_VERSION}" )
endif()

if( NOT KICAD_SOURCE )
    get_filename_component( KICAD_SOURCE "${CMAKE_CURRENT_SOURCE_DIR}/../kicad-source" ABSOLUTE )
endif()

if( NOT EXISTS "${KICAD_SOURCE}/libs/sexpr/sexpr.cpp" )
    message( FATAL_ERROR "kicad-source not found at ${KICAD_SOURCE}; run git submodule update --init kicad-source" )
endif()

file( READ "${KICAD_SOURCE}/cmake/KiCadVersion.cmake" AUTOEDA_KICAD_VERSION_SOURCE )
string( REGEX MATCH "set\\([ \t]*KICAD_SEMANTIC_VERSION[ \t]+\"([^\"]+)\"[ \t]*\\)" _ "${AUTOEDA_KICAD_VERSION_SOURCE}" )
set( AUTOEDA_ACTUAL_KICAD_VERSION "${CMAKE_MATCH_1}" )

if( NOT "${AUTOEDA_ACTUAL_KICAD_VERSION}" STREQUAL "${AUTOEDA_DECLARED_KICAD}" )
    message( FATAL_ERROR "KiCad source version mismatch: declared ${AUTOEDA_DECLARED_KICAD}, found ${AUTOEDA_ACTUAL_KICAD_VERSION}" )
endif()

message( STATUS "AutoEDA engine ${AUTOEDA_DECLARED_ENGINE} (ABI ${AUTOEDA_DECLARED_API}): KiCad ${AUTOEDA_ACTUAL_KICAD_VERSION}, Emscripten ${EMSCRIPTEN_VERSION}" )

set( AUTOEDA_ENGINE_DIST "${CMAKE_CURRENT_SOURCE_DIR}/dist" )
set( CMAKE_RUNTIME_OUTPUT_DIRECTORY "${AUTOEDA_ENGINE_DIST}" )

# Build adapter + the real KiCad common slice used by the document-object
# command bus and kimath probe. KiCad upstream sources remain unchanged.
set( AUTOEDA_GAL_SOURCES
    "${KICAD_SOURCE}/common/gal/color4d.cpp"
    "${KICAD_SOURCE}/common/gal/gal_display_options.cpp"
    "${KICAD_SOURCE}/common/gal/graphics_abstraction_layer.cpp"
    "${KICAD_SOURCE}/common/gal/hidpi_gl_canvas.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/antialiasing.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/cached_container.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/cached_container_gpu.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/cached_container_ram.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/gl_resources.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/gpu_manager.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/noncached_container.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/opengl_compositor.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/opengl_gal.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/shader.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/utils.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/vertex_container.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/vertex_item.cpp"
    "${KICAD_SOURCE}/common/gal/opengl/vertex_manager.cpp"
)

add_executable( autoeda_engine
    "${KICAD_SOURCE}/libs/kimath/src/math/vector2.cpp"
    "${KICAD_SOURCE}/libs/kimath/src/math/util.cpp"
    "${KICAD_SOURCE}/libs/kimath/src/geometry/eda_angle.cpp"
    "${KICAD_SOURCE}/libs/kimath/src/geometry/seg.cpp"
    "${KICAD_SOURCE}/libs/kimath/src/geometry/line.cpp"
    "${KICAD_SOURCE}/libs/kimath/src/trigo.cpp"
    "${KICAD_SOURCE}/libs/core/observable.cpp"
    "${KICAD_SOURCE}/common/page_info.cpp"
    "${KICAD_SOURCE}/common/kicad_gl/gl_context_mgr.cpp"
    ${AUTOEDA_GAL_SOURCES}
    "${CMAKE_CURRENT_SOURCE_DIR}/build/generated/gal_shaders.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/api/engine_api.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/api/command_bus.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/api/gal_canvas.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat/compat.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat/wx_gl.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat/glu_tess.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat/gal_link_compat.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat/gal_gl_draw_compat.cpp"
)

# src/compat/ is this module's self-contained headless wxBase/stream layer; the
# engine build never includes kicad-wasm/ (that module keeps its own wxshim).
target_include_directories( autoeda_engine PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat"
    "${CMAKE_CURRENT_SOURCE_DIR}/build/generated"
    "${KICAD_SOURCE}/common"
    "${KICAD_SOURCE}/common/gal/opengl"
    "${KICAD_SOURCE}/resources/bitmaps_png"
    "${KICAD_SOURCE}/libs/kiplatform/include"
    "${KICAD_SOURCE}/libs/kimath/include"
    "${KICAD_SOURCE}/include"
    "${KICAD_SOURCE}/libs/core/include"
    "${KICAD_SOURCE}/thirdparty/clipper2/Clipper2Lib/include"
    "${KICAD_SOURCE}/thirdparty/fmt/include"
    "${KICAD_SOURCE}/thirdparty/magic_enum/magic_enum"
    "${KICAD_SOURCE}/thirdparty/nlohmann_json"
)

set( AUTOEDA_PRELUDE_SOURCES
    "${KICAD_SOURCE}/common/page_info.cpp"
    "${KICAD_SOURCE}/common/kicad_gl/gl_context_mgr.cpp"
    ${AUTOEDA_GAL_SOURCES}
    "${CMAKE_CURRENT_SOURCE_DIR}/src/api/command_bus.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/api/gal_canvas.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat/compat.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat/wx_gl.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat/glu_tess.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat/gal_link_compat.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/compat/gal_gl_draw_compat.cpp"
)

set_source_files_properties(
    ${AUTOEDA_PRELUDE_SOURCES}
    PROPERTIES COMPILE_OPTIONS "-include;${CMAKE_CURRENT_SOURCE_DIR}/src/compat/ae_wx_prelude.h"
)

target_compile_definitions( autoeda_engine PRIVATE FMT_HEADER_ONLY=1 )

target_compile_options( autoeda_engine PRIVATE
    -std=c++20
    -fwasm-exceptions
    -Wall
    -Wno-unused-function
)

set_target_properties( autoeda_engine PROPERTIES SUFFIX ".js" )

target_link_options( autoeda_engine PRIVATE
    -fwasm-exceptions
    -O2
    -sMODULARIZE=1
    -sEXPORT_NAME=createAutoedaEngine
    -sENVIRONMENT=web,worker,node
    -sALLOW_MEMORY_GROWTH=1
    -sSTACK_SIZE=1048576
    -sMIN_WEBGL_VERSION=2
    -sMAX_WEBGL_VERSION=2
    -sLEGACY_GL_EMULATION=1
    -sOFFSCREENCANVAS_SUPPORT=1
    -sEXPORTED_FUNCTIONS=_ae_engine_abi,_ae_engine_probe_json,_ae_command_json,_malloc,_free
    -sEXPORTED_RUNTIME_METHODS=ccall,cwrap,UTF8ToString,stringToUTF8,lengthBytesUTF8,HEAPU8
)

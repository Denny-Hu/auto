cmake_minimum_required( VERSION 3.24 )

project( kicad-wasm LANGUAGES C CXX )

# kicad-wasm compiles selected KiCad C++ sources to WebAssembly with Emscripten.
#
# Rules:
#   * The Emscripten toolchain is supplied by build.ps1 via CMAKE_TOOLCHAIN_FILE.
#   * kicad-source/ is an untouched git submodule; any future compatibility patch
#     belongs in kicad-wasm/patches/ and is applied to a build copy.
#   * wxWidgets GUI is replaced by the small headless shim in src/wxshim/.
#   * Single-threaded WASM: the single engine lives in one browser Web Worker (ADR 0005).

if( NOT EMSCRIPTEN )
    message( FATAL_ERROR "kicad-wasm must be configured with the Emscripten toolchain; see kicad-wasm/README.md" )
endif()

if( NOT KICAD_SOURCE )
    get_filename_component( KICAD_SOURCE "${CMAKE_CURRENT_SOURCE_DIR}/../kicad-source" ABSOLUTE )
endif()

if( NOT EXISTS "${KICAD_SOURCE}/libs/sexpr/sexpr.cpp" )
    message( FATAL_ERROR "kicad-source not found at ${KICAD_SOURCE}; run git submodule update --init kicad-source" )
endif()

set( KICAD_WASM_DIST "${CMAKE_CURRENT_SOURCE_DIR}/dist" )
set( CMAKE_RUNTIME_OUTPUT_DIRECTORY "${KICAD_WASM_DIST}" )

# M0: KiCad libs/sexpr S-expression parser -> kicad_wasm.js + kicad_wasm.wasm.
# The upstream sexpr sources are compiled unchanged; wx dependencies are provided
# by src/wxshim (UTF-8 std::string-backed wxString and minimal file/debug types).
add_executable( kicad_wasm
    "${KICAD_SOURCE}/libs/sexpr/sexpr.cpp"
    "${KICAD_SOURCE}/libs/sexpr/sexpr_parser.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/src/api/sexpr_api.cpp"
)

target_include_directories( kicad_wasm PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}/src/wxshim"
    "${KICAD_SOURCE}/libs/sexpr/include"
    "${KICAD_SOURCE}/include"
    "${KICAD_SOURCE}/thirdparty/fmt/include"
)

target_compile_definitions( kicad_wasm PRIVATE FMT_HEADER_ONLY=1 )

target_compile_options( kicad_wasm PRIVATE
    -std=c++20
    -fwasm-exceptions
    -Wall
    -Wno-unused-function
)

set_target_properties( kicad_wasm PROPERTIES SUFFIX ".js" )

target_link_options( kicad_wasm PRIVATE
    -fwasm-exceptions
    -O2
    -sMODULARIZE=1
    -sEXPORT_NAME=createKicadWasm
    -sENVIRONMENT=web,worker,node
    -sALLOW_MEMORY_GROWTH=1
    -sSTACK_SIZE=1048576
    -sEXPORTED_FUNCTIONS=_kw_wasm_version,_kw_sexpr_parse,_kw_sexpr_stats_json,_kw_sexpr_dump,_kw_sexpr_release,_kw_sexpr_last_error,_malloc,_free
    -sEXPORTED_RUNTIME_METHODS=ccall,cwrap,UTF8ToString,stringToUTF8,lengthBytesUTF8,HEAPU8
)
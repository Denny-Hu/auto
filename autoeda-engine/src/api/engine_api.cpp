// SPDX-License-Identifier: GPL-3.0-or-later
//
// autoeda_engine: independent AutoEDA engine module adapter.
// Version metadata is declarative (versions.json) and is deliberately NOT
// compiled into this binary. This probe links real KiCad kimath code so the
// skeleton proves that the new target executes C++ core logic in WASM.

#include <emscripten/emscripten.h>

#include <geometry/seg.h>
#include <math/vector2d.h>

#include <string>

namespace
{
std::string g_probe;
}

extern "C"
{
EMSCRIPTEN_KEEPALIVE int ae_engine_abi()
{
    return 1;
}

EMSCRIPTEN_KEEPALIVE const char* ae_engine_probe_json()
{
    const SEG axis( VECTOR2I( 0, 0 ), VECTOR2I( 100, 0 ) );
    const int distance = axis.Distance( VECTOR2I( 40, 25 ) );

    g_probe = "{\"ok\":";
    g_probe += distance == 25 ? "true" : "false";
    g_probe += ",\"abi\":1,\"core\":\"kicad-cpp\",\"selftest\":{\"name\":\"seg.point_distance\",";
    g_probe += "\"expected\":25,\"actual\":";
    g_probe += std::to_string( distance );
    g_probe += ",\"pass\":";
    g_probe += distance == 25 ? "true" : "false";
    g_probe += "}}";
    return g_probe.c_str();
}
}
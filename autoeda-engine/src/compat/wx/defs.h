// autoeda-engine compat (forked from kicad-wasm/src/wxshim): tiny non-GUI wxBase replacement (ADR 0003)
//
// ADR 0003: KiCad is tightly coupled to wxWidgets and wxWidgets has no Emscripten port.
// We keep only headless equivalents of the wxBase types needed by WASM logic; no UI.
// The shim is intentionally smallest-possible and grows one compiled KiCad slice at a time.
//
// Conventions:
//   - wxChar is char and wxString stores UTF-8 bytes (wxUSE_UNICODE_UTF8 style).
//   - Only APIs reached by compiled sources are implemented; upstream stays untouched.
#pragma once

#include <cassert>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#ifndef wxT
#define wxT( x ) x
#endif

#ifndef wxS
#define wxS( x ) x
#endif

#ifndef _T
#define _T( x ) x
#endif

typedef char wxChar;
typedef char wxSChar;
typedef unsigned char wxUChar;
typedef unsigned char wxByte;
typedef int wxCoord;

#ifndef WXDLLIMPEXP_BASE
#define WXDLLIMPEXP_BASE
#endif

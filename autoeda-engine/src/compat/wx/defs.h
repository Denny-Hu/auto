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

// ---- wxWidgets version / window / colour constants used by the GAL slice ----
// The compat layer mimics an older wxWidgets (pre-3.3) so KiCad compiles its
// legacy cursor and GL attribute branches.
#define wxCHECK_VERSION( major, minor, release ) 0
#define wxCHECK2( cond, op ) if( !( cond ) ) { op; }

// KiCad 10.0.9 uses wxUnusedVar() in non-Windows branches of the GAL.
#ifndef wxUnusedVar
#define wxUnusedVar( x ) ( (void) ( x ) )
#endif

#ifndef wxALPHA_OPAQUE
#define wxALPHA_OPAQUE 255
#endif

#ifndef wxALPHA_TRANSPARENT
#define wxALPHA_TRANSPARENT 0
#endif

#ifndef wxWANTS_CHARS
#define wxWANTS_CHARS 0
#endif

typedef int wxWindowID;
typedef int wxOrientation;

#ifndef wxID_ANY
#define wxID_ANY -1
#endif

#ifndef wxID_NONE
#define wxID_NONE -3
#endif

// wxWindow styles
#define wxEXPAND 0x0001
#define wxNO_BORDER 0x0002
#define wxBORDER_NONE 0x0002
#define wxFRAME_TOOL_WINDOW 0x0004
#define wxSIMPLE_BORDER 0x0008
#define wxBORDER_SIMPLE 0x0008
#define wxSUNKEN_BORDER 0x0010
#define wxBORDER_SUNKEN 0x0010
#define wxDOUBLE_BORDER 0x0020
#define wxBORDER_DOUBLE 0x0020
#define wxBORDER_THEME 0x0040
#define wxBORDER_DEFAULT 0x0080
#define wxBORDER_MASK 0x00F0
#define wxTRANSPARENT_WINDOW 0x0100
#define wxNO_FULL_REPAINT_ON_RESIZE 0x0200
#define wxFULL_REPAINT_ON_RESIZE 0x0400
#define wxFULL_REPAINT_ON_RESIZE 0x0400
#define wxCLIP_CHILDREN 0x0800
#define wxTAB_TRAVERSAL 0x1000
#define wxWS_EX_VALIDATE_RECURSIVELY 0x0100
#define wxSTAY_ON_TOP 0x2000

// Mouse wheel / event constants
#define wxMOUSE_WHEEL_VERTICAL 0
#define wxMOUSE_WHEEL_HORIZONTAL 1

// wxImage quality constants
#define wxIMAGE_QUALITY_NEAREST 0
#define wxIMAGE_QUALITY_BILINEAR 1
#define wxIMAGE_QUALITY_BICUBIC 2
#define wxIMAGE_QUALITY_BOX_AVERAGE 3
#define wxIMAGE_QUALITY_NORMAL 0
#define wxIMAGE_QUALITY_HIGH 4

// wxImage option constants
#define wxIMAGE_OPTION_CUR_HOTSPOT_X wxT( "HotSpotX" )
#define wxIMAGE_OPTION_CUR_HOTSPOT_Y wxT( "HotSpotY" )

enum wxStockCursor
{
    wxCURSOR_NONE = 0,
    wxCURSOR_HAND,
    wxCURSOR_ARROW,
    wxCURSOR_CROSS,
    wxCURSOR_SIZEWE,
    wxCURSOR_SIZENS,
    wxCURSOR_SIZING,
    wxCURSOR_BULLSEYE,
    wxCURSOR_MAX
};
// Forward declarations for bitmap_base.h signatures.
class wxDC;
class wxInputStream;
class wxOutputStream;
class wxMemoryBuffer
{
};

// Minimal wxDateTime-millis helper used by GAL bitmap cache LRU bookkeeping.
class wxDateTimeMillisCompat
{
public:
    explicit wxDateTimeMillisCompat( long long aValue = 0 ) : m_value( aValue ) {}
    long long GetValue() const { return m_value; }
private:
    long long m_value;
};

inline wxDateTimeMillisCompat wxGetUTCTimeMillis()
{
    return wxDateTimeMillisCompat( 0 );
}
// Legacy wx key codes used by view_controls.cpp defaults.
#define WXK_SHIFT   306
#define WXK_CONTROL 308
#define WXK_ALT     307
#define WXK_ESCAPE  27
#define WXK_RETURN  13
#define WXK_SPACE   32
#define WXK_DELETE  127
#define WXK_LEFT    314
#define WXK_RIGHT   316
#define WXK_UP      315
#define WXK_DOWN    317

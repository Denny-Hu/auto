// kicad-wasm / wxshim: no-op headless wxLog surface.
#pragma once

#include "wx/debug.h"
#include "wx/string.h"
#include <cstdarg>

#ifndef wxLOG_Debug
#define wxLOG_Debug 1
#endif

#ifndef wxLOG_COMPONENT
#define wxLOG_COMPONENT "kicad-wasm"
#endif

class wxLog
{
public:
    static bool IsLevelEnabled( int, const wxString& ) { return false; }
};

inline void wxVLogWarning( const char*, va_list ) {}

#if defined( wxLogWarning )
#undef wxLogWarning
#endif
inline void wxLogWarning( const char*, ... ) {}
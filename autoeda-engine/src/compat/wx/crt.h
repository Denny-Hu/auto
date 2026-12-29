// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compat: wxSscanf / wxSnprintf stand-ins over the C runtime.
#pragma once

#include "wx/defs.h"

#include <cstdarg>
#include <cstdio>

inline int wxSscanf( const char* aBuffer, const char* aFormat, ... )
{
    va_list args;
    va_start( args, aFormat );
    int result = std::vsscanf( aBuffer, aFormat, args );
    va_end( args );
    return result;
}
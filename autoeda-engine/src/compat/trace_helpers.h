// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compatibility layer: trace masks used by the GAL sources (logging is a no-op).
#pragma once

#include <wx/string.h>

inline const wxChar* const traceGalProfile = wxT( "KICAD_GAL_PROFILE" );
inline const wxChar* const traceVertexManager = wxT( "KICAD_GAL_VERTEX_MANAGER" );

#ifndef KI_TRACE
#define KI_TRACE( aWhat, ... ) wxLogTrace( aWhat, __VA_ARGS__ )
#endif
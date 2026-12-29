// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compat: GLU entry points for Emscripten.
//
// Emscripten's GL/glu.h declares the tessellator API but ships no
// implementation. autoeda-engine/src/compat/glu_tess.cpp implements the small
// subset KiCad GAL calls (ear-clipping tessellation).
#pragma once

#include_next <GL/glu.h>

#ifdef __cplusplus
extern "C" {
#endif

GLAPI const GLubyte* GLAPIENTRY gluErrorString( GLenum aError );

#ifdef __cplusplus
}
#endif

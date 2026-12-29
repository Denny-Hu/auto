// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compat: GLAD replacement for the Emscripten WebGL2 build.
//
// KiCad includes <glad/gl.h> through kicad_gl/kiglad.h and expects the GLAD
// loader globals/entry points. Emscripten ships the actual GL entry points
// (GLES3 plus the legacy GL emulation used by GAL), so this header maps the
// GLAD surface onto them and reports the extensions WebGL2 can provide.
#pragma once

#include <GLES3/gl3.h>
#include <GL/gl.h>

// Legacy fixed-function state has no WebGL2 equivalent. Emscripten's GL
// emulation logs TODOs/warnings for these calls even though KiCad's shaders
// ignore them, so keep the calls as harmless no-ops in this compat layer.
#define glShadeModel( mode ) ( (void) 0 )
#define glTexEnvf( target, pname, param ) ( (void) 0 )
#ifndef GLAD_GL_VERSION_2_1
#define GLAD_GL_VERSION_2_1 1
#endif
#ifndef GLAD_GL_ARB_framebuffer_object
#define GLAD_GL_ARB_framebuffer_object 1
#endif
#ifndef GLAD_GL_ARB_vertex_buffer_object
#define GLAD_GL_ARB_vertex_buffer_object 1
#endif
// WebGL2 has no copy-buffer path that is useful for the GAL GPU container here.
#ifndef GLAD_GL_ARB_copy_buffer
#define GLAD_GL_ARB_copy_buffer 0
#endif
#ifndef GLAD_GL_ARB_geometry_shader4
#define GLAD_GL_ARB_geometry_shader4 0
#endif
#ifndef GLAD_GL_EXT_geometry_shader4
#define GLAD_GL_EXT_geometry_shader4 0
#endif
// KiCad 10.0.9 queries free VRAM through NVX/ATI driver extensions to size GPU
// vertex buffers. WebGL2 exposes no such query, so report both as absent.
#ifndef GLAD_GL_NVX_gpu_memory_info
#define GLAD_GL_NVX_gpu_memory_info 0
#endif
#ifndef GLAD_GL_ATI_meminfo
#define GLAD_GL_ATI_meminfo 0
#endif

#ifndef AE_GL_MAP_BUFFER_COMPAT_DEFINED
#define AE_GL_MAP_BUFFER_COMPAT_DEFINED
// glMapBuffer is not part of GLES3; emulate it over glMapBufferRange for the
// legacy code path in KiCad's GAL (never reached while GLAD_GL_ARB_copy_buffer
// is 0, but the symbol has to resolve at link time).
inline void* glMapBuffer( GLenum aTarget, GLenum aAccess )
{
    GLbitfield access = GL_MAP_WRITE_BIT;

    if( aAccess == GL_READ_ONLY )
        access = GL_MAP_READ_BIT;
    else if( aAccess == GL_READ_WRITE )
        access = GL_MAP_READ_BIT | GL_MAP_WRITE_BIT;

    return glMapBufferRange( aTarget, 0, 0x7fffffff, access );
}
#endif

// WebGL2 has no KHR_debug callback; KiCad's GL error helper falls back to glGetError.
inline void glDebugMessageCallback( GLDEBUGPROC aCallback, const void* aUserParam ) {}

inline int gladLoaderLoadGL()
{
    return 2;
}

// Emscripten's LEGACY_GL_EMULATION implements glDrawBuffer()/glReadBuffer() as
// `abort('... TODO')` stub entries. KiCad's OPENGL_COMPOSITOR calls them when
// it switches the FBO attachment (GL_COLOR_ATTACHMENTn) or reads a buffer back.
// Route them through WebGL2's core glDrawBuffers() / a no-op read-buffer shim
// so the GAL can keep its framebuffer compositing path untouched.
#ifdef __cplusplus
extern "C" {
#endif

void ae_compat_glDrawBuffer( GLenum aMode );
void ae_compat_glReadBuffer( GLenum aMode );

#ifdef __cplusplus
}
#endif

#define glDrawBuffer( mode ) ae_compat_glDrawBuffer( mode )
#define glReadBuffer( mode ) ae_compat_glReadBuffer( mode )

// KiCad GAL's GPU_MANAGER submits vertex containers through the legacy
// client-array draw path. Emscripten's LEGACY_GL_EMULATION cannot replay that
// path against WebGL2 while a custom GAL shader is active (it either rejects
// CPU-side pointers or hijacks the draw with its fixed-function renderer), so
// these entry points are routed to the bridge in src/compat/gal_gl_draw_compat.cpp,
// which replays them on the real WebGL2 context with the GAL shader attribute layout.
#ifndef AE_GL_COMPAT_IMPLEMENTATION
#ifdef __cplusplus
extern "C" {
#endif

void ae_gal_glEnableClientState( GLenum aCap );
void ae_gal_glDisableClientState( GLenum aCap );
void ae_gal_glVertexPointer( GLint aSize, GLenum aType, GLsizei aStride, const void* aPointer );
void ae_gal_glColorPointer( GLint aSize, GLenum aType, GLsizei aStride, const void* aPointer );
void ae_gal_glEnableVertexAttribArray( GLuint aIndex );
void ae_gal_glDisableVertexAttribArray( GLuint aIndex );
void ae_gal_glVertexAttribPointer( GLuint aIndex, GLint aSize, GLenum aType, GLboolean aNormalized,
                                   GLsizei aStride, const void* aPointer );
void ae_gal_glDrawArrays( GLenum aMode, GLint aFirst, GLsizei aCount );
void ae_gal_glDrawElements( GLenum aMode, GLsizei aCount, GLenum aType, const void* aIndices );

#ifdef __cplusplus
}
#endif

#define glEnableClientState ae_gal_glEnableClientState
#define glDisableClientState ae_gal_glDisableClientState
#define glVertexPointer ae_gal_glVertexPointer
#define glColorPointer ae_gal_glColorPointer
#define glEnableVertexAttribArray ae_gal_glEnableVertexAttribArray
#define glDisableVertexAttribArray ae_gal_glDisableVertexAttribArray
#define glVertexAttribPointer ae_gal_glVertexAttribPointer
#define glDrawArrays ae_gal_glDrawArrays
#define glDrawElements ae_gal_glDrawElements
#endif

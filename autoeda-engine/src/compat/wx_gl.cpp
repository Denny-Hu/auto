// SPDX-License-Identifier: GPL-3.0-or-later
//
// autoeda-engine compat: WebGL2 implementation of the wxGLContext / wxGLCanvas
// surface used by KiCad's GAL, plus the GL_UTILS / CURSOR_STORE symbols the
// GAL links against.
//
// The single WebGL2 context is created on the OffscreenCanvas that the web
// worker received from the main thread (transferred with
// HTMLCanvasElement.transferControlToOffscreen()). All GL calls made by the
// real KiCad OPENGL_GAL therefore execute in the worker that owns the engine
// state; no GL work happens in the React main thread.

#include <emscripten/html5.h>

#include <glad/gl.h>

#include <kicad_gl/gl_utils.h>
#include <gal/cursors.h>

#include "wx/glcanvas.h"

#include <cstdio>
#include <string>

namespace
{
// The target name the engine passes to emscripten_webgl_create_context(). The
// helper resolves it through specialHTMLTargets / GL.offscreenCanvases, which
// is how Emscripten finds an OffscreenCanvas in a worker (there is no DOM).
constexpr const char* GAL_CANVAS_TARGET = "#autoeda-gal";

// Emscripten reports a failed emscripten_webgl_create_context() as 0.
constexpr int INVALID_GL_CONTEXT = 0;

int g_glContextHandle = INVALID_GL_CONTEXT;

EM_JS( int, ae_wx_gl_register_offscreen_canvas, (), {
    var canvas = null;

    if( typeof self !== 'undefined' && self.__autoedaGalCanvas )
        canvas = self.__autoedaGalCanvas;
    else if( typeof Module !== 'undefined' && Module['aeGalOffscreenCanvas'] )
        canvas = Module['aeGalOffscreenCanvas'];

    if( !canvas )
        return 0;

    if( typeof specialHTMLTargets !== 'undefined' )
        specialHTMLTargets['#autoeda-gal'] = canvas;

    if( typeof GL !== 'undefined' && GL.offscreenCanvases )
        GL.offscreenCanvases['autoeda-gal'] = { offscreenCanvas: canvas, id: 'autoeda-gal' };

    return 1;
} );
} // namespace

extern "C"
{
// Emscripten's LEGACY_GL_EMULATION ships glDrawBuffer() as an abort() stub and
// WebGL2 has no legacy glReadBuffer() entry point at all. KiCad's compositor
// uses GL_COLOR_ATTACHMENTn as a per-fragment-output remap, which desktop GL
// permits but WebGL2/GLES3 does not: drawBuffers[i] must be NONE or
// COLOR_ATTACHMENTi. The WebGL2 context shim (installed below) remembers each
// FBO's original attachment textures and reattaches the selected texture to
// COLOR_ATTACHMENT0 before switching the draw/read buffer.
void ae_compat_glDrawBuffer( GLenum aMode )
{
    if( aMode == GL_BACK || aMode == GL_FRONT || aMode == GL_FRONT_LEFT || aMode == GL_BACK_LEFT
        || aMode == GL_FRONT_RIGHT || aMode == GL_BACK_RIGHT )
    {
        // The default framebuffer of a WebGL2 context always draws to its back
        // buffer; there is nothing to switch.
        return;
    }

    EM_ASM( {
        if( typeof GLctx === 'undefined' || !GLctx )
            return;

        var mode = $0 >>> 0;
        var col0 = GLctx.COLOR_ATTACHMENT0;

        if( mode === GLctx.NONE )
        {
            GLctx.drawBuffers( [ GLctx.NONE ] );
            return;
        }

        if( mode >= col0 && mode < col0 + 16 )
        {
            var fbo = GLctx.getParameter( GLctx.DRAW_FRAMEBUFFER_BINDING );
            var original = GLctx.__aeGalOriginalFramebufferTexture2D;

            if( !fbo )
            {
                GLctx.drawBuffers( [ GLctx.BACK ] );
                return;
            }

            if( original && GLctx.__aeGalAttachments )
            {
                var map = GLctx.__aeGalAttachments.get( fbo );
                var entry = map && map.get( mode );

                // WebGL2/GLES3 rejects attaching one texture to two color
                // attachments, so rebuild the FBO's color attachment list so
                // only the selected KiCad buffer texture is attached to CA0.
                if( map )
                {
                    original( GLctx.FRAMEBUFFER, col0, GLctx.TEXTURE_2D, null, 0 );
                    map.forEach( function( value, attachment )
                    {
                        original( GLctx.FRAMEBUFFER, attachment,
                                  ( value && value.textarget ) || GLctx.TEXTURE_2D, null, 0 );
                    } );
                }

                if( entry && entry.texture )
                {
                    original( GLctx.FRAMEBUFFER, col0, entry.textarget || GLctx.TEXTURE_2D,
                              entry.texture, entry.level || 0 );
                }
            }

            GLctx.drawBuffers( [ col0 ] );
        }
    }, (int) aMode );
}

void ae_compat_glReadBuffer( GLenum aMode )
{
    if( aMode == GL_BACK || aMode == GL_FRONT || aMode == GL_FRONT_LEFT || aMode == GL_BACK_LEFT
        || aMode == GL_FRONT_RIGHT || aMode == GL_BACK_RIGHT )
        return;

    EM_ASM( {
        if( typeof GLctx === 'undefined' || !GLctx )
            return;

        var mode = $0 >>> 0;
        var col0 = GLctx.COLOR_ATTACHMENT0;

        if( mode === GLctx.NONE )
        {
            GLctx.readBuffer( GLctx.NONE );
            return;
        }

        if( mode >= col0 && mode < col0 + 16 )
        {
            var fbo = GLctx.getParameter( GLctx.FRAMEBUFFER_BINDING );
            var original = GLctx.__aeGalOriginalFramebufferTexture2D;

            if( !fbo )
                return;

            if( original && GLctx.__aeGalAttachments )
            {
                var map = GLctx.__aeGalAttachments.get( fbo );
                var entry = map && map.get( mode );

                if( map )
                {
                    original( GLctx.FRAMEBUFFER, col0, GLctx.TEXTURE_2D, null, 0 );
                    map.forEach( function( value, attachment )
                    {
                        original( GLctx.FRAMEBUFFER, attachment,
                                  ( value && value.textarget ) || GLctx.TEXTURE_2D, null, 0 );
                    } );
                }

                if( entry && entry.texture )
                {
                    original( GLctx.FRAMEBUFFER, col0, entry.textarget || GLctx.TEXTURE_2D,
                              entry.texture, entry.level || 0 );
                }
            }

            GLctx.readBuffer( col0 );
        }
    }, (int) aMode );
}
} // extern "C"
wxGLContext::wxGLContext( wxGLCanvas* aCanvas, const wxGLContext* aOther ) :
        m_canvas( aCanvas )
{
    if( aOther && aOther->IsOK() )
    {
        // All GAL canvases in the engine share the single WebGL2 context; the
        // shared wrapper borrows the parent handle and never destroys it.
        m_handle = aOther->m_handle;
        m_ownsHandle = false;
        m_ok = true;
        return;
    }

    if( g_glContextHandle != INVALID_GL_CONTEXT )
    {
        m_handle = g_glContextHandle;
        m_ownsHandle = false;
        m_ok = true;
        return;
    }

    if( !ae_wx_gl_register_offscreen_canvas() )
    {
        m_ok = false;
        return;
    }

    EmscriptenWebGLContextAttributes attributes;
    emscripten_webgl_init_context_attributes( &attributes );

    attributes.majorVersion = 2;
    attributes.minorVersion = 0;
    attributes.alpha = EM_FALSE;
    attributes.depth = EM_TRUE;
    attributes.stencil = EM_TRUE;
    attributes.antialias = EM_TRUE;
    attributes.premultipliedAlpha = EM_FALSE;
    attributes.preserveDrawingBuffer = EM_TRUE;
    attributes.powerPreference = EM_WEBGL_POWER_PREFERENCE_DEFAULT;

    EMSCRIPTEN_WEBGL_CONTEXT_HANDLE handle =
            emscripten_webgl_create_context( GAL_CANVAS_TARGET, &attributes );

    if( handle <= 0 )
    {
        m_ok = false;
        return;
    }

    g_glContextHandle = handle;
    m_handle = handle;
    m_ownsHandle = true;
    m_ok = true;

    emscripten_webgl_make_context_current( handle );

    // Emscripten's legacy GL immediate-mode emulation initializes its matrix,
    // attribute and array state from Browser.moduleContextCreatedCallbacks,
    // which only run for Browser.createContext() (SDL/GLFW). This worker creates
    // the WebGL2 context directly with emscripten_webgl_create_context(), so run
    // the same GLImmediate.init() once the new context is current. Without it
    // GLImmediate.matrix / clientAttributes stay undefined and any GAL query
    // such as glGetFloatv(GL_MODELVIEW_MATRIX) throws.
    EM_ASM( {
        if( typeof Browser !== 'undefined' && typeof GLImmediate !== 'undefined'
            && typeof GL !== 'undefined' && GL.currentContext )
        {
            Browser.useWebGL = true;
            GLImmediate.init();
        }
    } );
    // WebGL2/GLES3 only allows drawBuffers[i] to be NONE or
    // COLOR_ATTACHMENTi, whereas desktop GL lets fragment output 0 be remapped
    // to any COLOR_ATTACHMENTn. KiCad's OPENGL_COMPOSITOR uses that desktop GL
    // feature to select its main/temp/overlay FBO textures. Record the original
    // attachment-to-texture mapping for each FBO so the draw/read buffer shims
    // above can rebind the selected texture to COLOR_ATTACHMENT0 on demand.
    EM_ASM( {
        if( typeof GLctx === 'undefined' || !GLctx || GLctx.__aeGalFramebufferCompat )
            return;

        GLctx.__aeGalFramebufferCompat = true;
        var originalFramebufferTexture2D = GLctx.framebufferTexture2D.bind( GLctx );
        var attachmentsByFbo = new WeakMap();

        GLctx.__aeGalOriginalFramebufferTexture2D = originalFramebufferTexture2D;
        GLctx.__aeGalAttachments = attachmentsByFbo;

        GLctx.framebufferTexture2D = function( target, attachment, textarget, texture, level )
        {
            if( target === GLctx.FRAMEBUFFER || target === GLctx.DRAW_FRAMEBUFFER )
            {
                var fbo = GLctx.getParameter( GLctx.DRAW_FRAMEBUFFER_BINDING );

                if( fbo )
                {
                    var map = attachmentsByFbo.get( fbo );

                    if( !map )
                    {
                        map = new Map();
                        attachmentsByFbo.set( fbo, map );
                    }

                    if( texture )
                        map.set( attachment, { texture: texture, textarget: textarget, level: level } );
                    else
                        map.delete( attachment );
                }
            }

            return originalFramebufferTexture2D( target, attachment, textarget, texture, level );
        };
    } );
}

wxGLContext::~wxGLContext()
{
    if( m_ownsHandle && m_handle != INVALID_GL_CONTEXT )
    {
        if( emscripten_webgl_get_current_context() == m_handle )
            emscripten_webgl_make_context_current( 0 );

        emscripten_webgl_destroy_context( m_handle );

        if( g_glContextHandle == m_handle )
            g_glContextHandle = INVALID_GL_CONTEXT;
    }
}

bool wxGLContext::SetCurrent( const wxGLCanvas& ) const
{
    if( !m_ok || m_handle == INVALID_GL_CONTEXT )
        return false;

    return emscripten_webgl_make_context_current( m_handle ) == EMSCRIPTEN_RESULT_SUCCESS;
}

wxGLCanvas::wxGLCanvas( wxWindow* aParent, const wxGLAttributes&, wxWindowID aId, const wxPoint& aPos,
                        const wxSize& aSize, long aStyle, const wxString& aName,
                        const wxPalette& ) :
        wxWindow( aParent, aId, aPos, aSize, aStyle, aName )
{
}

wxGLCanvas::wxGLCanvas( wxWindow* aParent, wxWindowID aId, const wxPoint& aPos, const wxSize& aSize,
                        long aStyle, const wxString& aName, const int*, const wxPalette& ) :
        wxWindow( aParent, aId, aPos, aSize, aStyle, aName )
{
}

bool wxGLCanvas::SetCurrent( const wxGLContext& aContext ) const
{
    return aContext.SetCurrent( *this );
}

void wxGLCanvas::SetSwapInterval( int )
{
}

bool wxGLCanvas::SwapBuffers()
{
    // OffscreenCanvas contexts created without explicitSwapControl present
    // themselves automatically after each task; an explicit commit here would
    // require the explicit-swap extension.
    return true;
}

// KiCad's kicad_gl/gl_utils.cpp is platform-specific (EGL/GLX/WGL) and is not
// part of the Emscripten build; the GAL only uses it for informational
// backend naming and vsync hints.
wxString GL_UTILS::DetectGLBackend( wxGLCanvas* )
{
    return wxString( "WebGL2" );
}

int GL_UTILS::SetSwapInterval( wxGLCanvas*, int )
{
    return 0;
}

// KiCad's cursors.cpp builds wx cursors from embedded XPM bitmaps. In the
// browser the CSS cursor is derived from the engine's native cursor state, so
// the wx side only needs a valid placeholder value.
const WX_CURSOR_TYPE CURSOR_STORE::GetCursor( KICURSOR, bool )
{
    return wxCursor( wxCURSOR_ARROW );
}

wxStockCursor CURSOR_STORE::GetStockCursor( KICURSOR )
{
    return wxCURSOR_ARROW;
}

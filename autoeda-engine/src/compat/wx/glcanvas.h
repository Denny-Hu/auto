// autoeda-engine compat: headless wxGLCanvas / wxGLContext backed by WebGL2.
//
// There is no wxWidgets GUI in the browser. The engine creates one Emscripten
// WebGL2 context on the transferred OffscreenCanvas; wxGLContext tracks that
// handle so KiCad's GAL code can lock/unlock it and call SetCurrent().
#pragma once

#include "wx/defs.h"
#include "wx/string.h"
#include "wx/window.h"

inline const wxString wxGLCanvasName = wxT( "GLCanvas" );

class wxPalette
{
public:
    wxPalette() = default;
    bool IsOk() const { return false; }
};

inline const wxPalette wxNullPalette;

// wxGLAttributes: only the RGBA/depth/double-buffer request OPENGL_GAL makes.
class wxGLAttributes
{
public:
    wxGLAttributes& RGBA() { return *this; }
    wxGLAttributes& DoubleBuffer() { return *this; }
    wxGLAttributes& Depth( int aBits ) { m_depth = aBits; return *this; }
    wxGLAttributes& Stencil( int aBits ) { m_stencil = aBits; return *this; }
    wxGLAttributes& SampleBuffers( int aCount ) { return *this; }
    wxGLAttributes& Samplers( int aCount ) { return *this; }
    wxGLAttributes& PlatformDefaults() { return *this; }
    wxGLAttributes& CompatProfile() { return *this; }
    wxGLAttributes& CoreProfile() { return *this; }
    wxGLAttributes& EndList() { return *this; }

    int  GetDepth() const { return m_depth; }
    int  GetStencil() const { return m_stencil; }
    bool HasDoubleBuffer() const { return m_doubleBuffer; }

private:
    int  m_depth = 24;
    int  m_stencil = 8;
    bool m_doubleBuffer = true;
};

class wxGLCanvas;

class wxGLContext
{
public:
    explicit wxGLContext( wxGLCanvas* aCanvas, const wxGLContext* aOther = nullptr );
    ~wxGLContext();

    bool IsOK() const { return m_ok; }
    bool SetCurrent( const wxGLCanvas& aCanvas ) const;

    int  GetHandle() const { return m_handle; }
    wxGLCanvas* GetCanvas() const { return m_canvas; }

private:
    friend class wxGLCanvas;
    wxGLCanvas* m_canvas = nullptr;
    int         m_handle = 0;
    bool        m_ownsHandle = false;
    bool        m_ok = false;
};

class wxGLCanvas : public wxWindow
{
public:
    wxGLCanvas( wxWindow* aParent, const wxGLAttributes& aAttribs, wxWindowID aId = wxID_ANY,
                const wxPoint& aPos = wxDefaultPosition, const wxSize& aSize = wxDefaultSize,
                long aStyle = 0, const wxString& aName = wxGLCanvasName,
                const wxPalette& aPalette = wxNullPalette );
    wxGLCanvas( wxWindow* aParent, wxWindowID aId = wxID_ANY, const wxPoint& aPos = wxDefaultPosition,
                const wxSize& aSize = wxDefaultSize, long aStyle = 0, const wxString& aName = wxGLCanvasName,
                const int* aAttribs = nullptr, const wxPalette& aPalette = wxNullPalette );
    ~wxGLCanvas() override = default;

    bool SetCurrent( const wxGLContext& aContext ) const;
    bool SetCurrent( const wxGLContext* aContext ) const
    {
        return aContext ? SetCurrent( *aContext ) : false;
    }

    static bool IsDisplaySupported( const wxGLAttributes& aAttribs )
    {
        // WebGL2 has no wxWidgets pixel-format list to probe; KiCad only calls
        // this for the optional Windows copy-swap path.
        (void) aAttribs;
        return false;
    }

    void SetSwapInterval( int aInterval );
    virtual bool SwapBuffers();
};

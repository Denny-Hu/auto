// autoeda-engine compat: headless wxWindow geometry queries.
//
// The GAL canvas runs on a WebGL2 OffscreenCanvas owned by the WASM engine; the
// wxWindow tree is reduced to the geometry queries the KiCad GAL sources make.
#pragma once

#include "wx/defs.h"
#include "wx/string.h"
#include "wx/gdicmn.h"
#include "wx/event.h"

class wxCursor;
class wxCursorBundle;

class wxWindow : public wxEvtHandler
{
public:
    wxWindow() = default;
    wxWindow( wxWindow* aParent, wxWindowID aId = wxID_ANY, const wxPoint& aPos = wxDefaultPosition,
              const wxSize& aSize = wxDefaultSize, long aStyle = 0,
              const wxString& aName = wxString() )
            : m_parent( aParent ), m_size( aSize ), m_clientSize( aSize ), m_name( aName )
    {
    }

    virtual ~wxWindow() = default;

    // Event connection surface used by OPENGL_GAL's constructor. The engine
    // drives painting and input through its command bus, so there is nothing
    // to dispatch here.
    template <typename Handler, typename... Args>
    void Connect( int, Handler&&, Args&&... ) {}

    template <typename Handler, typename... Args>
    void Bind( int, Handler&&, Args&&... ) {}

    template <typename Handler, typename... Args>
    void Bind( int, Handler&&, wxObject*, Args&&... ) {}

    void Unbind( int, wxObject* aSource = nullptr ) {}

    wxWindow* GetParent() const { return m_parent; }
    wxWindow* GetGrandParent() const { return m_parent ? m_parent->GetParent() : nullptr; }

    virtual wxSize GetClientSize() const { return m_clientSize; }
    virtual wxRect GetClientRect() const { return wxRect( wxPoint( 0, 0 ), m_clientSize ); }
    virtual wxSize GetSize() const { return m_size; }
    virtual wxSize GetBestSize() const { return m_size; }
    virtual wxSize GetMinSize() const { return wxSize( 0, 0 ); }
    virtual wxSize GetMaxSize() const { return wxSize( -1, -1 ); }
    virtual wxPoint GetPosition() const { return wxPoint( 0, 0 ); }

    virtual void SetSize( const wxSize& aSize ) { m_size = aSize; m_clientSize = aSize; }
    virtual void SetSize( int aWidth, int aHeight ) { SetSize( wxSize( aWidth, aHeight ) ); }
    virtual void SetMinSize( const wxSize& aSize ) {}
    virtual void SetMaxSize( const wxSize& aSize ) {}
    virtual void SetClientSize( const wxSize& aSize ) { m_clientSize = aSize; }
    virtual void SetClientSize( int aWidth, int aHeight ) { m_clientSize = wxSize( aWidth, aHeight ); }

    virtual bool Show( bool aShow = true ) { m_shown = aShow; return true; }
    virtual void Hide() { m_shown = false; }
    virtual void Raise() {}
    virtual void Lower() {}
    virtual void Refresh( bool aEraseBackground = false ) {}
    virtual void Update() {}
    virtual void SetFocus() {}
    virtual void ClearBackground() {}
    void SetCursor( const wxCursor& aCursor ) {}
    void SetCursorBundle( const wxCursorBundle& aBundle ) {}

    bool IsShown() const { return m_shown; }
    bool IsShownOnScreen() const { return m_shown; }
    bool IsEnabled() const { return true; }
    bool IsVisible() const { return m_shown; }

    virtual double GetContentScaleFactor() const { return 1.0; }
    virtual double GetDPIScaleFactor() const { return 1.0; }

    void SetName( const wxString& aName ) { m_name = aName; }
    wxString GetName() const { return m_name; }

    static wxWindow* FindWindowByName( const wxString& aName ) { return nullptr; }

protected:
    wxWindow*  m_parent = nullptr;
    wxSize     m_size;
    wxSize     m_clientSize;
    wxString   m_name;
    bool       m_shown = false;
};

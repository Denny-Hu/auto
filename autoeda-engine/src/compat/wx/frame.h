// autoeda-engine compat: headless top-level frame.
#pragma once

#include "wx/window.h"

class wxFrame : public wxWindow
{
public:
    wxFrame() = default;

    wxFrame( wxWindow* aParent, wxWindowID aId, const wxString& aTitle,
             const wxPoint& aPos = wxDefaultPosition, const wxSize& aSize = wxDefaultSize,
             long aStyle = 0, const wxString& aName = wxString() )
            : wxWindow( aParent, aId, aPos, aSize, aStyle, aName ), m_title( aTitle )
    {
    }

    ~wxFrame() override = default;

    void SetTitle( const wxString& aTitle ) { m_title = aTitle; }
    wxString GetTitle() const { return m_title; }

    void ShowFullScreen( bool aShow = true ) { Show( aShow ); }
    void Maximize( bool aMaximize = true ) {}
    void Iconize( bool aIconize = true ) {}
    bool IsMaximized() const { return false; }
    bool IsFullScreen() const { return false; }

    wxString m_title;
};

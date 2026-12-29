// autoeda-engine compat: headless wxApp.
#pragma once

#include "wx/event.h"
#include "wx/string.h"

class wxApp : public wxEvtHandler
{
public:
    wxApp() = default;
    virtual ~wxApp() = default;

    virtual bool OnInit() { return true; }
    virtual int  OnExit() { return 0; }
    virtual int  OnRun() { return 0; }

    void SetAppName( const wxString& aName ) { m_appName = aName; }
    wxString GetAppName() const { return m_appName; }

    wxString m_appName;
};

inline wxApp* wxTheApp = nullptr;

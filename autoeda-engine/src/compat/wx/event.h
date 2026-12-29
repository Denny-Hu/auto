// autoeda-engine compat: headless wxEvtHandler / event tags.
//
// OPENGL_GAL only registers its wx handlers in the constructor and forwards
// paint/mouse events through PostPaint()/wxPostEvent(). The engine adapter owns
// input and rendering, so the handlers compile to inert connection slots.
#pragma once

#include "wx/defs.h"
#include "wx/string.h"
#include "wx/gdicmn.h"
#include "wx/cursor.h"

#include <utility>

class wxObject
{
public:
    wxObject() = default;
    virtual ~wxObject() = default;
};

class wxEvtHandler : public wxObject
{
public:
    wxEvtHandler() = default;
    virtual ~wxEvtHandler() = default;

    template <typename Handler, typename... Args>
    void Connect( int, Handler&&, Args&&... ) {}

    template <typename Handler, typename... Args>
    void Bind( int, Handler&&, Args&&... ) {}

    template <typename Handler, typename... Args>
    void Bind( int, Handler&&, wxObject*, Args&&... ) {}

    void Unbind( int, wxObject* = nullptr ) {}
};

class wxEvent : public wxObject
{
public:
    wxEvent() = default;
    explicit wxEvent( int aId ) : m_id( aId ) {}

    int  GetId() const { return m_id; }
    void SetId( int aId ) { m_id = aId; }
    void Skip( bool aSkip = true ) { m_skipped = aSkip; }
    bool GetSkipped() const { return m_skipped; }
    wxEvent* Clone() const { return new wxEvent( *this ); }

protected:
    int  m_id = 0;
    bool m_skipped = false;
};

class wxCommandEvent : public wxEvent
{
public:
    wxCommandEvent() = default;
    explicit wxCommandEvent( int aId ) : wxEvent( aId ) {}
};

class wxPaintEvent : public wxEvent
{
public:
    wxPaintEvent() = default;
};

class wxMouseEvent : public wxEvent
{
public:
    wxMouseEvent() = default;

    wxPoint GetPosition() const { return wxPoint( m_x, m_y ); }
    int  GetX() const { return m_x; }
    int  GetY() const { return m_y; }
    int  GetWheelRotation() const { return 0; }
    int  GetWheelDelta() const { return 0; }
    bool LeftIsDown() const { return false; }
    bool MiddleIsDown() const { return false; }
    bool RightIsDown() const { return false; }
    bool ControlDown() const { return false; }
    bool ShiftDown() const { return false; }
    bool AltDown() const { return false; }
    bool MetaDown() const { return false; }
    bool Dragging() const { return false; }

    void SetPosition( const wxPoint& aPos ) { m_x = aPos.x; m_y = aPos.y; }

protected:
    int m_x = 0;
    int m_y = 0;
};

class wxGestureEvent : public wxEvent
{
public:
    wxGestureEvent() = default;
};

class wxSetCursorEvent : public wxEvent
{
public:
    wxSetCursorEvent() = default;
    void SetCursor( const wxCursor& aCursor ) {}
    const wxCursor& GetCursor() const { return m_cursor; }

private:
    wxCursor m_cursor;
};

class wxKeyEvent : public wxEvent
{
public:
    wxKeyEvent() = default;
    int GetKeyCode() const { return 0; }
};

// wx-style event handler cast macros: KiCad writes wxPaintEventHandler( OPENGL_GAL::onPaint ).
// The compat event loop is inert, so the handler only has to be a well-formed pointer.
#define wxPaintEventHandler( func ) ( &func )
#define wxMouseEventHandler( func ) ( &func )
#define wxGestureEventHandler( func ) ( &func )
#define wxSetCursorEventHandler( func ) ( &func )
#define wxCommandEventHandler( func ) ( &func )
#define wxKeyEventHandler( func ) ( &func )

template <typename T>
inline void wxPostEvent( T* aHandler, wxEvent& aEvent ) {}

// Event type tags. Only distinct identities are required.
#ifndef wxEVT_NULL
enum wxEventTypeTag
{
    wxEVT_NULL = 0,
    wxEVT_PAINT,
    wxEVT_MOTION,
    wxEVT_LEFT_DOWN,
    wxEVT_LEFT_UP,
    wxEVT_LEFT_DCLICK,
    wxEVT_MIDDLE_DOWN,
    wxEVT_MIDDLE_UP,
    wxEVT_MIDDLE_DCLICK,
    wxEVT_RIGHT_DOWN,
    wxEVT_RIGHT_UP,
    wxEVT_RIGHT_DCLICK,
    wxEVT_AUX1_DOWN,
    wxEVT_AUX1_UP,
    wxEVT_AUX1_DCLICK,
    wxEVT_AUX2_DOWN,
    wxEVT_AUX2_UP,
    wxEVT_AUX2_DCLICK,
    wxEVT_MOUSEWHEEL,
    wxEVT_MAGNIFY,
    wxEVT_ENTER_WINDOW,
    wxEVT_LEAVE_WINDOW,
    wxEVT_SET_CURSOR,
    wxEVT_GESTURE_ZOOM,
    wxEVT_GESTURE_PAN,
    wxEVT_KEY_DOWN,
    wxEVT_KEY_UP,
    wxEVT_CHAR,
    wxEVT_SIZE,
    wxEVT_ERASE_BACKGROUND,
    wxEVT_PAINT_LAST
};
#endif

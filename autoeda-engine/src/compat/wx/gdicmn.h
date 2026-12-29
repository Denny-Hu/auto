// autoeda-engine compat: headless wx geometry primitives (wxSize/wxPoint/wxRect).
#pragma once

#include "wx/defs.h"
#include "wx/string.h"

#include <algorithm>
#include <cstdlib>

class wxSize
{
public:
    int x = 0;
    int y = 0;

    wxSize() = default;
    wxSize( int aWidth, int aHeight ) : x( aWidth ), y( aHeight ) {}

    int  GetWidth() const { return x; }
    int  GetHeight() const { return y; }
    bool IsEmpty() const { return x <= 0 || y <= 0; }

    wxSize& operator+=( const wxSize& aOther ) { x += aOther.x; y += aOther.y; return *this; }
    wxSize& operator-=( const wxSize& aOther ) { x -= aOther.x; y -= aOther.y; return *this; }
    bool operator==( const wxSize& aOther ) const { return x == aOther.x && y == aOther.y; }
    bool operator!=( const wxSize& aOther ) const { return !( *this == aOther ); }
};

class wxPoint
{
public:
    int x = 0;
    int y = 0;

    wxPoint() = default;
    wxPoint( int aX, int aY ) : x( aX ), y( aY ) {}

    wxPoint& operator+=( const wxPoint& aOther ) { x += aOther.x; y += aOther.y; return *this; }
    wxPoint& operator-=( const wxPoint& aOther ) { x -= aOther.x; y -= aOther.y; return *this; }
    bool operator==( const wxPoint& aOther ) const { return x == aOther.x && y == aOther.y; }
    bool operator!=( const wxPoint& aOther ) const { return !( *this == aOther ); }
};

class wxRect
{
public:
    int x = 0;
    int y = 0;
    int width = 0;
    int height = 0;

    wxRect() = default;
    wxRect( int aX, int aY, int aWidth, int aHeight ) : x( aX ), y( aY ), width( aWidth ), height( aHeight ) {}
    wxRect( const wxPoint& aPos, const wxSize& aSize ) : x( aPos.x ), y( aPos.y ), width( aSize.x ), height( aSize.y ) {}

    int  GetX() const { return x; }
    int  GetY() const { return y; }
    int  GetWidth() const { return width; }
    int  GetHeight() const { return height; }
    wxPoint GetPosition() const { return wxPoint( x, y ); }
    wxSize  GetSize() const { return wxSize( width, height ); }
    bool IsEmpty() const { return width <= 0 || height <= 0; }
};

inline const wxSize  wxDefaultSize( -1, -1 );
inline const wxPoint wxDefaultPosition( -1, -1 );

// Window style bits used when the GAL test frame is created.
#ifndef wxFRAME_NO_TASKBAR
#define wxFRAME_NO_TASKBAR 0x2000
#endif
#ifndef wxCAPTION
#define wxCAPTION 0x20000000
#endif
#ifndef wxRESIZE_BORDER
#define wxRESIZE_BORDER 0x00000040
#endif
#ifndef wxCLOSE_BOX
#define wxCLOSE_BOX 0x00001000
#endif
#ifndef wxMAXIMIZE_BOX
#define wxMAXIMIZE_BOX 0x00002000
#endif
#ifndef wxMINIMIZE_BOX
#define wxMINIMIZE_BOX 0x00004000
#endif
#ifndef wxSYSTEM_MENU
#define wxSYSTEM_MENU 0x00000800
#endif
#ifndef wxDEFAULT_FRAME_STYLE
#define wxDEFAULT_FRAME_STYLE ( wxCAPTION | wxCLOSE_BOX | wxSYSTEM_MENU )
#endif

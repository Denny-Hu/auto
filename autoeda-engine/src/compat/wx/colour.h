// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compat: minimal wxColour used by KIGFX::COLOR4D conversions.
#pragma once

#include "wx/defs.h"
#include "wx/string.h"

#include <cctype>
#include <cstdlib>
#include <cstdio>

class wxColourBase
{
public:
    typedef unsigned char ChannelType;
};

class wxColour : public wxColourBase
{
public:
    wxColour() = default;

    wxColour( ChannelType aRed, ChannelType aGreen, ChannelType aBlue, ChannelType aAlpha = 255 )
        : m_red( aRed ), m_green( aGreen ), m_blue( aBlue ), m_alpha( aAlpha ), m_valid( true )
    {
    }

    bool Set( ChannelType aRed, ChannelType aGreen, ChannelType aBlue, ChannelType aAlpha = 255 )
    {
        m_red = aRed;
        m_green = aGreen;
        m_blue = aBlue;
        m_alpha = aAlpha;
        return m_valid = true;
    }

    // Parses "#RRGGBB", "#RRGGBBAA" and "rgb(r,g,b)" / "rgba(r,g,b,a)".
    bool Set( const wxString& aSpec );

    ChannelType Red() const { return m_red; }
    ChannelType Green() const { return m_green; }
    ChannelType Blue() const { return m_blue; }
    ChannelType Alpha() const { return m_alpha; }
    bool        IsOk() const { return m_valid; }

private:
    ChannelType m_red = 0;
    ChannelType m_green = 0;
    ChannelType m_blue = 0;
    ChannelType m_alpha = 255;
    bool        m_valid = false;
};

inline bool wxColour::Set( const wxString& aSpec )
{
    const std::string text = aSpec.ToStdString();

    if( text.size() >= 7 && text[0] == '#' )
    {
        unsigned long value = std::strtoul( text.c_str() + 1, nullptr, 16 );

        if( text.size() >= 9 )
        {
            Set( ( value >> 24 ) & 0xFF, ( value >> 16 ) & 0xFF, ( value >> 8 ) & 0xFF,
                 value & 0xFF );
        }
        else
        {
            Set( ( value >> 16 ) & 0xFF, ( value >> 8 ) & 0xFF, value & 0xFF, 255 );
        }

        return true;
    }

    if( text.compare( 0, 4, "rgb(" ) == 0 || text.compare( 0, 5, "rgba(" ) == 0 )
    {
        int         r = 0, g = 0, b = 0, a = 255;
        const char* values = text.c_str() + ( text[3] == '(' ? 4 : 5 );
        int         parsed = std::sscanf( values, "%d , %d , %d , %d", &r, &g, &b, &a );

        if( parsed >= 3 )
        {
            Set( static_cast<ChannelType>( r ), static_cast<ChannelType>( g ),
                 static_cast<ChannelType>( b ), static_cast<ChannelType>( a ) );
            return true;
        }
    }

    return false;
}
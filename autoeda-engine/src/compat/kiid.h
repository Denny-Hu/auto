// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compatibility layer: lightweight KIID stand-in for GAL bitmap caching.
#pragma once

#include <kicommon.h>
#include <wx/string.h>

#include <cstdint>
#include <string>

class KIID
{
public:
    KIID() = default;
    KIID( int ) {}
    KIID( const std::string& aString ) : m_id( aString ) {}
    KIID( const char* aString ) : m_id( aString ? aString : "" ) {}
    KIID( const wxString& aString ) : m_id( aString.ToStdString() ) {}
    KIID( uint32_t ) {}

    bool operator==( const KIID& aOther ) const { return m_id == aOther.m_id; }
    bool operator!=( const KIID& aOther ) const { return m_id != aOther.m_id; }
    bool operator<( const KIID& aOther ) const { return m_id < aOther.m_id; }
    bool operator>( const KIID& aOther ) const { return m_id > aOther.m_id; }

    std::string AsStdString() const { return m_id; }

private:
    std::string m_id;
};

inline KIID niluuid;
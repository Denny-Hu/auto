// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compatibility layer: wxArrayString used by KiCad TITLE_BLOCK/PAGE_INFO.
// Kept centralized here so KiCad upstream and kicad-wasm stay untouched.
#pragma once

#include "wx/string.h"

#include <algorithm>
#include <vector>

class wxArrayString
{
public:
    wxArrayString() = default;

    void Add( const wxString& aItem ) { m_items.push_back( aItem ); }
    void Add( const char* aItem ) { m_items.emplace_back( aItem ); }

    void Add( const wxString& aItem, size_t aCount )
    {
        m_items.insert( m_items.end(), aCount, aItem );
    }

    size_t GetCount() const { return m_items.size(); }
    size_t size() const { return m_items.size(); }
    bool   IsEmpty() const { return m_items.empty(); }

    wxString&       Item( size_t aIndex ) { return m_items[aIndex]; }
    const wxString& Item( size_t aIndex ) const { return m_items[aIndex]; }

    wxString&       operator[]( size_t aIndex ) { return m_items[aIndex]; }
    const wxString& operator[]( size_t aIndex ) const { return m_items[aIndex]; }

    void Clear() { m_items.clear(); }
    void Empty() { m_items.clear(); }
    void Sort() { std::sort( m_items.begin(), m_items.end() ); }
    void Insert( const wxString& aItem, size_t aIndex ) { m_items.insert( m_items.begin() + aIndex, aItem ); }
    void RemoveAt( size_t aIndex ) { m_items.erase( m_items.begin() + aIndex ); }
    int  Index( const wxString& aItem ) const
    {
        for( size_t i = 0; i < m_items.size(); ++i )
        {
            if( m_items[i] == aItem )
                return static_cast<int>( i );
        }

        return -1;
    }

    std::vector<wxString>::iterator       begin() { return m_items.begin(); }
    std::vector<wxString>::iterator       end() { return m_items.end(); }
    std::vector<wxString>::const_iterator begin() const { return m_items.begin(); }
    std::vector<wxString>::const_iterator end() const { return m_items.end(); }

    std::vector<wxString>&       Items() { return m_items; }
    const std::vector<wxString>& Items() const { return m_items; }

private:
    std::vector<wxString> m_items;
};

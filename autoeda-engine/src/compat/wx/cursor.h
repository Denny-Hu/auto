// autoeda-engine compat: headless wxCursor value type.
//
// The browser sets the canvas CSS cursor from the engine's KICURSOR state; the
// wx cursor object only has to be a cheap value that KiCad's GAL can store.
#pragma once

#include "wx/defs.h"
#include "wx/gdicmn.h"

class wxCursor
{
public:
    wxCursor() = default;
    explicit wxCursor( wxStockCursor aId ) : m_id( aId ) {}
    explicit wxCursor( int aId ) : m_id( static_cast<wxStockCursor>( aId ) ) {}

    wxStockCursor GetId() const { return m_id; }
    bool IsOk() const { return true; }

private:
    wxStockCursor m_id = wxCURSOR_NONE;
};

// wx 3.3+ cursor bundle; the compat layer reports 3.2 so KiCad's GAL uses
// plain wxCursor, but the type is kept for API completeness.
class wxCursorBundle
{
public:
    wxCursorBundle() = default;
    wxCursorBundle( const wxCursor& aCursor ) : m_cursor( aCursor ) {}
    bool IsOk() const { return true; }
    wxCursor GetCursor() const { return m_cursor; }

private:
    wxCursor m_cursor;
};

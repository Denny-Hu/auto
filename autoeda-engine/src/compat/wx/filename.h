// autoeda-engine compat (forked from kicad-wasm/src/wxshim): minimal wxFileName
//
// Enough of <wx/filename.h> for KiCad string_utils.h during the M0 slice.
// Path operations needed by common/io will be expanded in later milestones.
#pragma once

#include "wx/string.h"

class wxFileName
{
public:
    wxFileName() = default;
    explicit wxFileName( const wxString& aPath ) : m_fullName( aPath ) {}

    const wxString& GetFullName() const { return m_fullName; }

private:
    wxString m_fullName;
};

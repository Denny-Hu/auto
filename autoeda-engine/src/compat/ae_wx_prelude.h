// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compatibility layer: force-included wxBase constants for KiCad common sources.
#pragma once

#include <functional>
#include <wx/defs.h>
#include <wx/string.h>

inline const wxString wxEmptyString;

enum wxPrintOrientation
{
    wxPORTRAIT = 1,
    wxLANDSCAPE = 2
};

enum wxPaperSize
{
    wxPAPER_NONE = 0,
    wxPAPER_LETTER,
    wxPAPER_LEGAL,
    wxPAPER_A3,
    wxPAPER_A4,
    wxPAPER_A5,
    wxPAPER_TABLOID,
    wxPAPER_CSHEET,
    wxPAPER_DSHEET,
    wxPAPER_ESHEET,
    wxPAPER_A0,
    wxPAPER_A1,
    wxPAPER_A2
};

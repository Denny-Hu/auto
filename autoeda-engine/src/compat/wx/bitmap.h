// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compatibility layer: minimal wxBitmap types for headless GAL builds.
#pragma once

#include "wx/defs.h"
#include "wx/image.h"

enum wxBitmapType
{
    wxBITMAP_TYPE_INVALID = 0,
    wxBITMAP_TYPE_BMP,
    wxBITMAP_TYPE_BMP_RESOURCE,
    wxBITMAP_TYPE_RESOURCE = wxBITMAP_TYPE_BMP_RESOURCE,
    wxBITMAP_TYPE_ICO,
    wxBITMAP_TYPE_ICO_RESOURCE,
    wxBITMAP_TYPE_CUR,
    wxBITMAP_TYPE_CUR_RESOURCE,
    wxBITMAP_TYPE_XBM,
    wxBITMAP_TYPE_XBM_DATA,
    wxBITMAP_TYPE_XPM,
    wxBITMAP_TYPE_XPM_DATA,
    wxBITMAP_TYPE_TIFF,
    wxBITMAP_TYPE_TIF = wxBITMAP_TYPE_TIFF,
    wxBITMAP_TYPE_GIF,
    wxBITMAP_TYPE_PNG,
    wxBITMAP_TYPE_JPEG,
    wxBITMAP_TYPE_PCX,
    wxBITMAP_TYPE_PICT,
    wxBITMAP_TYPE_ICON,
    wxBITMAP_TYPE_ANI,
    wxBITMAP_TYPE_IFF,
    wxBITMAP_TYPE_TGA,
    wxBITMAP_TYPE_ANY = 50
};

class wxBitmap
{
public:
    wxBitmap() = default;
    explicit wxBitmap( const wxImage& ) {}
    bool IsOk() const { return false; }
    int  GetWidth() const { return 0; }
    int  GetHeight() const { return 0; }
};
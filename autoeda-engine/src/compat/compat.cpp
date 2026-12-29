// SPDX-License-Identifier: GPL-3.0-or-later
//
// Centralized autoeda-engine compatibility definitions. These only satisfy the
// small KiCad common slice linked into this module; upstream sources stay intact.

#include <title_block.h>
#include <eda_units.h>
#include <math/util.h>
#include <build_version.h>
#include <dpi_scaling.h>
#include <view/view_controls.h>

#include "ae_compat_runtime.h"

namespace
{
AeCompatGlInfo g_glInfo;
}

AeCompatGlInfo ae_compat_gl_info()
{
    return g_glInfo;
}

// OPENGL_GAL::init() calls SetOpenGLInfo( vendor, renderer, version ).
void SetOpenGLInfo( const char* aVendor, const char* aRenderer, const char* aVersion )
{
    g_glInfo.vendor = aVendor ? aVendor : "";
    g_glInfo.renderer = aRenderer ? aRenderer : "";
    g_glInfo.version = aVersion ? aVersion : "";
}

void SetOpenGLBackendInfo( wxString aBackend )
{
    g_glInfo.backend = aBackend.ToStdString();
}

double DPI_SCALING::GetDefaultScaleFactor()
{
    return 1.0;
}

// TITLE_BLOCK is polymorphic, so its vtable needs the virtual Format symbol.
// Formatting/plotting is outside the document-object command bus for now.
void TITLE_BLOCK::Format( OUTPUTFORMATTER* ) const
{
}

namespace EDA_UNIT_UTILS
{
int Mm2mils( double aVal )
{
    return KiROUND( aVal * 1000.0 / 25.4 );
}

int Mils2mm( double aVal )
{
    return KiROUND( aVal * 25.4 / 1000.0 );
}
} // namespace EDA_UNIT_UTILS

namespace KIGFX
{
void VC_SETTINGS::Reset()
{
    m_showCursor = false;
    m_forcedPosition = { 0.0, 0.0 };
    m_forceCursorPosition = false;
    m_cursorCaptured = false;
    m_snappingEnabled = true;
    m_grabMouse = false;
    m_focusFollowSchPcb = false;
    m_autoPanEnabled = false;
    m_autoPanSettingEnabled = false;
    m_autoPanMargin = 0.02f;
    m_autoPanSpeed = 0.15f;
    m_autoPanAcceleration = 5.0f;
    m_warpCursor = false;
    m_horizontalPan = false;
    m_zoomAcceleration = false;
    m_zoomSpeed = 5;
    m_zoomSpeedAuto = true;
    m_scrollModifierZoom = 0;
    m_scrollModifierPanH = WXK_CONTROL;
    m_scrollModifierPanV = WXK_SHIFT;
    m_motionPanModifier = 0;
    m_dragLeft = MOUSE_DRAG_ACTION::NONE;
    m_dragMiddle = MOUSE_DRAG_ACTION::PAN;
    m_dragRight = MOUSE_DRAG_ACTION::PAN;
    m_lastKeyboardCursorPositionValid = false;
    m_lastKeyboardCursorPosition = { 0.0, 0.0 };
    m_lastKeyboardCursorCommand = 0;
    m_scrollReverseZoom = false;
    m_scrollReversePanH = false;
}
} // namespace KIGFX

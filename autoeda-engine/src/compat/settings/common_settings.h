// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compatibility layer: minimal COMMON_SETTINGS for GAL scale computation.
#pragma once

#include <mouse_drag_action.h>

struct APPEARANCE_SETTINGS_COMPAT
{
    double zoom_correction_factor = 1.0;
    bool   use_custom_cursors = false;
};

class COMMON_SETTINGS
{
public:
    APPEARANCE_SETTINGS_COMPAT m_Appearance;
};
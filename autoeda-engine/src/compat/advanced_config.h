// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compatibility layer: minimal Advanced Config for browser GAL builds.
#pragma once

class ADVANCED_CFG
{
public:
    static const ADVANCED_CFG& GetCfg()
    {
        static const ADVANCED_CFG cfg;
        return cfg;
    }

    bool m_DrawTriangulationOutlines = false;
    int  m_ScreenDPI = 96;
};
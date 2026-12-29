// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compatibility layer: minimal PGM_BASE exposing the GL context manager.
#pragma once

#include <kicad_gl/gl_context_mgr.h>
#include <settings/common_settings.h>

class PGM_BASE
{
public:
    static PGM_BASE& Instance()
    {
        static PGM_BASE instance;
        return instance;
    }

    COMMON_SETTINGS* GetCommonSettings() { return &m_commonSettings; }

    COMMON_SETTINGS m_commonSettings;

    GL_CONTEXT_MANAGER* GetGLContextManager()
    {
        static GL_CONTEXT_MANAGER mgr;
        return &mgr;
    }
};

inline PGM_BASE* PgmOrNull() { return &PGM_BASE::Instance(); }

inline PGM_BASE& Pgm()
{
    return PGM_BASE::Instance();
}
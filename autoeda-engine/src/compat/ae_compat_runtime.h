// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compatibility layer: runtime information captured by KiCad's
// OpenGL GAL during init(). Exposed to the gal.state command adapter.
#pragma once

#include <string>

struct AeCompatGlInfo
{
    std::string vendor;
    std::string renderer;
    std::string version;
    std::string backend;
};

AeCompatGlInfo ae_compat_gl_info();

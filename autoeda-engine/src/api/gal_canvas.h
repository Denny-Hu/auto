// SPDX-License-Identifier: GPL-3.0-or-later
//
// autoeda-engine GAL command interface: gal.* commands drive the real KiCad
// OPENGL_GAL (compiled to WebGL2) inside the engine worker.
#pragma once

#include <nlohmann/json.hpp>

#include <string>

namespace autoeda
{
// Returns true when a command name belongs to the gal.* command family.
bool isGalCommand( const std::string& aCommand );

// Executes one gal.* command and returns the full JSON response envelope.
std::string handleGalCommand( const nlohmann::json& aRequest );
} // namespace autoeda

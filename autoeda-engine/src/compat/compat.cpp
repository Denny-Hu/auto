// SPDX-License-Identifier: GPL-3.0-or-later
//
// Centralized autoeda-engine compatibility definitions. These only satisfy the
// small KiCad common slice linked into this module; upstream sources stay intact.

#include <title_block.h>
#include <eda_units.h>
#include <math/util.h>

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

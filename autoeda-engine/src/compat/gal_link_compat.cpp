// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compatibility layer: narrow link/runtime bridges required by the
// KiCad OPENGL_GAL slice.  Geometry and UTF-8 helpers mirror upstream algorithms;
// text/metrics hooks cover only paths the bitmap-text workbench does not enter.

#include <iterator>
#include <optional>
#include <bezier_curves.h>
#include <core/utf8.h>
#include <font/font.h>
#include <font/font_metrics.h>
#include <font/glyph.h>
#include <font/text_attributes.h>
#include <geometry/geometry_utils.h>
#include <geometry/shape_poly_set.h>
#include <confirm.h>

#include <wx/window.h>

#include <GLES3/gl3.h>
#include <GL/gl.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>

// Same algorithm as kicad-source/libs/kimath/src/geometry/geometry_utils.cpp.
int GetArcToSegmentCount( int aRadius, int aErrorMax, const EDA_ANGLE& aArcAngle )
{
    aRadius = std::max( 1, aRadius );
    aErrorMax = std::max( 1, aErrorMax );

    const double rel_error = static_cast<double>( aErrorMax ) / aRadius;
    double arc_increment = 180.0 / M_PI * std::acos( 1.0 - rel_error ) * 2.0;
    arc_increment = std::min( 360.0 / 8.0, arc_increment );

    const int segCount = KiROUND( std::fabs( aArcAngle.AsDegrees() ) / arc_increment );
    return std::max( segCount, 2 );
}

// Sampling implementation for the curve path only.  The workbench command layer
// currently emits segments, rectangles, circles and bitmap text.
void BEZIER_POLY::GetPoly( std::vector<VECTOR2D>& aOutput, double aMaxError )
{
    aOutput.clear();

    if( m_ctrlPts.size() < 3 || m_ctrlPts.size() > 4 )
        return;

    const double error = std::max( aMaxError, 0.01 );
    double span = 0.0;

    for( std::size_t i = 1; i < m_ctrlPts.size(); ++i )
        span += ( m_ctrlPts[i] - m_ctrlPts[i - 1] ).EuclideanNorm();

    const int steps = std::clamp( static_cast<int>( std::ceil( span / error ) ), 2, 256 );

    for( int i = 0; i <= steps; ++i )
    {
        const double t = static_cast<double>( i ) / steps;
        const double u = 1.0 - t;
        VECTOR2D point;

        if( m_ctrlPts.size() == 3 )
        {
            point = m_ctrlPts[0] * ( u * u ) + m_ctrlPts[1] * ( 2.0 * u * t )
                  + m_ctrlPts[2] * ( t * t );
        }
        else
        {
            point = m_ctrlPts[0] * ( u * u * u )
                  + m_ctrlPts[1] * ( 3.0 * u * u * t )
                  + m_ctrlPts[2] * ( 3.0 * u * t * t )
                  + m_ctrlPts[3] * ( t * t * t );
        }

        aOutput.push_back( point );
    }
}

// The workbench does not use GPU-cached triangulated polysets.  Conservatively
// report stale so callers fall back to outline drawing instead of using an
// uninitialised cache.
bool SHAPE_POLY_SET::IsTriangulationUpToDate() const
{
    return false;
}

TEXT_ATTRIBUTES::TEXT_ATTRIBUTES( KIFONT::FONT* aFont ) :
        m_Font( aFont ),
        m_Halign( GR_TEXT_H_ALIGN_CENTER ),
        m_Valign( GR_TEXT_V_ALIGN_CENTER ),
        m_Angle( ANGLE_0 ),
        m_LineSpacing( 1.0 ),
        m_StrokeWidth( 0 ),
        m_Italic( false ),
        m_Bold( false ),
        m_Underlined( false ),
        m_Hover( false ),
        m_Color( KIGFX::COLOR4D::UNSPECIFIED ),
        m_Mirrored( false ),
        m_Multiline( true ),
        m_KeepUpright( false ),
        m_StoredStrokeWidth( 0 )
{
}

const KIFONT::METRICS& KIFONT::METRICS::Default()
{
    static const METRICS defaultMetrics;
    return defaultMetrics;
}

KIFONT::FONT* KIFONT::FONT::GetFont( const wxString&, bool, bool,
                                    const std::vector<wxString>*, bool )
{
    // OPENGL_GAL::BitmapText uses its built-in bitmap font and only enters
    // FONT::Draw for markup, multiline or mirrored text.
    return nullptr;
}

void KIFONT::FONT::Draw( KIGFX::GAL*, const wxString&, const VECTOR2I&, const VECTOR2I&,
                        const TEXT_ATTRIBUTES&, const METRICS&, std::optional<VECTOR2I>,
                        wxString* ) const
{
}

void KIFONT::OUTLINE_GLYPH::Triangulate(
        std::function<void( const VECTOR2I&, const VECTOR2I&, const VECTOR2I& )> ) const
{
}

UTF8::UTF8( const wxString& aString ) : m_s( aString.ToStdString() )
{
}

int UTF8::uni_forward( const unsigned char* aSequence, unsigned* aResult )
{
    if( !aSequence )
        return 0;

    const unsigned char first = aSequence[0];

    if( first < 0x80 )
    {
        if( aResult )
            *aResult = first;
        return 1;
    }

    int len = 0;
    unsigned cp = 0;

    if( ( first & 0xE0 ) == 0xC0 )
    {
        len = 2;
        cp = first & 0x1F;
    }
    else if( ( first & 0xF0 ) == 0xE0 )
    {
        len = 3;
        cp = first & 0x0F;
    }
    else if( ( first & 0xF8 ) == 0xF0 )
    {
        len = 4;
        cp = first & 0x07;
    }
    else
    {
        return 0;
    }

    for( int i = 1; i < len; ++i )
    {
        if( ( aSequence[i] & 0xC0 ) != 0x80 )
            return 0;
        cp = ( cp << 6 ) | ( aSequence[i] & 0x3F );
    }

    if( aResult )
        *aResult = cp;

    return len;
}

void DisplayError( wxWindow*, const wxString& aText )
{
    std::fprintf( stderr, "[autoeda-gal] %s\n", aText.c_str() );
}

void DisplayErrorMessage( wxWindow*, const wxString& aMessage, const wxString& aExtraInfo )
{
    if( aExtraInfo.IsEmpty() )
        std::fprintf( stderr, "[autoeda-gal] %s\n", aMessage.c_str() );
    else
        std::fprintf( stderr, "[autoeda-gal] %s: %s\n", aMessage.c_str(), aExtraInfo.c_str() );
}

// Emscripten's WebGL2 library maps most legacy immediate-mode calls but omits
// these three.  The GAL workbench renders through its shader VBO path; the
// mapping stubs keep unused legacy entry points linkable, while glVertex2d
// forwards to the implemented immediate-mode function.
extern "C" {

void* glMapBufferRange( GLenum, GLintptr, GLsizeiptr, GLbitfield )
{
    return nullptr;
}

GLboolean glUnmapBuffer( GLenum )
{
    return GL_TRUE;
}

void glVertex2d( GLdouble aX, GLdouble aY )
{
    glVertex2f( static_cast<GLfloat>( aX ), static_cast<GLfloat>( aY ) );
}

}
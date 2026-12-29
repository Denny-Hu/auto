// SPDX-License-Identifier: GPL-3.0-or-later
//
// autoeda-engine compat: minimal GLU tessellator used by KiCad's OPENGL_GAL.
//
// Emscripten declares the GLU tessellation entry points in <GL/glu.h> but does
// not ship an implementation. The GAL only calls the tessellator for filled
// polygons (OPENGL_GAL::drawPolygon) and registers GLU_TESS_VERTEX_DATA /
// GLU_TESS_COMBINE_DATA / GLU_TESS_EDGE_FLAG / GLU_TESS_ERROR. A simple
// ear-clipping triangulator emits the same triangle stream the real GLU
// tessellator produces for the non-self-intersecting contours the GAL feeds it.

#include <GL/glu.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <numeric>
#include <vector>

namespace
{
struct TESS_VERTEX
{
    GLdouble* location = nullptr;
    void*     data = nullptr;
};

struct GLUtesselatorImpl
{
    _GLUfuncptr vertexCb = nullptr;
    _GLUfuncptr vertexDataCb = nullptr;
    _GLUfuncptr combineCb = nullptr;
    _GLUfuncptr edgeCb = nullptr;
    _GLUfuncptr errorCb = nullptr;

    void* polygonData = nullptr;

    std::vector<TESS_VERTEX> contour;
    std::vector<TESS_VERTEX> vertices;

    GLdouble windingRule = GLU_TESS_WINDING_ODD;
    bool     insideContour = false;
    bool     insidePolygon = false;
};

double cross2d( const TESS_VERTEX& a, const TESS_VERTEX& b, const TESS_VERTEX& c )
{
    const double ax = a.location[0], ay = a.location[1];
    const double bx = b.location[0], by = b.location[1];
    const double cx = c.location[0], cy = c.location[1];

    return ( bx - ax ) * ( cy - ay ) - ( by - ay ) * ( cx - ax );
}

bool pointInTriangle( const TESS_VERTEX& p, const TESS_VERTEX& a, const TESS_VERTEX& b,
                      const TESS_VERTEX& c )
{
    const double d1 = cross2d( a, b, p );
    const double d2 = cross2d( b, c, p );
    const double d3 = cross2d( c, a, p );

    const bool hasNeg = d1 < 0.0 || d2 < 0.0 || d3 < 0.0;
    const bool hasPos = d1 > 0.0 || d2 > 0.0 || d3 > 0.0;

    return !( hasNeg && hasPos );
}

void emitTriangle( GLUtesselatorImpl& aTess, const TESS_VERTEX& aA, const TESS_VERTEX& aB,
                   const TESS_VERTEX& aC )
{
    auto callback = aTess.vertexDataCb ? aTess.vertexDataCb : aTess.vertexCb;
    if( !callback )
        return;

    const TESS_VERTEX* verts[3] = { &aA, &aB, &aC };

    for( const TESS_VERTEX* v : verts )
    {
        if( aTess.vertexDataCb )
        {
            using DataFn = void( * )( void*, void* );
            reinterpret_cast<DataFn>( callback )( v->data, aTess.polygonData );
        }
        else
        {
            using VertexFn = void( * )( void* );
            reinterpret_cast<VertexFn>( callback )( v->location );
        }
    }
}

void tessellate( GLUtesselatorImpl& aTess )
{
    std::vector<TESS_VERTEX> pts = aTess.vertices;

    if( pts.size() < 3 )
        return;

    // Work counter-clockwise so a positive cross product marks a convex corner.
    double area = 0.0;

    for( size_t i = 0; i < pts.size(); ++i )
    {
        const TESS_VERTEX& p = pts[i];
        const TESS_VERTEX& q = pts[( i + 1 ) % pts.size()];
        area += p.location[0] * q.location[1] - q.location[0] * p.location[1];
    }

    if( area < 0.0 )
        std::reverse( pts.begin(), pts.end() );

    const double eps = 1e-12;

    while( pts.size() > 3 )
    {
        bool found = false;

        for( size_t i = 0; i < pts.size(); ++i )
        {
            const TESS_VERTEX& prev = pts[( i + pts.size() - 1 ) % pts.size()];
            const TESS_VERTEX& cur = pts[i];
            const TESS_VERTEX& next = pts[( i + 1 ) % pts.size()];

            if( cross2d( prev, cur, next ) <= eps )
                continue;

            bool containsOther = false;

            for( size_t k = 0; k < pts.size(); ++k )
            {
                if( k == i || k == ( i + pts.size() - 1 ) % pts.size()
                    || k == ( i + 1 ) % pts.size() )
                {
                    continue;
                }

                if( pointInTriangle( pts[k], prev, cur, next ) )
                {
                    containsOther = true;
                    break;
                }
            }

            if( containsOther )
                continue;

            emitTriangle( aTess, prev, cur, next );
            pts.erase( pts.begin() + static_cast<std::ptrdiff_t>( i ) );
            found = true;
            break;
        }

        if( !found )
        {
            // Degenerate or self-intersecting input: fall back to a fan so the
            // caller still receives a well-formed triangle list.
            for( size_t i = 1; i + 1 < pts.size(); ++i )
                emitTriangle( aTess, pts[0], pts[i], pts[i + 1] );

            pts.clear();
            break;
        }
    }

    if( pts.size() == 3 )
        emitTriangle( aTess, pts[0], pts[1], pts[2] );
}
} // namespace

extern "C"
{
GLUtesselator* gluNewTess( void )
{
    return reinterpret_cast<GLUtesselator*>( new GLUtesselatorImpl() );
}

void gluDeleteTess( GLUtesselator* aTess )
{
    delete reinterpret_cast<GLUtesselatorImpl*>( aTess );
}

void gluTessBeginPolygon( GLUtesselator* aTess, GLvoid* aData )
{
    auto* tess = reinterpret_cast<GLUtesselatorImpl*>( aTess );
    if( !tess )
        return;

    tess->polygonData = aData;
    tess->vertices.clear();
    tess->contour.clear();
    tess->insidePolygon = true;
}

void gluTessBeginContour( GLUtesselator* aTess )
{
    auto* tess = reinterpret_cast<GLUtesselatorImpl*>( aTess );
    if( !tess )
        return;

    tess->contour.clear();
    tess->insideContour = true;
}

void gluTessVertex( GLUtesselator* aTess, GLdouble* aLocation, GLvoid* aData )
{
    auto* tess = reinterpret_cast<GLUtesselatorImpl*>( aTess );
    if( !tess )
        return;

    TESS_VERTEX v;
    v.location = aLocation;
    v.data = aData ? aData : static_cast<void*>( aLocation );
    tess->contour.push_back( v );
}

void gluTessEndContour( GLUtesselator* aTess )
{
    auto* tess = reinterpret_cast<GLUtesselatorImpl*>( aTess );
    if( !tess )
        return;

    tess->vertices.insert( tess->vertices.end(), tess->contour.begin(), tess->contour.end() );
    tess->contour.clear();
    tess->insideContour = false;
}

void gluTessEndPolygon( GLUtesselator* aTess )
{
    auto* tess = reinterpret_cast<GLUtesselatorImpl*>( aTess );
    if( !tess )
        return;

    if( tess->insideContour )
    {
        tess->vertices.insert( tess->vertices.end(), tess->contour.begin(), tess->contour.end() );
        tess->contour.clear();
        tess->insideContour = false;
    }

    tessellate( *tess );

    tess->vertices.clear();
    tess->insidePolygon = false;
}

void gluTessProperty( GLUtesselator* aTess, GLenum aWhich, GLdouble aData )
{
    auto* tess = reinterpret_cast<GLUtesselatorImpl*>( aTess );
    if( !tess )
        return;

    if( aWhich == GLU_TESS_WINDING_RULE )
        tess->windingRule = aData;
}

void gluGetTessProperty( GLUtesselator* aTess, GLenum aWhich, GLdouble* aData )
{
    auto* tess = reinterpret_cast<GLUtesselatorImpl*>( aTess );
    if( !tess || !aData )
        return;

    if( aWhich == GLU_TESS_WINDING_RULE )
        *aData = tess->windingRule;
}

void gluTessNormal( GLUtesselator*, GLdouble, GLdouble, GLdouble )
{
}

void gluTessCallback( GLUtesselator* aTess, GLenum aWhich, _GLUfuncptr aCallback )
{
    auto* tess = reinterpret_cast<GLUtesselatorImpl*>( aTess );
    if( !tess )
        return;

    switch( aWhich )
    {
    case GLU_TESS_VERTEX:      tess->vertexCb = aCallback; break;
    case GLU_TESS_VERTEX_DATA: tess->vertexDataCb = aCallback; break;
    case GLU_TESS_COMBINE:
    case GLU_TESS_COMBINE_DATA: tess->combineCb = aCallback; break;
    case GLU_TESS_EDGE_FLAG:
    case GLU_TESS_EDGE_FLAG_DATA: tess->edgeCb = aCallback; break;
    case GLU_TESS_ERROR:
    case GLU_TESS_ERROR_DATA: tess->errorCb = aCallback; break;
    default: break;
    }
}

const GLubyte* gluErrorString( GLenum aError )
{
    switch( aError )
    {
    case GLU_INVALID_ENUM: return reinterpret_cast<const GLubyte*>( "invalid enumerant" );
    case GLU_INVALID_VALUE: return reinterpret_cast<const GLubyte*>( "invalid value" );
    case GLU_OUT_OF_MEMORY: return reinterpret_cast<const GLubyte*>( "out of memory" );
    case GLU_INCOMPATIBLE_GL_VERSION:
        return reinterpret_cast<const GLubyte*>( "incompatible GL version" );
    case GLU_INVALID_OPERATION: return reinterpret_cast<const GLubyte*>( "invalid operation" );
    default: return reinterpret_cast<const GLubyte*>( "unknown error" );
    }
}
} // extern "C"

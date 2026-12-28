// kicad-wasm / M1: KiCad libs/kimath geometry C ABI for JS.
//
// This is still a deliberately small vertical slice, but it is upstream KiCad code:
// VECTOR2, EDA_ANGLE, SEG, LINE, KiROUND/trigo helpers, and CalcArcCenter.
// The selftest returns both pass/fail checks and a renderable scene for the browser demo.

#include <emscripten/emscripten.h>

#include <geometry/eda_angle.h>
#include <geometry/line.h>
#include <geometry/seg.h>
#include <math/vector2d.h>
#include <trigo.h>

#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

namespace
{
std::string g_scratch;

struct TestResult
{
    std::string name;
    bool        pass;
    std::string expected;
    std::string actual;
    std::string detail;
};

std::string number( double aValue )
{
    if( std::abs( aValue ) < 1e-12 )
        aValue = 0.0;

    char buffer[64];
    std::snprintf( buffer, sizeof( buffer ), "%.10g", aValue );
    return buffer;
}

std::string integer( int aValue )
{
    return std::to_string( aValue );
}

std::string point( const VECTOR2I& aPoint )
{
    return "[" + integer( aPoint.x ) + "," + integer( aPoint.y ) + "]";
}

std::string point( double aX, double aY )
{
    return "[" + number( aX ) + "," + number( aY ) + "]";
}

std::string boolean( bool aValue )
{
    return aValue ? "true" : "false";
}

TestResult check( const std::string& aName, bool aPass, const std::string& aExpected,
                  const std::string& aActual, const std::string& aDetail = {} )
{
    return TestResult{ aName, aPass, aExpected, aActual, aDetail };
}

std::string testsJson( const std::vector<TestResult>& aTests )
{
    std::string json = "[";
    bool        first = true;

    for( const TestResult& test : aTests )
    {
        if( !first )
            json += ",";

        first = false;
        json += "{\"name\":\"";
        json += test.name;
        json += "\",\"pass\":";
        json += boolean( test.pass );
        json += ",\"expected\":";
        json += test.expected;
        json += ",\"actual\":";
        json += test.actual;
        json += ",\"detail\":\"";
        json += test.detail;
        json += "\"}";
    }

    json += "]";
    return json;
}

} // namespace

extern "C"
{

// Run real KiCad geometry operations and return their observed outputs.
EMSCRIPTEN_KEEPALIVE const char* kw_geometry_selftest_json()
{
    std::vector<TestResult> tests;

    const SEG diagA( VECTOR2I( 0, 0 ), VECTOR2I( 100, 100 ) );
    const SEG diagB( VECTOR2I( 0, 100 ), VECTOR2I( 100, 0 ) );
    const OPT_VECTOR2I crossing = diagA.Intersect( diagB );
    const VECTOR2I expectedCrossing( 50, 50 );
    const bool crossingOk = crossing.has_value() && *crossing == expectedCrossing;

    tests.push_back( check( "seg.intersection", crossingOk, point( expectedCrossing ),
                            crossing ? point( *crossing ) : "null",
                            "SEG::Intersect on two diagonals" ) );

    const SEG horizontal( VECTOR2I( 0, 0 ), VECTOR2I( 100, 0 ) );
    const VECTOR2I queryPoint( 40, 30 );
    const int pointDistance = horizontal.Distance( queryPoint );
    tests.push_back( check( "seg.point_distance", pointDistance == 30, "30",
                            integer( pointDistance ), "SEG::Distance(point)" ) );

    const VECTOR2I projected = horizontal.NearestPoint( VECTOR2I( 40, 70 ) );
    const VECTOR2I expectedProjection( 40, 0 );
    tests.push_back( check( "seg.nearest_point", projected == expectedProjection,
                            point( expectedProjection ), point( projected ),
                            "SEG::NearestPoint on horizontal segment" ) );

    const SEG parallel( VECTOR2I( 0, 30 ), VECTOR2I( 100, 30 ) );
    const int segDistance = horizontal.Distance( parallel );
    tests.push_back( check( "seg.segment_distance", segDistance == 30, "30",
                            integer( segDistance ), "SEG::Distance(segment)" ) );

    const LINE infinite( VECTOR2I( 0, 0 ), VECTOR2I( 10, 0 ) );
    const SEG vertical( VECTOR2I( 25, -5 ), VECTOR2I( 25, 5 ) );
    const OPT_VECTOR2I lineHit = infinite.Intersect( vertical );
    const VECTOR2I expectedLineHit( 25, 0 );
    const bool lineHitOk = lineHit.has_value() && *lineHit == expectedLineHit;

    tests.push_back( check( "line.segment_intersection", lineHitOk,
                            point( expectedLineHit ),
                            lineHit ? point( *lineHit ) : "null",
                            "LINE::Intersect(SEG) outside the original segment span" ) );

    VECTOR2I rotated( 100, 0 );
    RotatePoint( rotated, EDA_ANGLE( 90.0, DEGREES_T ) );
    const VECTOR2I expectedRotated( 0, -100 );
    tests.push_back( check( "rotate.90deg", rotated == expectedRotated,
                            point( expectedRotated ), point( rotated ),
                            "KiCad RotatePoint(int*, int*, EDA_ANGLE)" ) );

    const VECTOR2I arcCenter = CalcArcCenter( VECTOR2I( 0, 100 ), VECTOR2I( 100, 0 ),
                                              VECTOR2I( 0, -100 ) );
    const VECTOR2I expectedCenter( 0, 0 );
    tests.push_back( check( "arc.center_through_3_points", arcCenter == expectedCenter,
                            point( expectedCenter ), point( arcCenter ),
                            "CalcArcCenter(start, mid, end)" ) );

    const double normalized = EDA_ANGLE( 270.0, DEGREES_T ).Normalize180().AsDegrees();
    tests.push_back( check( "angle.normalize180", std::abs( normalized + 90.0 ) < 1e-9,
                            "-90", number( normalized ),
                            "EDA_ANGLE::Normalize180 wraps 270 to -90" ) );

    bool allPass = true;

    for( const TestResult& test : tests )
        allPass = allPass && test.pass;

    std::string json;
    json.reserve( 4096 );
    json += "{\"ok\":";
    json += boolean( allPass );
    json += ",\"module\":\"kimath\",\"tests\":";
    json += testsJson( tests );
    json += ",\"scene\":{";
    json += "\"segments\":[";
    json += "{\"id\":\"A\",\"a\":[0,0],\"b\":[100,100],\"role\":\"crossing\"},";
    json += "{\"id\":\"B\",\"a\":[0,100],\"b\":[100,0],\"role\":\"crossing\"},";
    json += "{\"id\":\"C\",\"a\":[0,130],\"b\":[100,130],\"role\":\"parallel\"},";
    json += "{\"id\":\"L\",\"a\":[120,10],\"b\":[150,40],\"role\":\"nearest\"},";
    json += "{\"id\":\"R\",\"a\":[0,0],\"b\":[0,-100],\"role\":\"rotated\"}";
    json += "],\"points\":[";
    json += "{\"id\":\"intersection\",\"p\":[50,50],\"kind\":\"hit\"},";
    json += "{\"id\":\"projection\",\"p\":[40,0],\"kind\":\"nearest\"},";
    json += "{\"id\":\"query\",\"p\":[40,30],\"kind\":\"query\"},";
    json += "{\"id\":\"rotated\",\"p\":[0,-100],\"kind\":\"rotated\"}";
    json += "],\"arc\":{\"start\":[0,100],\"mid\":[100,0],\"end\":[0,-100],\"center\":[0,0],\"radius\":100}";
    json += "}}";

    g_scratch = std::move( json );
    return g_scratch.c_str();
}

EMSCRIPTEN_KEEPALIVE const char* kw_geometry_seg_intersect_json(
        int aAx, int aAy, int aBx, int aBy, int aCx, int aCy, int aDx, int aDy )
{
    const SEG first( VECTOR2I( aAx, aAy ), VECTOR2I( aBx, aBy ) );
    const SEG second( VECTOR2I( aCx, aCy ), VECTOR2I( aDx, aDy ) );
    const OPT_VECTOR2I hit = first.Intersect( second );

    g_scratch = "{\"ok\":true,\"intersects\":";
    g_scratch += boolean( hit.has_value() );
    g_scratch += ",\"hit\":";
    g_scratch += hit ? point( *hit ) : "null";
    g_scratch += ",\"distance\":";
    g_scratch += integer( first.Distance( second ) );
    g_scratch += "}";
    return g_scratch.c_str();
}

EMSCRIPTEN_KEEPALIVE const char* kw_geometry_seg_distance_json(
        int aAx, int aAy, int aBx, int aBy, int aCx, int aCy, int aDx, int aDy )
{
    const SEG first( VECTOR2I( aAx, aAy ), VECTOR2I( aBx, aBy ) );
    const SEG second( VECTOR2I( aCx, aCy ), VECTOR2I( aDx, aDy ) );
    const int64_t distanceSq = first.SquaredDistance( second );

    g_scratch = "{\"ok\":true,\"distance\":";
    g_scratch += integer( first.Distance( second ) );
    g_scratch += ",\"distanceSquared\":";
    g_scratch += std::to_string( distanceSq );
    g_scratch += "}";
    return g_scratch.c_str();
}

EMSCRIPTEN_KEEPALIVE const char* kw_geometry_rotate_json( int aX, int aY, double aDegrees )
{
    VECTOR2I pointToRotate( aX, aY );
    RotatePoint( pointToRotate, EDA_ANGLE( aDegrees, DEGREES_T ) );

    g_scratch = "{\"ok\":true,\"input\":";
    g_scratch += point( aX, aY );
    g_scratch += ",\"degrees\":";
    g_scratch += number( aDegrees );
    g_scratch += ",\"point\":";
    g_scratch += point( pointToRotate );
    g_scratch += "}";
    return g_scratch.c_str();
}

EMSCRIPTEN_KEEPALIVE const char* kw_geometry_arc_center_json(
        int aSx, int aSy, int aMx, int aMy, int aEx, int aEy )
{
    const VECTOR2I center = CalcArcCenter( VECTOR2I( aSx, aSy ), VECTOR2I( aMx, aMy ),
                                           VECTOR2I( aEx, aEy ) );

    g_scratch = "{\"ok\":true,\"center\":";
    g_scratch += point( center );
    g_scratch += "}";
    return g_scratch.c_str();
}

} // extern "C"
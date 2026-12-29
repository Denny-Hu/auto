// SPDX-License-Identifier: GPL-3.0-or-later
//
// autoeda-engine GAL adapter: drives KiCad's real OPENGL_GAL (compiled through
// Emscripten to WebGL2) from the JSON command bus. All engine-side graphics,
// camera state and pointer hit-testing live here in the worker; the React slot
// only forwards events and displays the transferred OffscreenCanvas.
#include "gal_canvas.h"

#include <ae_compat_runtime.h>
#include <glad/gl.h>
#include <pgm_base.h>
#include <wx/glcanvas.h>
#include <wx/window.h>

#include <font/text_attributes.h>
#include <gal/color4d.h>
#include <gal/gal_display_options.h>
#include <gal/graphics_abstraction_layer.h>
#include <gal/opengl/opengl_gal.h>
#include <view/view_controls.h>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_set>
#include <vector>

namespace autoeda
{
namespace
{
using Json = nlohmann::json;
using KIGFX::COLOR4D;

constexpr int    MAX_DIMENSION = 8192;
constexpr int    MIN_DIMENSION = 2;
constexpr double CANVAS_DPI = 96.0;
constexpr double WORLD_UNIT_LENGTH = 1.0 / CANVAS_DPI;
constexpr double MIN_ZOOM = 0.005;
constexpr double MAX_ZOOM = 512.0;
constexpr std::size_t MAX_SCENE_ITEMS = 2048;

struct SegmentItem
{
    std::string name;
    double      x1 = 0.0;
    double      y1 = 0.0;
    double      x2 = 0.0;
    double      y2 = 0.0;
    double      width = 1.2;
    COLOR4D     color = COLOR4D( 0.28, 0.85, 1.0, 1.0 );
};

struct RectItem
{
    std::string name;
    double      x1 = 0.0;
    double      y1 = 0.0;
    double      x2 = 0.0;
    double      y2 = 0.0;
    double      width = 1.0;
    bool        filled = false;
    COLOR4D     color = COLOR4D( 1.0, 0.70, 0.28, 1.0 );
};

struct CircleItem
{
    std::string name;
    double      cx = 0.0;
    double      cy = 0.0;
    double      radius = 10.0;
    double      width = 1.0;
    bool        filled = false;
    COLOR4D     color = COLOR4D( 0.56, 0.94, 0.65, 1.0 );
};

struct LabelItem
{
    std::string text;
    double      x = 0.0;
    double      y = 0.0;
    double      size = 8.0;
    COLOR4D     color = COLOR4D( 0.91, 0.96, 1.0, 1.0 );
};

struct ReadbackStats
{
    int         width = 0;
    int         height = 0;
    std::size_t readBytes = 0;
    bool        nonEmpty = false;
    std::size_t nonBackgroundPixels = 0;
    std::size_t distinctColors = 0;
    std::uint32_t checksum = 0;
    int         glError = 0;
    bool        valid = false;
};

struct EndpointRef
{
    int    segment = -1;
    int    end = -1;
    double sx = 0.0;
    double sy = 0.0;
};

struct GalState
{
    KIGFX::GAL_DISPLAY_OPTIONS m_displayOptions;
    KIGFX::VC_SETTINGS         m_vcSettings;
    std::unique_ptr<wxWindow>  m_host;
    std::unique_ptr<KIGFX::OPENGL_GAL> m_gal;

    bool        initialized = false;
    int         width = 0;
    int         height = 0;
    double      dpr = 1.0;
    double      zoom = 1.0;
    VECTOR2D    lookAt = VECTOR2D( 0.0, 0.0 );
    COLOR4D     background = COLOR4D( 0.027, 0.067, 0.106, 1.0 );
    COLOR4D     gridColor = COLOR4D( 0.075, 0.157, 0.227, 0.65 );
    double      gridStep = 10.0;
    bool        showGrid = true;

    std::vector<SegmentItem> segments;
    std::vector<RectItem>    rects;
    std::vector<CircleItem>  circles;
    std::vector<LabelItem>   labels;

    bool   hasHit = false;
    double hitX = 0.0;
    double hitY = 0.0;

    double pointerX = 0.0;
    double pointerY = 0.0;
    bool   pointerInside = false;
    bool   pointerCaptured = false;

    EndpointRef hover;
    bool        dragging = false;
    int         dragSegment = -1;
    int         dragEnd = -1;

    bool     panning = false;
    double   panStartX = 0.0;
    double   panStartY = 0.0;
    VECTOR2D panStartLookAt = VECTOR2D( 0.0, 0.0 );

    std::string lastInput = "none";
    int         frameCount = 0;
    int         glError = 0;
    std::string lastRenderError;
    std::string lastInitError;

    int inputEvents = 0;
    int dragMoves = 0;
    int panMoves = 0;
    int wheelEvents = 0;
    int commits = 0;

    ReadbackStats lastReadback;
};

GalState& S()
{
    static GalState state;
    return state;
}

bool finiteNumber( double aValue )
{
    return std::isfinite( aValue );
}

double jsonNumber( const Json& aObject, const char* aKey, double aDefault )
{
    if( aObject.is_object() && aObject.contains( aKey ) && aObject[aKey].is_number() )
    {
        double value = aObject[aKey].get<double>();

        if( finiteNumber( value ) )
            return value;
    }

    return aDefault;
}

bool jsonInt( const Json& aObject, const char* aKey, int& aOut )
{
    if( !aObject.is_object() || !aObject.contains( aKey ) || !aObject[aKey].is_number() )
        return false;

    double value = aObject[aKey].get<double>();

    if( !finiteNumber( value ) )
        return false;

    aOut = static_cast<int>( std::lround( value ) );
    return true;
}

bool requiredNumber( const Json& aObject, const char* aKey, double& aOut )
{
    if( !aObject.is_object() || !aObject.contains( aKey ) || !aObject[aKey].is_number() )
        return false;

    aOut = aObject[aKey].get<double>();
    return finiteNumber( aOut );
}

bool requiredInt( const Json& aObject, const char* aKey, int& aOut )
{
    double value = 0.0;

    if( !requiredNumber( aObject, aKey, value ) )
        return false;

    aOut = static_cast<int>( std::lround( value ) );
    return true;
}

bool parseHexNibble( char aChar, int& aOut )
{
    if( aChar >= '0' && aChar <= '9' )
    {
        aOut = aChar - '0';
        return true;
    }

    if( aChar >= 'a' && aChar <= 'f' )
    {
        aOut = 10 + aChar - 'a';
        return true;
    }

    if( aChar >= 'A' && aChar <= 'F' )
    {
        aOut = 10 + aChar - 'A';
        return true;
    }

    return false;
}

bool parseHexByte( const std::string& aText, std::size_t aOffset, int& aOut )
{
    int hi = 0;
    int lo = 0;

    if( aOffset + 1 >= aText.size() || !parseHexNibble( aText[aOffset], hi )
        || !parseHexNibble( aText[aOffset + 1], lo ) )
    {
        return false;
    }

    aOut = ( hi << 4 ) | lo;
    return true;
}

COLOR4D parseColorValue( const Json& aValue, const COLOR4D& aFallback )
{
    if( aValue.is_string() )
    {
        const std::string text = aValue.get<std::string>();

        if( !text.empty() && text[0] == '#' && ( text.size() == 7 || text.size() == 9 ) )
        {
            int r = 0;
            int g = 0;
            int b = 0;
            int a = 255;

            if( parseHexByte( text, 1, r ) && parseHexByte( text, 3, g )
                && parseHexByte( text, 5, b )
                && ( text.size() == 7 || parseHexByte( text, 7, a ) ) )
            {
                return COLOR4D( r / 255.0, g / 255.0, b / 255.0, a / 255.0 );
            }
        }
    }
    else if( aValue.is_object() )
    {
        auto channel = [&]( const char* aKey, double aDefault ) -> double
        {
            double value = jsonNumber( aValue, aKey, aDefault );

            if( value > 1.0 && value <= 255.0 )
                value /= 255.0;

            return std::clamp( value, 0.0, 1.0 );
        };

        return COLOR4D( channel( "r", aFallback.r ), channel( "g", aFallback.g ),
                        channel( "b", aFallback.b ), channel( "a", aFallback.a ) );
    }

    return aFallback;
}

COLOR4D parseColor( const Json& aObject, const char* aKey, const COLOR4D& aFallback )
{
    if( aObject.is_object() && aObject.contains( aKey ) )
        return parseColorValue( aObject[aKey], aFallback );

    return aFallback;
}

const Json* sceneObject( const Json& aRequest )
{
    if( aRequest.is_object() && aRequest.contains( "scene" ) && aRequest["scene"].is_object() )
        return &aRequest["scene"];

    return &aRequest;
}

void readSegments( const Json& aScene, std::vector<SegmentItem>& aOut )
{
    if( !aScene.is_object() || !aScene.contains( "segments" ) || !aScene["segments"].is_array() )
        return;

    const Json& items = aScene["segments"];

    for( std::size_t i = 0; i < items.size() && aOut.size() < MAX_SCENE_ITEMS; ++i )
    {
        const Json& item = items[i];

        if( !item.is_object() )
            continue;

        SegmentItem segment;
        segment.name = item.value( "name", "segment-" + std::to_string( i ) );
        segment.x1 = jsonNumber( item, "x1", 0.0 );
        segment.y1 = jsonNumber( item, "y1", 0.0 );
        segment.x2 = jsonNumber( item, "x2", 0.0 );
        segment.y2 = jsonNumber( item, "y2", 0.0 );
        segment.width = std::max( 0.01, jsonNumber( item, "width", 1.2 ) );
        segment.color = parseColor( item, "color", segment.color );
        aOut.push_back( std::move( segment ) );
    }
}

void readRects( const Json& aScene, std::vector<RectItem>& aOut )
{
    if( !aScene.is_object() || !aScene.contains( "rects" ) || !aScene["rects"].is_array() )
        return;

    const Json& items = aScene["rects"];

    for( std::size_t i = 0; i < items.size() && aOut.size() < MAX_SCENE_ITEMS; ++i )
    {
        const Json& item = items[i];

        if( !item.is_object() )
            continue;

        RectItem rect;
        rect.name = item.value( "name", "rect-" + std::to_string( i ) );
        rect.x1 = jsonNumber( item, "x1", 0.0 );
        rect.y1 = jsonNumber( item, "y1", 0.0 );
        rect.x2 = jsonNumber( item, "x2", 0.0 );
        rect.y2 = jsonNumber( item, "y2", 0.0 );
        rect.width = std::max( 0.01, jsonNumber( item, "width", 1.0 ) );
        rect.filled = item.value( "filled", false );
        rect.color = parseColor( item, "color", rect.color );
        aOut.push_back( std::move( rect ) );
    }
}

void readCircles( const Json& aScene, std::vector<CircleItem>& aOut )
{
    if( !aScene.is_object() || !aScene.contains( "circles" ) || !aScene["circles"].is_array() )
        return;

    const Json& items = aScene["circles"];

    for( std::size_t i = 0; i < items.size() && aOut.size() < MAX_SCENE_ITEMS; ++i )
    {
        const Json& item = items[i];

        if( !item.is_object() )
            continue;

        CircleItem circle;
        circle.name = item.value( "name", "circle-" + std::to_string( i ) );
        circle.cx = jsonNumber( item, "cx", 0.0 );
        circle.cy = jsonNumber( item, "cy", 0.0 );
        circle.radius = std::max( 0.01, jsonNumber( item, "radius", 10.0 ) );
        circle.width = std::max( 0.01, jsonNumber( item, "width", 1.0 ) );
        circle.filled = item.value( "filled", false );
        circle.color = parseColor( item, "color", circle.color );
        aOut.push_back( std::move( circle ) );
    }
}

void readLabels( const Json& aScene, std::vector<LabelItem>& aOut )
{
    if( !aScene.is_object() || !aScene.contains( "labels" ) || !aScene["labels"].is_array() )
        return;

    const Json& items = aScene["labels"];

    for( std::size_t i = 0; i < items.size() && aOut.size() < MAX_SCENE_ITEMS; ++i )
    {
        const Json& item = items[i];

        if( !item.is_object() )
            continue;

        LabelItem label;
        label.text = item.value( "text", "" );
        label.x = jsonNumber( item, "x", 0.0 );
        label.y = jsonNumber( item, "y", 0.0 );
        label.size = std::max( 0.5, jsonNumber( item, "size", 8.0 ) );
        label.color = parseColor( item, "color", label.color );

        if( !label.text.empty() )
            aOut.push_back( std::move( label ) );
    }
}

void readHit( const Json& aRequest, bool& aHasHit, double& aX, double& aY )
{
    if( !aRequest.is_object() || !aRequest.contains( "hit" ) )
        return;

    const Json& hit = aRequest["hit"];

    if( hit.is_null() )
    {
        aHasHit = false;
        return;
    }

    if( hit.is_array() && hit.size() >= 2 && hit[0].is_number() && hit[1].is_number() )
    {
        const double x = hit[0].get<double>();
        const double y = hit[1].get<double>();

        if( finiteNumber( x ) && finiteNumber( y ) )
        {
            aHasHit = true;
            aX = x;
            aY = y;
        }
    }
    else if( hit.is_object() )
    {
        const double x = jsonNumber( hit, "x", std::numeric_limits<double>::quiet_NaN() );
        const double y = jsonNumber( hit, "y", std::numeric_limits<double>::quiet_NaN() );

        if( finiteNumber( x ) && finiteNumber( y ) )
        {
            aHasHit = true;
            aX = x;
            aY = y;
        }
    }
}
Json vecJson( const VECTOR2D& aPoint )
{
    return { { "x", aPoint.x }, { "y", aPoint.y } };
}

Json sizeJson( int aWidth, int aHeight )
{
    return { { "width", aWidth }, { "height", aHeight } };
}

Json colorJson( const COLOR4D& aColor )
{
    return { { "r", aColor.r }, { "g", aColor.g }, { "b", aColor.b }, { "a", aColor.a } };
}

Json segmentJson( const SegmentItem& aSegment )
{
    return { { "name", aSegment.name }, { "x1", aSegment.x1 }, { "y1", aSegment.y1 },
             { "x2", aSegment.x2 }, { "y2", aSegment.y2 }, { "width", aSegment.width },
             { "color", colorJson( aSegment.color ) } };
}

Json rectJson( const RectItem& aRect )
{
    return { { "name", aRect.name }, { "x1", aRect.x1 }, { "y1", aRect.y1 },
             { "x2", aRect.x2 }, { "y2", aRect.y2 }, { "width", aRect.width },
             { "filled", aRect.filled }, { "color", colorJson( aRect.color ) } };
}

Json circleJson( const CircleItem& aCircle )
{
    return { { "name", aCircle.name }, { "cx", aCircle.cx }, { "cy", aCircle.cy },
             { "radius", aCircle.radius }, { "width", aCircle.width },
             { "filled", aCircle.filled }, { "color", colorJson( aCircle.color ) } };
}

Json labelJson( const LabelItem& aLabel )
{
    return { { "text", aLabel.text }, { "x", aLabel.x }, { "y", aLabel.y },
             { "size", aLabel.size }, { "color", colorJson( aLabel.color ) } };
}

double worldScale( const GalState& aState )
{
    if( aState.m_gal )
    {
        const double scale = aState.m_gal->GetWorldScale();

        if( finiteNumber( scale ) && scale > 1e-12 )
            return scale;
    }

    return aState.zoom;
}

VECTOR2D lookAtPoint( const GalState& aState )
{
    if( aState.m_gal )
        return aState.m_gal->GetLookAtPoint();

    return aState.lookAt;
}

VECTOR2D worldToScreen( const GalState& aState, const VECTOR2D& aWorld )
{
    const double scale = worldScale( aState );
    const VECTOR2D lookAt = lookAtPoint( aState );

    return VECTOR2D( aState.width * 0.5 + scale * ( aWorld.x - lookAt.x ),
                     aState.height * 0.5 + scale * ( aWorld.y - lookAt.y ) );
}

VECTOR2D screenToWorld( const GalState& aState, double aX, double aY )
{
    const double scale = worldScale( aState );
    const VECTOR2D lookAt = lookAtPoint( aState );

    if( scale <= 1e-12 )
        return lookAt;

    return VECTOR2D( lookAt.x + ( aX - aState.width * 0.5 ) / scale,
                     lookAt.y + ( aY - aState.height * 0.5 ) / scale );
}

VECTOR2D segmentEndpoint( const SegmentItem& aSegment, int aEnd )
{
    return aEnd == 0 ? VECTOR2D( aSegment.x1, aSegment.y1 )
                     : VECTOR2D( aSegment.x2, aSegment.y2 );
}

EndpointRef findEndpoint( const GalState& aState, double aScreenX, double aScreenY, double aRadius )
{
    EndpointRef best;
    double bestDistance = aRadius;

    for( std::size_t i = 0; i < aState.segments.size(); ++i )
    {
        for( int end = 0; end < 2; ++end )
        {
            const VECTOR2D world = segmentEndpoint( aState.segments[i], end );
            const VECTOR2D screen = worldToScreen( aState, world );
            const double distance = std::hypot( screen.x - aScreenX, screen.y - aScreenY );

            if( distance <= bestDistance )
            {
                bestDistance = distance;
                best.segment = static_cast<int>( i );
                best.end = end;
                best.sx = screen.x;
                best.sy = screen.y;
            }
        }
    }

    return best;
}

Json endpointJson( const GalState& aState, const EndpointRef& aEndpoint )
{
    if( aEndpoint.segment < 0 || aEndpoint.segment >= static_cast<int>( aState.segments.size() ) )
        return nullptr;

    const SegmentItem& segment = aState.segments[aEndpoint.segment];
    const VECTOR2D world = segmentEndpoint( segment, aEndpoint.end );

    return { { "segment", aEndpoint.segment },
             { "end", aEndpoint.end },
             { "name", segment.name },
             { "screen", vecJson( VECTOR2D( aEndpoint.sx, aEndpoint.sy ) ) },
             { "world", vecJson( world ) } };
}

Json glInfoJson()
{
    const AeCompatGlInfo info = ae_compat_gl_info();

    return { { "vendor", info.vendor },
             { "renderer", info.renderer },
             { "version", info.version },
             { "backend", info.backend } };
}

Json readbackJson( const ReadbackStats& aStats )
{
    return { { "valid", aStats.valid },
             { "width", aStats.width },
             { "height", aStats.height },
             { "readBytes", aStats.readBytes },
             { "nonEmpty", aStats.nonEmpty },
             { "nonBackgroundPixels", aStats.nonBackgroundPixels },
             { "distinctColors", aStats.distinctColors },
             { "checksum", aStats.checksum },
             { "glError", aStats.glError } };
}

Json stateJson()
{
    const GalState& s = S();
    Json segments = Json::array();
    Json rects = Json::array();
    Json circles = Json::array();
    Json labels = Json::array();

    for( const SegmentItem& item : s.segments )
        segments.push_back( segmentJson( item ) );

    for( const RectItem& item : s.rects )
        rects.push_back( rectJson( item ) );

    for( const CircleItem& item : s.circles )
        circles.push_back( circleJson( item ) );

    for( const LabelItem& item : s.labels )
        labels.push_back( labelJson( item ) );

    const VECTOR2D lookAt = lookAtPoint( s );
    const double scale = worldScale( s );

    Json result = {
        { "initialized", s.initialized },
        { "renderer", "KIGFX::OPENGL_GAL" },
        { "requestedBackend", "WebGL2" },
        { "gl", glInfoJson() },
        { "width", s.width },
        { "height", s.height },
        { "dpr", s.dpr },
        { "zoom", s.m_gal ? s.m_gal->GetZoomFactor() : s.zoom },
        { "worldScale", scale },
        { "lookAt", vecJson( lookAt ) },
        { "screenCenter", vecJson( VECTOR2D( s.width * 0.5, s.height * 0.5 ) ) },
        { "background", colorJson( s.background ) },
        { "frameCount", s.frameCount },
        { "glError", s.glError },
        { "lastRenderError", s.lastRenderError },
        { "pointer", { { "x", s.pointerX }, { "y", s.pointerY }, { "inside", s.pointerInside },
                       { "captured", s.pointerCaptured } } },
        { "hover", endpointJson( s, s.hover ) },
        { "drag", s.dragging && s.dragSegment >= 0
                          ? Json( { { "segment", s.dragSegment }, { "end", s.dragEnd },
                                    { "name", s.segments[s.dragSegment].name } } )
                          : Json( nullptr ) },
        { "panning", s.panning },
        { "lastInput", s.lastInput },
        { "counters", { { "frames", s.frameCount }, { "inputEvents", s.inputEvents },
                        { "dragMoves", s.dragMoves }, { "panMoves", s.panMoves },
                        { "wheelEvents", s.wheelEvents }, { "commits", s.commits } } },
        { "sceneCounts", { { "segments", s.segments.size() }, { "rects", s.rects.size() },
                           { "circles", s.circles.size() }, { "labels", s.labels.size() } } },
        { "segments", std::move( segments ) },
        { "rects", std::move( rects ) },
        { "circles", std::move( circles ) },
        { "labels", std::move( labels ) },
        { "hit", s.hasHit ? Json( { { "x", s.hitX }, { "y", s.hitY } } ) : Json( nullptr ) },
        { "lastReadback", readbackJson( s.lastReadback ) },
    };

    return result;
}

int drainGlErrors()
{
    int first = GL_NO_ERROR;

    for( int i = 0; i < 32; ++i )
    {
        const GLenum error = glGetError();

        if( error == GL_NO_ERROR )
            break;

        if( first == GL_NO_ERROR )
            first = static_cast<int>( error );
    }

    return first;
}

void drawGrid( GalState& aState )
{
    if( !aState.showGrid )
        return;

    const double scale = worldScale( aState );
    const VECTOR2D lookAt = lookAtPoint( aState );

    if( scale <= 1e-12 )
        return;

    const double halfWidth = aState.width * 0.5 / scale;
    const double halfHeight = aState.height * 0.5 / scale;
    const double xMin = lookAt.x - halfWidth;
    const double xMax = lookAt.x + halfWidth;
    const double yMin = lookAt.y - halfHeight;
    const double yMax = lookAt.y + halfHeight;

    double step = std::max( 0.1, aState.gridStep );

    while( ( xMax - xMin ) / step + ( yMax - yMin ) / step > 140.0 )
        step *= 2.0;

    aState.m_gal->SetIsFill( true );
    aState.m_gal->SetIsStroke( false );
    aState.m_gal->SetFillColor( aState.gridColor );

    const double lineWidth = std::max( 1.0 / scale, 0.0001 );
    const double startX = std::floor( xMin / step ) * step;
    const double startY = std::floor( yMin / step ) * step;
    int guard = 0;

    for( double x = startX; x <= xMax && guard < 256; x += step, ++guard )
        aState.m_gal->DrawSegment( VECTOR2D( x, yMin ), VECTOR2D( x, yMax ), lineWidth );

    guard = 0;

    for( double y = startY; y <= yMax && guard < 256; y += step, ++guard )
        aState.m_gal->DrawSegment( VECTOR2D( xMin, y ), VECTOR2D( xMax, y ), lineWidth );
}

void drawPrimitives( GalState& aState )
{
    const double scale = worldScale( aState );
    drawGrid( aState );

    for( const RectItem& rect : aState.rects )
    {
        if( rect.filled )
        {
            aState.m_gal->SetIsFill( true );
            aState.m_gal->SetIsStroke( false );
            aState.m_gal->SetFillColor( rect.color );
            aState.m_gal->DrawRectangle( VECTOR2D( rect.x1, rect.y1 ),
                                         VECTOR2D( rect.x2, rect.y2 ) );
        }

        if( rect.width > 0.0 )
        {
            aState.m_gal->SetIsFill( false );
            aState.m_gal->SetIsStroke( true );
            aState.m_gal->SetStrokeColor( rect.color );
            aState.m_gal->SetLineWidth( static_cast<float>( rect.width ) );
            aState.m_gal->DrawRectangle( VECTOR2D( rect.x1, rect.y1 ),
                                         VECTOR2D( rect.x2, rect.y2 ) );
        }
    }

    for( const CircleItem& circle : aState.circles )
    {
        if( circle.filled )
        {
            aState.m_gal->SetIsFill( true );
            aState.m_gal->SetIsStroke( false );
            aState.m_gal->SetFillColor( circle.color );
            aState.m_gal->DrawCircle( VECTOR2D( circle.cx, circle.cy ), circle.radius );
        }

        if( circle.width > 0.0 )
        {
            aState.m_gal->SetIsFill( false );
            aState.m_gal->SetIsStroke( true );
            aState.m_gal->SetStrokeColor( circle.color );
            aState.m_gal->SetLineWidth( static_cast<float>( circle.width ) );
            aState.m_gal->DrawCircle( VECTOR2D( circle.cx, circle.cy ), circle.radius );
        }
    }

    for( std::size_t i = 0; i < aState.segments.size(); ++i )
    {
        const SegmentItem& segment = aState.segments[i];
        const bool highlighted = ( aState.dragging && static_cast<int>( i ) == aState.dragSegment )
                                 || ( aState.hover.segment >= 0
                                      && static_cast<int>( i ) == aState.hover.segment );
        const COLOR4D color = highlighted ? COLOR4D( 1.0, 0.82, 0.40, 1.0 ) : segment.color;

        aState.m_gal->SetIsFill( true );
        aState.m_gal->SetIsStroke( false );
        aState.m_gal->SetFillColor( color );
        aState.m_gal->DrawSegment( VECTOR2D( segment.x1, segment.y1 ),
                                   VECTOR2D( segment.x2, segment.y2 ), segment.width );
    }

    const double handleRadius = 4.5 / std::max( scale, 1e-9 );

    for( std::size_t i = 0; i < aState.segments.size(); ++i )
    {
        for( int end = 0; end < 2; ++end )
        {
            const bool active = ( aState.dragging && static_cast<int>( i ) == aState.dragSegment
                                  && end == aState.dragEnd )
                                || ( aState.hover.segment == static_cast<int>( i )
                                     && aState.hover.end == end );
            aState.m_gal->SetIsFill( true );
            aState.m_gal->SetIsStroke( false );
            aState.m_gal->SetFillColor( active ? COLOR4D( 1.0, 0.94, 0.66, 1.0 )
                                               : COLOR4D( 0.70, 0.93, 1.0, 1.0 ) );
            aState.m_gal->DrawCircle( segmentEndpoint( aState.segments[i], end ),
                                      handleRadius * ( active ? 1.35 : 1.0 ) );
        }
    }

    if( aState.hasHit )
    {
        const VECTOR2D hit( aState.hitX, aState.hitY );
        const COLOR4D hitColor( 1.0, 0.36, 0.45, 1.0 );
        aState.m_gal->SetIsFill( false );
        aState.m_gal->SetIsStroke( true );
        aState.m_gal->SetStrokeColor( hitColor );
        aState.m_gal->SetLineWidth( static_cast<float>( std::max( 1.5 / scale, 0.001 ) ) );
        aState.m_gal->DrawCircle( hit, 7.0 / std::max( scale, 1e-9 ) );
        aState.m_gal->DrawSegment( VECTOR2D( hit.x - 10.0 / scale, hit.y ),
                                   VECTOR2D( hit.x + 10.0 / scale, hit.y ), 1.2 / scale );
        aState.m_gal->DrawSegment( VECTOR2D( hit.x, hit.y - 10.0 / scale ),
                                   VECTOR2D( hit.x, hit.y + 10.0 / scale ), 1.2 / scale );
    }

    for( const LabelItem& label : aState.labels )
    {
        aState.m_gal->SetIsFill( false );
        aState.m_gal->SetIsStroke( true );
        aState.m_gal->SetStrokeColor( label.color );
        aState.m_gal->SetHorizontalJustify( GR_TEXT_H_ALIGN_LEFT );
        aState.m_gal->SetVerticalJustify( GR_TEXT_V_ALIGN_CENTER );
        aState.m_gal->SetGlyphSize( VECTOR2I( static_cast<int>( std::lround( label.size ) ),
                                             static_cast<int>( std::lround( label.size ) ) ) );
        aState.m_gal->BitmapText( wxString( label.text ),
                                  VECTOR2I( static_cast<int>( std::lround( label.x ) ),
                                            static_cast<int>( std::lround( label.y ) ) ),
                                  EDA_ANGLE() );
    }
}

bool renderFrame()
{
    GalState& s = S();

    if( !s.m_gal )
        return false;

    try
    {
        KIGFX::GAL_CONTEXT_LOCKER locker( s.m_gal.get() );
        s.m_gal->BeginDrawing();
        // Match KiCad's draw_panel_gal loop: the OpenGL backend composites
        // its offscreen buffer additively onto the default framebuffer, so
        // the default framebuffer must be cleared every frame before drawing.
        s.m_gal->ClearScreen();
        s.m_gal->SetTarget( KIGFX::TARGET_NONCACHED );
        s.m_gal->SetClearColor( s.background );
        s.m_gal->ClearTarget( KIGFX::TARGET_NONCACHED );
        drawPrimitives( s );
        s.m_gal->EndDrawing();

        s.zoom = s.m_gal->GetZoomFactor();
        s.lookAt = s.m_gal->GetLookAtPoint();
        s.glError = drainGlErrors();
        ++s.frameCount;
        s.lastRenderError.clear();
        return true;
    }
    catch( const std::exception& aError )
    {
        s.glError = drainGlErrors();
        s.lastRenderError = aError.what();
        return false;
    }
    catch( ... )
    {
        s.glError = drainGlErrors();
        s.lastRenderError = "unknown GAL render error";
        return false;
    }
}

ReadbackStats readFramebuffer()
{
    GalState& s = S();
    ReadbackStats stats;

    if( !s.m_gal || !s.initialized || s.width <= 0 || s.height <= 0 )
        return stats;

    try
    {
        KIGFX::GAL_CONTEXT_LOCKER locker( s.m_gal.get() );
        drainGlErrors();

        glBindFramebuffer( GL_FRAMEBUFFER, 0 );
        glFinish();

        const std::size_t pixelCount = static_cast<std::size_t>( s.width )
                                     * static_cast<std::size_t>( s.height );
        std::vector<std::uint8_t> pixels( pixelCount * 4, 0 );

        glPixelStorei( GL_PACK_ALIGNMENT, 1 );
        glReadPixels( 0, 0, s.width, s.height, GL_RGBA, GL_UNSIGNED_BYTE, pixels.data() );
        stats.glError = drainGlErrors();

        stats.width = s.width;
        stats.height = s.height;
        stats.readBytes = pixels.size();
        stats.valid = stats.glError == GL_NO_ERROR;

        const int bgR = std::clamp( static_cast<int>( std::lround( s.background.r * 255.0 ) ), 0, 255 );
        const int bgG = std::clamp( static_cast<int>( std::lround( s.background.g * 255.0 ) ), 0, 255 );
        const int bgB = std::clamp( static_cast<int>( std::lround( s.background.b * 255.0 ) ), 0, 255 );

        std::unordered_set<std::uint32_t> distinct;
        std::uint32_t checksum = 2166136261u;

        for( std::size_t i = 0; i + 3 < pixels.size(); i += 4 )
        {
            const std::uint8_t r = pixels[i];
            const std::uint8_t g = pixels[i + 1];
            const std::uint8_t b = pixels[i + 2];
            const std::uint8_t a = pixels[i + 3];

            if( r != 0 || g != 0 || b != 0 || a != 0 )
                stats.nonEmpty = true;

            if( std::abs( static_cast<int>( r ) - bgR ) > 3
                || std::abs( static_cast<int>( g ) - bgG ) > 3
                || std::abs( static_cast<int>( b ) - bgB ) > 3 )
            {
                ++stats.nonBackgroundPixels;
            }

            if( distinct.size() < 4096 )
                distinct.insert( ( static_cast<std::uint32_t>( r ) << 16 )
                               | ( static_cast<std::uint32_t>( g ) << 8 )
                               | static_cast<std::uint32_t>( b ) );

            for( std::size_t k = 0; k < 4; ++k )
            {
                checksum ^= pixels[i + k];
                checksum *= 16777619u;
            }
        }

        stats.distinctColors = distinct.size();
        stats.checksum = checksum;
    }
    catch( const std::exception& aError )
    {
        stats.glError = -1;
        S().lastRenderError = std::string( "readback failed: " ) + aError.what();
    }

    S().lastReadback = stats;
    return stats;
}

void destroyGal()
{
    GalState& s = S();
    s.initialized = false;
    s.hover = EndpointRef();
    s.dragging = false;
    s.panning = false;
    s.pointerCaptured = false;

    if( s.m_gal )
        s.m_gal.reset();

    if( s.m_host )
        s.m_host.reset();
}
Json countersJson( const GalState& aState )
{
    return { { "frames", aState.frameCount },
             { "inputEvents", aState.inputEvents },
             { "dragMoves", aState.dragMoves },
             { "panMoves", aState.panMoves },
             { "wheelEvents", aState.wheelEvents },
             { "commits", aState.commits } };
}

Json briefState()
{
    const GalState& s = S();

    return { { "initialized", s.initialized },
             { "width", s.width },
             { "height", s.height },
             { "zoom", s.m_gal ? s.m_gal->GetZoomFactor() : s.zoom },
             { "worldScale", worldScale( s ) },
             { "lookAt", vecJson( lookAtPoint( s ) ) },
             { "frameCount", s.frameCount },
             { "glError", s.glError },
             { "lastInput", s.lastInput },
             { "dragging", s.dragging },
             { "panning", s.panning },
             { "counters", countersJson( s ) } };
}

Json okResult( const Json& aRequest )
{
    return aRequest.is_object() && aRequest.value( "brief", false ) ? briefState() : stateJson();
}

std::string errorEnvelopeText( const Json& aId, const Json& aCmd, const char* aCode,
                               const std::string& aMessage )
{
    Json response = { { "id", aId }, { "ok", false },
                      { "error", { { "code", aCode }, { "message", aMessage } } } };

    if( !aCmd.is_null() )
        response["cmd"] = aCmd;

    return response.dump();
}

std::string successEnvelopeText( const Json& aId, const Json& aCmd, Json aResult )
{
    return Json( { { "id", aId }, { "cmd", aCmd }, { "ok", true },
                   { "result", std::move( aResult ) } } ).dump();
}

std::string requireGal( const Json& aId, const Json& aCmd )
{
    const GalState& s = S();

    if( s.initialized && s.m_gal )
        return {};

    return errorEnvelopeText( aId, aCmd, "gal_not_initialized",
                              "call gal.init before " + aCmd.get<std::string>() );
}

bool validDimensions( int aWidth, int aHeight )
{
    return aWidth >= MIN_DIMENSION && aWidth <= MAX_DIMENSION
        && aHeight >= MIN_DIMENSION && aHeight <= MAX_DIMENSION;
}

void loadScene( GalState& aState, const Json& aRequest )
{
    const Json& scene = *sceneObject( aRequest );

    aState.segments.clear();
    aState.rects.clear();
    aState.circles.clear();
    aState.labels.clear();

    readSegments( scene, aState.segments );
    readRects( scene, aState.rects );
    readCircles( scene, aState.circles );
    readLabels( scene, aState.labels );

    aState.hover = EndpointRef();

    if( !aState.dragging )
    {
        aState.dragSegment = -1;
        aState.dragEnd = -1;
    }
}

void readCamera( const Json& aRequest, double& aZoom, double& aLookAtX, double& aLookAtY )
{
    aZoom = jsonNumber( aRequest, "zoom", aZoom );
    aLookAtX = jsonNumber( aRequest, "lookAtX", aLookAtX );
    aLookAtY = jsonNumber( aRequest, "lookAtY", aLookAtY );

    if( aRequest.is_object() && aRequest.contains( "lookAt" ) && aRequest["lookAt"].is_object() )
    {
        aLookAtX = jsonNumber( aRequest["lookAt"], "x", aLookAtX );
        aLookAtY = jsonNumber( aRequest["lookAt"], "y", aLookAtY );
    }
}

std::string handleInit( const Json& aId, const Json& aCmd, const Json& aRequest )
{
    GalState& s = S();
    int width = 0;
    int height = 0;

    if( !requiredInt( aRequest, "width", width ) || !requiredInt( aRequest, "height", height )
        || !validDimensions( width, height ) )
    {
        return errorEnvelopeText( aId, aCmd, "invalid_field",
                                  "gal.init requires integer width/height in [2, 8192]" );
    }

    const double dpr = std::clamp( jsonNumber( aRequest, "dpr", 1.0 ), 0.25, 4.0 );
    const double fitZoom = std::max( MIN_ZOOM, std::min( width / 190.0, height / 150.0 ) * 0.92 );
    double zoom = std::clamp( jsonNumber( aRequest, "zoom", fitZoom ), MIN_ZOOM, MAX_ZOOM );
    double lookAtX = 90.0;
    double lookAtY = 70.0;
    readCamera( aRequest, zoom, lookAtX, lookAtY );

    s.width = width;
    s.height = height;
    s.dpr = dpr;
    s.zoom = std::clamp( zoom, MIN_ZOOM, MAX_ZOOM );
    s.lookAt = VECTOR2D( lookAtX, lookAtY );
    s.background = parseColor( aRequest, "background", s.background );
    s.gridStep = std::max( 0.1, jsonNumber( aRequest, "gridStep", 10.0 ) );

    if( aRequest.is_object() && aRequest.contains( "showGrid" ) && aRequest["showGrid"].is_boolean() )
        s.showGrid = aRequest["showGrid"].get<bool>();

    loadScene( s, aRequest );
    readHit( aRequest, s.hasHit, s.hitX, s.hitY );

    try
    {
        if( !s.m_gal )
        {
            if( !s.m_host )
                s.m_host = std::make_unique<wxWindow>();

            s.m_host->SetSize( width, height );
            s.m_host->Show( true );

            s.m_displayOptions.antialiasing_mode = KIGFX::GAL_ANTIALIASING_MODE::AA_NONE;
            s.m_gal = std::make_unique<KIGFX::OPENGL_GAL>( s.m_vcSettings, s.m_displayOptions,
                                                           s.m_host.get() );
            s.m_gal->SetScreenDPI( CANVAS_DPI );
            s.m_gal->SetWorldUnitLength( WORLD_UNIT_LENGTH );
            s.m_gal->Show( true );
        }

        s.m_gal->ResizeScreen( width, height );
        s.m_gal->SetZoomFactor( s.zoom );
        s.m_gal->SetLookAtPoint( s.lookAt );

        s.initialized = true;
        s.lastInitError.clear();
    }
    catch( const std::exception& aError )
    {
        s.initialized = false;
        s.lastInitError = aError.what();
        s.m_gal.reset();
        s.m_host.reset();
        return errorEnvelopeText( aId, aCmd, "gal_init_failed", s.lastInitError );
    }

    renderFrame();
    return successEnvelopeText( aId, aCmd, stateJson() );
}

std::string handleResize( const Json& aId, const Json& aCmd, const Json& aRequest )
{
    std::string missing = requireGal( aId, aCmd );

    if( !missing.empty() )
        return missing;

    int width = 0;
    int height = 0;

    if( !requiredInt( aRequest, "width", width ) || !requiredInt( aRequest, "height", height )
        || !validDimensions( width, height ) )
    {
        return errorEnvelopeText( aId, aCmd, "invalid_field",
                                  "gal.resize requires integer width/height in [2, 8192]" );
    }

    GalState& s = S();
    s.width = width;
    s.height = height;
    s.dpr = std::clamp( jsonNumber( aRequest, "dpr", s.dpr ), 0.25, 4.0 );

    double zoom = s.m_gal->GetZoomFactor();
    double lookAtX = s.m_gal->GetLookAtPoint().x;
    double lookAtY = s.m_gal->GetLookAtPoint().y;
    readCamera( aRequest, zoom, lookAtX, lookAtY );

    try
    {
        s.m_host->SetSize( width, height );
        s.m_gal->ResizeScreen( width, height );
        s.m_gal->SetZoomFactor( std::clamp( zoom, MIN_ZOOM, MAX_ZOOM ) );
        s.m_gal->SetLookAtPoint( VECTOR2D( lookAtX, lookAtY ) );
    }
    catch( const std::exception& aError )
    {
        return errorEnvelopeText( aId, aCmd, "gal_error", aError.what() );
    }

    renderFrame();
    return successEnvelopeText( aId, aCmd, stateJson() );
}

std::string handleSetScene( const Json& aId, const Json& aCmd, const Json& aRequest )
{
    std::string missing = requireGal( aId, aCmd );

    if( !missing.empty() )
        return missing;

    GalState& s = S();
    loadScene( s, aRequest );
    readHit( aRequest, s.hasHit, s.hitX, s.hitY );
    renderFrame();
    return successEnvelopeText( aId, aCmd, okResult( aRequest ) );
}
std::string handleInput( const Json& aId, const Json& aCmd, const Json& aRequest )
{
    std::string missing = requireGal( aId, aCmd );

    if( !missing.empty() )
        return missing;

    GalState& s = S();
    const std::string type = aRequest.is_object() && aRequest.contains( "type" )
                                     && aRequest["type"].is_string()
                             ? aRequest["type"].get<std::string>()
                             : std::string();

    double x = 0.0;
    double y = 0.0;

    if( !requiredNumber( aRequest, "x", x ) || !requiredNumber( aRequest, "y", y ) )
        return errorEnvelopeText( aId, aCmd, "invalid_field", "gal.input requires numeric x/y" );

    const int button = static_cast<int>( std::lround( jsonNumber( aRequest, "button", 0.0 ) ) );

    if( type == "pointerdown" )
    {
        s.pointerX = x;
        s.pointerY = y;
        s.pointerInside = true;
        s.pointerCaptured = true;
        ++s.inputEvents;
        s.lastInput = "pointerdown";

        if( button == 0 )
        {
            const EndpointRef hit = findEndpoint( s, x, y, 18.0 );

            s.panning = false;

            if( hit.segment >= 0 )
            {
                s.hover = hit;
                s.dragging = true;
                s.dragSegment = hit.segment;
                s.dragEnd = hit.end;
            }
            else
            {
                s.dragging = false;
                s.dragSegment = -1;
                s.dragEnd = -1;
            }
        }
        else
        {
            s.dragging = false;
            s.dragSegment = -1;
            s.dragEnd = -1;
            s.panning = true;
            s.panStartX = x;
            s.panStartY = y;
            s.panStartLookAt = lookAtPoint( s );
        }

        renderFrame();

        Json result = okResult( aRequest );
        result["committed"] = false;
        return successEnvelopeText( aId, aCmd, std::move( result ) );
    }

    if( type == "pointermove" )
    {
        s.pointerX = x;
        s.pointerY = y;
        s.pointerInside = true;
        ++s.inputEvents;
        s.lastInput = "pointermove";
        bool needsRender = false;

        if( s.dragging && s.dragSegment >= 0
            && s.dragSegment < static_cast<int>( s.segments.size() ) )
        {
            const VECTOR2D world = screenToWorld( s, x, y );
            // Snap to integer world units so the committed geometry is stable
            // and the React-side SEG math receives exact integer endpoints.
            const double snappedX = std::round( world.x );
            const double snappedY = std::round( world.y );
            SegmentItem& segment = s.segments[s.dragSegment];

            if( s.dragEnd == 0 )
            {
                segment.x1 = snappedX;
                segment.y1 = snappedY;
            }
            else
            {
                segment.x2 = snappedX;
                segment.y2 = snappedY;
            }

            ++s.dragMoves;
            needsRender = true;
        }
        else if( s.panning )
        {
            const double scale = worldScale( s );

            if( scale > 1e-12 )
            {
                const VECTOR2D newLookAt( s.panStartLookAt.x - ( x - s.panStartX ) / scale,
                                          s.panStartLookAt.y - ( y - s.panStartY ) / scale );
                s.lookAt = newLookAt;
                s.m_gal->SetLookAtPoint( newLookAt );
                ++s.panMoves;
                needsRender = true;
            }
        }
        else
        {
            const EndpointRef hover = findEndpoint( s, x, y, 16.0 );

            if( hover.segment != s.hover.segment || hover.end != s.hover.end )
            {
                s.hover = hover;
                needsRender = true;
            }
        }

        if( needsRender )
            renderFrame();

        Json result = okResult( aRequest );
        result["committed"] = false;
        return successEnvelopeText( aId, aCmd, std::move( result ) );
    }

    if( type == "pointerup" || type == "pointercancel" )
    {
        s.pointerX = x;
        s.pointerY = y;
        s.pointerCaptured = false;
        ++s.inputEvents;
        s.lastInput = type;

        const bool wasDragging = s.dragging;
        const bool wasPanning = s.panning;
        bool committed = false;

        if( wasDragging && s.dragSegment >= 0
            && s.dragSegment < static_cast<int>( s.segments.size() ) )
        {
            const VECTOR2D world = screenToWorld( s, x, y );
            const double snappedX = std::round( world.x );
            const double snappedY = std::round( world.y );
            SegmentItem& segment = s.segments[s.dragSegment];

            if( s.dragEnd == 0 )
            {
                segment.x1 = snappedX;
                segment.y1 = snappedY;
            }
            else
            {
                segment.x2 = snappedX;
                segment.y2 = snappedY;
            }

            ++s.commits;
            committed = true;
        }

        s.dragging = false;
        s.dragSegment = -1;
        s.dragEnd = -1;
        s.panning = false;

        if( !wasDragging )
            s.hover = findEndpoint( s, x, y, 16.0 );

        renderFrame();

        Json result = okResult( aRequest );
        result["committed"] = committed;
        result["wasDragging"] = wasDragging;
        result["wasPanning"] = wasPanning;
        return successEnvelopeText( aId, aCmd, std::move( result ) );
    }

    if( type == "pointerleave" )
    {
        s.pointerInside = false;
        s.lastInput = "pointerleave";

        if( !s.dragging && !s.panning && s.hover.segment >= 0 )
        {
            s.hover = EndpointRef();
            renderFrame();
        }

        Json result = okResult( aRequest );
        result["committed"] = false;
        return successEnvelopeText( aId, aCmd, std::move( result ) );
    }

    return errorEnvelopeText( aId, aCmd, "invalid_field", "unknown pointer event type: " + type );
}

std::string handleWheel( const Json& aId, const Json& aCmd, const Json& aRequest )
{
    std::string missing = requireGal( aId, aCmd );

    if( !missing.empty() )
        return missing;

    double x = 0.0;
    double y = 0.0;

    if( !requiredNumber( aRequest, "x", x ) || !requiredNumber( aRequest, "y", y ) )
        return errorEnvelopeText( aId, aCmd, "invalid_field", "gal.wheel requires numeric x/y" );

    GalState& s = S();
    const double deltaY = jsonNumber( aRequest, "deltaY", 0.0 );
    double factor = aRequest.is_object() && aRequest.contains( "factor" )
                            ? jsonNumber( aRequest, "factor", 1.0 )
                            : std::exp( -deltaY * 0.0015 );
    factor = std::clamp( factor, 0.5, 2.0 );
    const VECTOR2D anchor = screenToWorld( s, x, y );
    const double oldZoom = s.m_gal->GetZoomFactor();
    const double newZoom = std::clamp( oldZoom * factor, MIN_ZOOM, MAX_ZOOM );

    if( newZoom != oldZoom )
    {
        const VECTOR2D newLookAt( anchor.x - ( x - s.width * 0.5 ) / newZoom,
                                  anchor.y - ( y - s.height * 0.5 ) / newZoom );
        s.m_gal->SetZoomFactor( newZoom );
        s.m_gal->SetLookAtPoint( newLookAt );
        s.zoom = newZoom;
        s.lookAt = newLookAt;
        ++s.wheelEvents;
        s.lastInput = "wheel";
        s.pointerX = x;
        s.pointerY = y;
        renderFrame();
    }

    Json result = okResult( aRequest );
    result["anchor"] = vecJson( anchor );
    result["factor"] = factor;
    return successEnvelopeText( aId, aCmd, std::move( result ) );
}

std::string handleState( const Json& aId, const Json& aCmd )
{
    return successEnvelopeText( aId, aCmd, stateJson() );
}

std::string handleReadback( const Json& aId, const Json& aCmd )
{
    std::string missing = requireGal( aId, aCmd );

    if( !missing.empty() )
        return missing;

    const ReadbackStats stats = readFramebuffer();
    return successEnvelopeText( aId, aCmd, readbackJson( stats ) );
}
} // namespace

bool isGalCommand( const std::string& aCommand )
{
    return aCommand.rfind( "gal.", 0 ) == 0;
}

std::string handleGalCommand( const nlohmann::json& aRequest )
{
    if( !aRequest.is_object() )
    {
        return errorEnvelopeText( nullptr, nullptr, "invalid_request",
                                  "gal command request must be a JSON object" );
    }

    Json id = nullptr;
    Json cmd = nullptr;

    if( aRequest.contains( "id" ) && ( aRequest["id"].is_string() || aRequest["id"].is_number() ) )
        id = aRequest["id"];

    if( aRequest.contains( "cmd" ) && aRequest["cmd"].is_string() )
        cmd = aRequest["cmd"];

    if( id.is_null() )
        return errorEnvelopeText( nullptr, cmd, "invalid_request",
                                  "gal command request must include a string or numeric id" );

    if( cmd.is_null() )
        return errorEnvelopeText( id, nullptr, "invalid_request",
                                  "gal command request must include a string cmd" );

    const std::string command = cmd.get<std::string>();

    try
    {
        if( command == "gal.init" )
            return handleInit( id, cmd, aRequest );

        if( command == "gal.resize" )
            return handleResize( id, cmd, aRequest );

        if( command == "gal.setScene" )
            return handleSetScene( id, cmd, aRequest );

        if( command == "gal.input" )
            return handleInput( id, cmd, aRequest );

        if( command == "gal.wheel" )
            return handleWheel( id, cmd, aRequest );

        if( command == "gal.state" )
            return handleState( id, cmd );

        if( command == "gal.readback" )
            return handleReadback( id, cmd );

        return errorEnvelopeText( id, cmd, "unknown_command",
                                  "unknown gal command: " + command );
    }
    catch( const std::exception& aError )
    {
        return errorEnvelopeText( id, cmd, "gal_error", aError.what() );
    }
    catch( ... )
    {
        return errorEnvelopeText( id, cmd, "gal_error", "unknown gal error" );
    }
}
} // namespace autoeda
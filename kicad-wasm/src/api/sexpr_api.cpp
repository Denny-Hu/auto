// kicad-wasm / M0: KiCad 10.0.5 libs/sexpr S-expression C ABI for JS
//
// Plain C ABI over JSON strings; the Worker owns the JS command bus.
// Inputs are UTF-8 (kicad_sch / kicad_pcb / kicad_sym / kicad_mod text).
// Every const char* result is owned by this module and valid until the next call.

#include <emscripten/emscripten.h>

#include <sexpr/sexpr.h>
#include <sexpr/sexpr_parser.h>

#include <cstdint>
#include <cstdio>
#include <memory>
#include <string>
#include <vector>

namespace
{
struct Doc
{
    std::unique_ptr<SEXPR::SEXPR> root;
};

std::vector<Doc> g_docs;     // handle is 1-based; 0 means failure
std::string      g_error;
std::string      g_scratch;

std::string jsonEscape( const std::string& aText )
{
    std::string out;
    out.reserve( aText.size() + 8 );

    for( unsigned char c : aText )
    {
        switch( c )
        {
        case '"':  out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if( c < 0x20 )
            {
                char buf[8];
                std::snprintf( buf, sizeof( buf ), "\\u%04x", static_cast<unsigned>( c ) );
                out += buf;
            }
            else
            {
                out += static_cast<char>( c );
            }
        }
    }

    return out;
}

struct Counts
{
    int nodes = 0;
    int lists = 0;
    int symbols = 0;
    int strings = 0;
    int integers = 0;
    int doubles = 0;
    int maxDepth = 0;
};

void walk( const SEXPR::SEXPR* aNode, int aDepth, Counts& aCounts )
{
    if( !aNode )
        return;

    ++aCounts.nodes;

    if( aDepth > aCounts.maxDepth )
        aCounts.maxDepth = aDepth;

    if( aNode->IsList() )
    {
        ++aCounts.lists;

        const SEXPR::SEXPR_VECTOR* children = aNode->GetChildren();

        for( const SEXPR::SEXPR* child : *children )
            walk( child, aDepth + 1, aCounts );
    }
    else if( aNode->IsSymbol() )
        ++aCounts.symbols;
    else if( aNode->IsString() )
        ++aCounts.strings;
    else if( aNode->IsInteger() )
        ++aCounts.integers;
    else if( aNode->IsDouble() )
        ++aCounts.doubles;
}

const SEXPR::SEXPR* docRoot( int aHandle )
{
    if( aHandle <= 0 || static_cast<size_t>( aHandle ) > g_docs.size() )
        return nullptr;

    return g_docs[static_cast<size_t>( aHandle ) - 1].root.get();
}

} // namespace

extern "C"
{

EMSCRIPTEN_KEEPALIVE const char* kw_wasm_version()
{
    g_scratch = "kicad-wasm 0.1.0 / M0 sexpr (KiCad 10.0.5 libs/sexpr, Emscripten 7.0.5)";
    return g_scratch.c_str();
}

// Parse an S-expression; returns a 1-based handle, or 0 with kw_sexpr_last_error().
EMSCRIPTEN_KEEPALIVE int kw_sexpr_parse( const char* aText )
{
    g_error.clear();

    if( !aText )
    {
        g_error = "null input";
        return 0;
    }

    try
    {
        SEXPR::PARSER parser;
        std::unique_ptr<SEXPR::SEXPR> root = parser.Parse( std::string( aText ) );

        if( !root )
        {
            g_error = "parser returned no tree";
            return 0;
        }

        g_docs.push_back( Doc{ std::move( root ) } );
        return static_cast<int>( g_docs.size() );
    }
    catch( const std::exception& e )
    {
        g_error = e.what();
        return 0;
    }
}

// Return tree statistics as JSON; invalid/released handles return {"ok":false,...}.
EMSCRIPTEN_KEEPALIVE const char* kw_sexpr_stats_json( int aHandle )
{
    const SEXPR::SEXPR* root = docRoot( aHandle );

    if( !root )
    {
        g_scratch = "{\"ok\":false,\"error\":\"invalid or released handle\"}";
        return g_scratch.c_str();
    }

    Counts counts;
    walk( root, 0, counts );

    std::string rootToken;

    if( root->IsList() && root->GetNumberOfChildren() > 0 )
    {
        const SEXPR::SEXPR* first = root->GetChild( 0 );

        if( first && first->IsSymbol() )
            rootToken = first->GetSymbol();
    }

    std::string json;
    json.reserve( 256 );
    json += "{\"ok\":true";
    json += ",\"root\":\"" + jsonEscape( rootToken ) + "\"";
    json += ",\"nodes\":" + std::to_string( counts.nodes );
    json += ",\"lists\":" + std::to_string( counts.lists );
    json += ",\"symbols\":" + std::to_string( counts.symbols );
    json += ",\"strings\":" + std::to_string( counts.strings );
    json += ",\"integers\":" + std::to_string( counts.integers );
    json += ",\"doubles\":" + std::to_string( counts.doubles );
    json += ",\"maxDepth\":" + std::to_string( counts.maxDepth );
    json += "}";

    g_scratch = std::move( json );
    return g_scratch.c_str();
}

// Format the tree with KiCad own SEXPR::AsString() (not a lossy mini-serializer).
EMSCRIPTEN_KEEPALIVE const char* kw_sexpr_dump( int aHandle )
{
    const SEXPR::SEXPR* root = docRoot( aHandle );

    if( !root )
    {
        g_scratch = "";
        return g_scratch.c_str();
    }

    g_scratch = root->AsString();
    return g_scratch.c_str();
}

EMSCRIPTEN_KEEPALIVE void kw_sexpr_release( int aHandle )
{
    if( aHandle > 0 && static_cast<size_t>( aHandle ) <= g_docs.size() )
        g_docs[static_cast<size_t>( aHandle ) - 1].root.reset();
}

EMSCRIPTEN_KEEPALIVE const char* kw_sexpr_last_error()
{
    return g_error.c_str();
}

} // extern "C"

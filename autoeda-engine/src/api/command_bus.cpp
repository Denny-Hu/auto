// SPDX-License-Identifier: GPL-3.0-or-later
//
// autoeda_engine command bus: one JSON envelope in, one JSON envelope out.
// All adapter logic lives in autoeda-engine; KiCad upstream sources stay untouched.

#include <emscripten/emscripten.h>

#include "gal_canvas.h"

#include <page_info.h>
#include <title_block.h>
#include <nlohmann/json.hpp>

#include <cstddef>
#include <exception>
#include <string>
#include <utility>
#include <vector>

namespace
{
using Json = nlohmann::json;

std::string g_response;

struct DocumentState
{
    TITLE_BLOCK titleBlock;
    PAGE_INFO   page;
    bool        created = false;
    std::size_t commentCount = 0;
    // Monotonic mutation counter: bumped by document.create and every successful
    // document.set so a remote caller can tell snapshots apart.
    std::size_t snapshotSeq = 0;

    DocumentState() : page( PAGE_SIZE_TYPE::A4, false ) {}
};

DocumentState& documentState()
{
    // Function-local static avoids cross-translation-unit static init order issues.
    static DocumentState state;
    return state;
}

Json errorEnvelope( const Json& aId, const Json& aCmd, const char* aCode, const std::string& aMessage )
{
    Json response = { { "id", aId }, { "ok", false },
                      { "error", { { "code", aCode }, { "message", aMessage } } } };

    if( !aCmd.is_null() )
        response["cmd"] = aCmd;

    return response;
}

Json successEnvelope( const Json& aId, const Json& aCmd, Json aResult )
{
    return { { "id", aId }, { "cmd", aCmd }, { "ok", true }, { "result", std::move( aResult ) } };
}

Json engineInfo()
{
    return { { "abi", 1 },
             { "core", "kicad-cpp" },
             { "documentClass", "KICAD_TITLE_BLOCK+PAGE_INFO" },
             { "commands",
               { "engine.info", "engine.status", "document.create", "document.get", "document.set", "gal.init", "gal.resize", "gal.setScene", "gal.input", "gal.wheel", "gal.state", "gal.readback" } } };
}

std::string snapshotRefOf( const DocumentState& aDocument )
{
    return "snapshot-" + std::to_string( aDocument.snapshotSeq );
}

Json documentSnapshot( const DocumentState& aDocument )
{
    Json comments = Json::array();

    for( std::size_t i = 0; i < aDocument.commentCount; ++i )
        comments.push_back( aDocument.titleBlock.GetComment( static_cast<int>( i ) ).ToStdString() );

    return { { "object", "KICAD_TITLE_BLOCK" },
             { "snapshotRef", snapshotRefOf( aDocument ) },
             { "title", aDocument.titleBlock.GetTitle().ToStdString() },
             { "date", aDocument.titleBlock.GetDate().ToStdString() },
             { "revision", aDocument.titleBlock.GetRevision().ToStdString() },
             { "company", aDocument.titleBlock.GetCompany().ToStdString() },
             { "comments", std::move( comments ) },
             { "page",
               { { "object", "KICAD_PAGE_INFO" },
                 { "paper", aDocument.page.GetTypeAsString().ToStdString() },
                 { "portrait", aDocument.page.IsPortrait() },
                 { "widthMm", aDocument.page.GetWidthMM() },
                 { "heightMm", aDocument.page.GetHeightMM() } } } };
}

// ERC/DRC checks are not linked into autoeda_engine yet. The status command names
// that boundary explicitly instead of reporting invented counts.
Json ercDrcSummary()
{
    const Json pending = { { "available", false },
                           { "status", "not_implemented" },
                           { "errors", nullptr },
                           { "warnings", nullptr } };

    return { { "erc", pending }, { "drc", pending } };
}

// Structured engine status for remote (DSH Host) callers: current stage, snapshot
// reference, ERC/DRC summary, the live document object and next executable actions.
Json engineStatus()
{
    const DocumentState& document = documentState();

    Json status = { { "stage", document.created ? "schematic" : "empty" },
                    { "ercDrc", ercDrcSummary() } };

    if( document.created )
    {
        status["snapshotRef"] = snapshotRefOf( document );
        status["activeObject"] = documentSnapshot( document );
        status["nextActions"] = Json::array( { "document.get", "document.set" } );
    }
    else
    {
        status["snapshotRef"] = nullptr;
        status["activeObject"] = nullptr;
        status["nextActions"] = Json::array( { "document.create" } );
    }

    return status;
}

bool readStringField( const Json& aRequest, const char* aField, std::string& aOut, std::string& aError )
{
    if( !aRequest.contains( aField ) )
        return true;

    if( !aRequest[aField].is_string() )
    {
        aError = std::string( "field '" ) + aField + "' must be a string";
        return false;
    }

    aOut = aRequest[aField].get<std::string>();
    return true;
}

// document.get and document.set share the "document.create first" precondition.
std::string requireDocument( const Json& aId, const Json& aCmd )
{
    if( documentState().created )
        return {};

    return errorEnvelope( aId, aCmd, "document_not_created",
                          "call document.create before " + aCmd.get<std::string>() ).dump();
}

std::string handleCommand( const std::string& aRequest )
{
    Json parsed = Json::parse( aRequest, nullptr, false );

    if( parsed.is_discarded() || !parsed.is_object() )
    {
        return errorEnvelope( nullptr, nullptr, "invalid_json",
                              "request must be a valid JSON object" ).dump();
    }

    Json id = nullptr;
    Json cmd = nullptr;

    if( parsed.contains( "id" ) && ( parsed["id"].is_string() || parsed["id"].is_number() ) )
        id = parsed["id"];

    if( parsed.contains( "cmd" ) && parsed["cmd"].is_string() )
        cmd = parsed["cmd"];

    if( id.is_null() )
    {
        return errorEnvelope( nullptr, cmd, "invalid_request",
                              "request must include a string or numeric id" ).dump();
    }

    if( cmd.is_null() )
    {
        return errorEnvelope( id, nullptr, "invalid_request",
                              "request must include a string cmd" ).dump();
    }

    const std::string command = cmd.get<std::string>();

    if( command == "engine.info" )
        return successEnvelope( id, cmd, engineInfo() ).dump();

    if( command == "engine.status" )
        return successEnvelope( id, cmd, engineStatus() ).dump();

    if( autoeda::isGalCommand( command ) )
        return autoeda::handleGalCommand( parsed );

    if( command == "document.create" )
    {
        DocumentState& document = documentState();
        document.titleBlock = TITLE_BLOCK();
        document.page = PAGE_INFO( PAGE_SIZE_TYPE::A4, false );
        document.created = true;
        document.commentCount = 0;
        ++document.snapshotSeq;
        return successEnvelope( id, cmd, documentSnapshot( document ) ).dump();
    }

    if( command == "document.get" )
    {
        std::string notCreated = requireDocument( id, cmd );

        if( !notCreated.empty() )
            return notCreated;

        return successEnvelope( id, cmd, documentSnapshot( documentState() ) ).dump();
    }

    if( command == "document.set" )
    {
        std::string notCreated = requireDocument( id, cmd );

        if( !notCreated.empty() )
            return notCreated;

        DocumentState& document = documentState();

        std::string title, date, revision, company, paper;
        std::string validationError;
        std::vector<wxString> comments;
        bool hasComments = false;
        bool portrait = false;
        bool hasPortrait = false;

        if( !readStringField( parsed, "title", title, validationError )
            || !readStringField( parsed, "date", date, validationError )
            || !readStringField( parsed, "revision", revision, validationError )
            || !readStringField( parsed, "company", company, validationError )
            || !readStringField( parsed, "paper", paper, validationError ) )
        {
            return errorEnvelope( id, cmd, "invalid_field", validationError ).dump();
        }

        if( parsed.contains( "comments" ) )
        {
            if( !parsed["comments"].is_array() )
            {
                return errorEnvelope( id, cmd, "invalid_field",
                                      "field 'comments' must be an array of strings" ).dump();
            }

            hasComments = true;

            for( const auto& item : parsed["comments"] )
            {
                if( !item.is_string() )
                {
                    return errorEnvelope( id, cmd, "invalid_field",
                                          "field 'comments' must be an array of strings" ).dump();
                }

                comments.emplace_back( item.get<std::string>() );
            }
        }

        if( parsed.contains( "portrait" ) )
        {
            if( !parsed["portrait"].is_boolean() )
            {
                return errorEnvelope( id, cmd, "invalid_field",
                                      "field 'portrait' must be a boolean" ).dump();
            }

            portrait = parsed["portrait"].get<bool>();
            hasPortrait = true;
        }

        // Work on copies so every failure leaves the live document unchanged.
        TITLE_BLOCK nextTitleBlock = document.titleBlock;
        PAGE_INFO   nextPage = document.page;
        std::size_t nextCommentCount = document.commentCount;

        if( hasComments )
        {
            // TITLE_BLOCK::Clear() drops every text field, so retain the non-comment
            // fields before replacing just the comments collection.
            const wxString preservedTitle = nextTitleBlock.GetTitle();
            const wxString preservedDate = nextTitleBlock.GetDate();
            const wxString preservedRevision = nextTitleBlock.GetRevision();
            const wxString preservedCompany = nextTitleBlock.GetCompany();

            nextTitleBlock.Clear();
            nextTitleBlock.SetTitle( preservedTitle );
            nextTitleBlock.SetDate( preservedDate );
            nextTitleBlock.SetRevision( preservedRevision );
            nextTitleBlock.SetCompany( preservedCompany );

            for( std::size_t i = 0; i < comments.size(); ++i )
                nextTitleBlock.SetComment( static_cast<int>( i ), comments[i] );

            nextCommentCount = comments.size();
        }

        if( parsed.contains( "title" ) )
            nextTitleBlock.SetTitle( wxString( title ) );

        if( parsed.contains( "date" ) )
            nextTitleBlock.SetDate( wxString( date ) );

        if( parsed.contains( "revision" ) )
            nextTitleBlock.SetRevision( wxString( revision ) );

        if( parsed.contains( "company" ) )
            nextTitleBlock.SetCompany( wxString( company ) );

        if( parsed.contains( "paper" ) )
        {
            const bool orientation = hasPortrait ? portrait : nextPage.IsPortrait();

            if( !nextPage.SetType( wxString( paper ), orientation ) )
            {
                return errorEnvelope( id, cmd, "invalid_field",
                                      "unknown paper size: " + paper ).dump();
            }
        }
        else if( hasPortrait )
        {
            nextPage.SetPortrait( portrait );
        }

        document.titleBlock = nextTitleBlock;
        document.page = nextPage;
        document.commentCount = nextCommentCount;
        ++document.snapshotSeq;
        return successEnvelope( id, cmd, documentSnapshot( document ) ).dump();
    }

    return errorEnvelope( id, cmd, "unknown_command", "unknown command: " + command ).dump();
}
} // namespace

extern "C" EMSCRIPTEN_KEEPALIVE const char* ae_command_json( const char* aRequest )
{
    try
    {
        g_response = handleCommand( aRequest ? aRequest : "" );
    }
    catch( const std::exception& aError )
    {
        g_response = errorEnvelope( nullptr, nullptr, "internal_error", aError.what() ).dump();
    }

    return g_response.c_str();
}

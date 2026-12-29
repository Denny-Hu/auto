// autoeda-engine compat (forked from kicad-wasm/src/wxshim): UTF-8 std::string-backed wxString without wx GUI
//
// ADR 0003: wxString is represented as UTF-8 bytes, matching KiCad S-expression I/O.
// Numeric conversion uses the C locale, like wxWidgets ToCDouble and friends.
#pragma once

#include "wx/defs.h"

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <cstdlib>
#include <string>
#include <vector>

// Minimal substitute for wxScopedCharBuffer: owns a copy and converts to const char* like wx.
class wxScopedCharBufferLite
{
public:
    explicit wxScopedCharBufferLite( const std::string& aText ) : m_str( aText ) {}
    const char* data() const { return m_str.c_str(); }
    const char* c_str() const { return m_str.c_str(); }
    operator const char*() const { return m_str.c_str(); }
private:
    std::string m_str;
};

class wxString
{
public:
    wxString() = default;
    wxString( const char* aText ) : m_str( aText ? aText : "" ) {}
    wxString( const unsigned char* aText ) : m_str( aText ? reinterpret_cast<const char*>( aText ) : "" ) {}
    wxString( const std::string& aText ) : m_str( aText ) {}
    wxString( const std::string& aText, size_t aLen ) : m_str( aText, 0, aLen ) {}
    wxString( char aChar ) : m_str( 1, aChar ) {}

    static wxString FromAscii( const char* aText ) { return wxString( aText ); }
    static wxString FromUTF8( const char* aText ) { return wxString( aText ); }

    // Headless formatting used by KiCad diagnostics. wxString arguments are lowered to
    // their UTF-8 c_str(); all other arguments pass through to snprintf.
    template <typename T>
    static const T& formatArg( const T& aValue ) { return aValue; }
    static const char* formatArg( const wxString& aValue ) { return aValue.c_str(); }
    static const char* formatArg( const std::string& aValue ) { return aValue.c_str(); }

    static wxString Format( const char* aFormat )
    {
        return wxString( aFormat ? aFormat : "" );
    }

    template <typename... Args>
    static wxString Format( const char* aFormat, const Args&... aArgs )
    {
        if( !aFormat )
            return wxString();

        char buffer[1024];
        std::snprintf( buffer, sizeof( buffer ), aFormat, formatArg( aArgs )... );
        return wxString( buffer );
    }
    static wxString FromUTF8( const std::string& aText ) { return wxString( aText ); }
    // Locale-independent fixed-point rendering used by COLOR4D::ToCSSString.
    static wxString FromCDouble( double aValue, int aPrecision = -1 )
    {
        char buffer[64];

        if( aPrecision >= 0 )
            std::snprintf( buffer, sizeof( buffer ), "%.*f", aPrecision, aValue );
        else
            std::snprintf( buffer, sizeof( buffer ), "%g", aValue );

        return wxString( buffer );
    }

    template <typename... Args>
    void Printf( const char* aFormat, const Args&... aArgs )
    {
        *this = Format( aFormat, aArgs... );
    }

    static wxString From8BitData( const char* aText ) { return wxString( aText ); }
    static wxString From8BitData( const char* aText, size_t aLen )
    {
        return wxString( std::string( aText ? aText : "", aLen ) );
    }

    bool   IsEmpty() const { return m_str.empty(); }
    bool   empty() const { return m_str.empty(); }
    size_t size() const { return m_str.size(); }
    size_t length() const { return m_str.size(); }

    const char* c_str() const { return m_str.c_str(); }
    wxScopedCharBufferLite utf8_str() const { return wxScopedCharBufferLite( m_str ); }
    wxScopedCharBufferLite mb_str() const { return wxScopedCharBufferLite( m_str ); }
    const char* wx_str() const { return m_str.c_str(); }
    const char* char_str() const { return m_str.c_str(); }
    const char* data() const { return m_str.data(); }

    std::string        ToStdString() const { return m_str; }
    const std::string& std_string() const { return m_str; }

    char operator[]( size_t aIndex ) const { return m_str[aIndex]; }

    using const_iterator = std::string::const_iterator;
    using const_reverse_iterator = std::string::const_reverse_iterator;

    const_iterator         begin() const { return m_str.begin(); }
    const_iterator         end() const { return m_str.end(); }
    const_iterator         cbegin() const { return m_str.cbegin(); }
    const_iterator         cend() const { return m_str.cend(); }
    const_reverse_iterator rbegin() const { return m_str.rbegin(); }
    const_reverse_iterator rend() const { return m_str.rend(); }

    // ---- mutation ----
    void Clear() { m_str.clear(); }
    void clear() { m_str.clear(); }

    wxString& operator=( const char* aText ) { m_str = aText ? aText : ""; return *this; }
    wxString& operator=( const std::string& aText ) { m_str = aText; return *this; }
    wxString& operator=( const wxString& ) = default;

    wxString& operator+=( const wxString& aOther ) { m_str += aOther.m_str; return *this; }
    wxString& operator+=( const std::string& aOther ) { m_str += aOther; return *this; }
    wxString& operator+=( const char* aOther ) { if( aOther ) m_str += aOther; return *this; }
    wxString& operator+=( char aChar ) { m_str += aChar; return *this; }

    void append( const wxString& aOther ) { m_str += aOther.m_str; }
    void push_back( char aChar ) { m_str += aChar; }

    // ---- slicing ----
    wxString substr( size_t aPos = 0, size_t aCount = std::string::npos ) const
    {
        return wxString( m_str.substr( aPos, aCount ) );
    }

    wxString Left( size_t aCount ) const { return wxString( m_str.substr( 0, std::min( aCount, m_str.size() ) ) ); }
    wxString Right( size_t aCount ) const
    {
        size_t n = std::min( aCount, m_str.size() );
        return wxString( m_str.substr( m_str.size() - n ) );
    }
    wxString Mid( size_t aFirst, size_t aCount = std::string::npos ) const
    {
        return wxString( m_str.substr( aFirst, aCount ) );
    }

    // ---- search ----
    size_t find( const wxString& aNeedle, size_t aPos = 0 ) const { return m_str.find( aNeedle.m_str, aPos ); }
    size_t find( char aChar, size_t aPos = 0 ) const { return m_str.find( aChar, aPos ); }
    size_t find( const char* aNeedle, size_t aPos = 0 ) const { return m_str.find( aNeedle, aPos ); }
    size_t rfind( const wxString& aNeedle, size_t aPos = std::string::npos ) const { return m_str.rfind( aNeedle.m_str, aPos ); }
    size_t rfind( char aChar, size_t aPos = std::string::npos ) const { return m_str.rfind( aChar, aPos ); }
    size_t find_first_of( const wxString& aChars, size_t aPos = 0 ) const { return m_str.find_first_of( aChars.m_str, aPos ); }
    size_t find_last_of( const wxString& aChars, size_t aPos = std::string::npos ) const { return m_str.find_last_of( aChars.m_str, aPos ); }
    size_t find_first_not_of( const wxString& aChars, size_t aPos = 0 ) const { return m_str.find_first_not_of( aChars.m_str, aPos ); }

    // ---- comparison ----
    int Cmp( const wxString& aOther ) const { return m_str.compare( aOther.m_str ); }
    bool IsSameAs( const wxString& aOther, bool aIgnoreCase = false ) const;

    bool StartsWith( const wxString& aPrefix, wxString* aRest = nullptr ) const
    {
        if( m_str.compare( 0, aPrefix.size(), aPrefix.m_str ) != 0 )
            return false;

        if( aRest )
            *aRest = wxString( m_str.substr( aPrefix.size() ) );

        return true;
    }

    bool EndsWith( const wxString& aSuffix, wxString* aRest = nullptr ) const
    {
        if( m_str.size() < aSuffix.size() )
            return false;

        size_t pos = m_str.size() - aSuffix.size();

        if( m_str.compare( pos, aSuffix.size(), aSuffix.m_str ) != 0 )
            return false;

        if( aRest )
            *aRest = wxString( m_str.substr( 0, pos ) );

        return true;
    }

    bool Contains( const wxString& aNeedle ) const { return m_str.find( aNeedle.m_str ) != std::string::npos; }
    bool Contains( char aChar ) const { return m_str.find( aChar ) != std::string::npos; }
    bool StartsWith( char aPrefix ) const { return !m_str.empty() && m_str[0] == aPrefix; }

    size_t Replace( const wxString& aFrom, const wxString& aTo )
    {
        if( aFrom.m_str.empty() )
            return 0;

        size_t count = 0;
        size_t pos = 0;

        while( ( pos = m_str.find( aFrom.m_str, pos ) ) != std::string::npos )
        {
            m_str.replace( pos, aFrom.m_str.size(), aTo.m_str );
            pos += aTo.m_str.size();
            ++count;
        }

        return count;
    }
    // ---- case / trim ----
    wxString Upper() const;
    wxString Lower() const;
    wxString Trim( bool aFromRight = true ) const;
    wxString Trim() const { return Trim( true ).Trim( false ); }

    // In-place trim overload used as a statement (wxWidgets returns a reference for non-const).
    wxString& Trim( bool aFromRight = true )
    {
        if( aFromRight )
        {
            while( !m_str.empty() && std::isspace( static_cast<unsigned char>( m_str.back() ) ) )
                m_str.pop_back();
        }
        else
        {
            size_t i = 0;

            while( i < m_str.size() && std::isspace( static_cast<unsigned char>( m_str[i] ) ) )
                ++i;

            m_str.erase( 0, i );
        }

        return *this;
    }

    // ---- numeric conversion (C locale) ----
    bool ToCDouble( double* aVal ) const;
    bool ToDouble( double* aVal ) const { return ToCDouble( aVal ); }
    double ToDouble() const { double v = 0.0; ToCDouble( &v ); return v; }
    bool ToLong( long* aVal, int aBase = 10 ) const;
    bool ToULong( unsigned long* aVal, int aBase = 10 ) const;
    bool ToInt( int* aVal, int aBase = 10 ) const;
    bool ToLongLong( long long* aVal, int aBase = 10 ) const;

private:
    std::string m_str;
};

inline wxString operator+( const wxString& aLhs, const wxString& aRhs )
{
    wxString out( aLhs );
    out += aRhs;
    return out;
}

inline wxString operator+( const wxString& aLhs, const char* aRhs )
{
    wxString out( aLhs );
    out += aRhs;
    return out;
}

inline wxString operator+( const char* aLhs, const wxString& aRhs )
{
    wxString out( aLhs );
    out += aRhs;
    return out;
}

inline wxString operator+( const wxString& aLhs, const std::string& aRhs )
{
    wxString out( aLhs );
    out += aRhs;
    return out;
}

// Stream-style append used by KiCad diagnostics: aDesc << ", " << aItem;
inline wxString& operator<<( wxString& aLhs, const wxString& aRhs ) { aLhs += aRhs; return aLhs; }
inline wxString& operator<<( wxString& aLhs, const char* aRhs ) { aLhs += aRhs; return aLhs; }
inline wxString& operator<<( wxString& aLhs, char aRhs ) { aLhs += aRhs; return aLhs; }

inline bool operator==( const wxString& aLhs, const wxString& aRhs ) { return aLhs.Cmp( aRhs ) == 0; }
inline bool operator!=( const wxString& aLhs, const wxString& aRhs ) { return aLhs.Cmp( aRhs ) != 0; }
inline bool operator<( const wxString& aLhs, const wxString& aRhs ) { return aLhs.Cmp( aRhs ) < 0; }
inline bool operator>( const wxString& aLhs, const wxString& aRhs ) { return aLhs.Cmp( aRhs ) > 0; }
inline bool operator<=( const wxString& aLhs, const wxString& aRhs ) { return aLhs.Cmp( aRhs ) <= 0; }
inline bool operator>=( const wxString& aLhs, const wxString& aRhs ) { return aLhs.Cmp( aRhs ) >= 0; }

inline bool operator==( const wxString& aLhs, const char* aRhs ) { return aLhs.Cmp( wxString( aRhs ) ) == 0; }
inline bool operator!=( const wxString& aLhs, const char* aRhs ) { return aLhs.Cmp( wxString( aRhs ) ) != 0; }
inline bool operator==( const char* aLhs, const wxString& aRhs ) { return aRhs.Cmp( wxString( aLhs ) ) == 0; }
inline bool operator!=( const char* aLhs, const wxString& aRhs ) { return aRhs.Cmp( wxString( aLhs ) ) != 0; }

// ---- case-insensitive compare ----
inline bool wxString::IsSameAs( const wxString& aOther, bool aIgnoreCase ) const
{
    if( !aIgnoreCase )
        return m_str == aOther.m_str;

    if( m_str.size() != aOther.m_str.size() )
        return false;

    for( size_t i = 0; i < m_str.size(); ++i )
    {
        if( std::tolower( static_cast<unsigned char>( m_str[i] ) )
            != std::tolower( static_cast<unsigned char>( aOther.m_str[i] ) ) )
            return false;
    }

    return true;
}

inline wxString wxString::Upper() const
{
    wxString out( m_str );

    for( char& c : out.m_str )
        c = static_cast<char>( std::toupper( static_cast<unsigned char>( c ) ) );

    return out;
}

inline wxString wxString::Lower() const
{
    wxString out( m_str );

    for( char& c : out.m_str )
        c = static_cast<char>( std::tolower( static_cast<unsigned char>( c ) ) );

    return out;
}

inline wxString wxString::Trim( bool aFromRight ) const
{
    wxString out( m_str );

    if( aFromRight )
    {
        while( !out.m_str.empty() && std::isspace( static_cast<unsigned char>( out.m_str.back() ) ) )
            out.m_str.pop_back();
    }
    else
    {
        size_t i = 0;

        while( i < out.m_str.size() && std::isspace( static_cast<unsigned char>( out.m_str[i] ) ) )
            ++i;

        out.m_str.erase( 0, i );
    }

    return out;
}

inline bool wxString::ToCDouble( double* aVal ) const
{
    if( m_str.empty() )
        return false;

    char* end = nullptr;
    errno = 0;
    double value = std::strtod( m_str.c_str(), &end );

    if( end == m_str.c_str() || *end != '\0' )
        return false;

    if( aVal )
        *aVal = value;

    return true;
}

inline bool wxString::ToLong( long* aVal, int aBase ) const
{
    if( m_str.empty() )
        return false;

    char* end = nullptr;
    errno = 0;
    long value = std::strtol( m_str.c_str(), &end, aBase );

    if( end == m_str.c_str() || *end != '\0' )
        return false;

    if( aVal )
        *aVal = value;

    return true;
}

inline bool wxString::ToULong( unsigned long* aVal, int aBase ) const
{
    if( m_str.empty() || m_str[0] == '-' )
        return false;

    char* end = nullptr;
    errno = 0;
    unsigned long value = std::strtoul( m_str.c_str(), &end, aBase );

    if( end == m_str.c_str() || *end != '\0' )
        return false;

    if( aVal )
        *aVal = value;

    return true;
}

inline bool wxString::ToInt( int* aVal, int aBase ) const
{
    long value = 0;

    if( !ToLong( &value, aBase ) )
        return false;

    if( aVal )
        *aVal = static_cast<int>( value );

    return true;
}

inline bool wxString::ToLongLong( long long* aVal, int aBase ) const
{
    if( m_str.empty() )
        return false;

    char* end = nullptr;
    errno = 0;
    long long value = std::strtoll( m_str.c_str(), &end, aBase );

    if( end == m_str.c_str() || *end != '\0' )
        return false;

    if( aVal )
        *aVal = value;

    return true;
}

#include "wx/arrstr.h"

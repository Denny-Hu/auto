// autoeda-engine compat (forked from kicad-wasm/src/wxshim): headless wxFFile over stdio
#pragma once

#include "wx/string.h"

#include <cstdio>

class wxFFile
{
public:
    wxFFile() = default;
    wxFFile( const wxString& aName, const char* aMode = "r" ) { Open( aName, aMode ); }
    ~wxFFile() { Close(); }

    bool Open( const wxString& aName, const char* aMode = "r" )
    {
        Close();
        m_fp = std::fopen( aName.c_str(), aMode );
        return m_fp != nullptr;
    }

    bool Close()
    {
        if( !m_fp )
            return false;

        bool ok = std::fclose( m_fp ) == 0;
        m_fp = nullptr;
        return ok;
    }

    bool IsOpened() const { return m_fp != nullptr; }
    bool Eof() const { return m_fp ? std::feof( m_fp ) != 0 : true; }

    size_t Length() const
    {
        if( !m_fp )
            return 0;

        long cur = std::ftell( m_fp );
        std::fseek( m_fp, 0, SEEK_END );
        long len = std::ftell( m_fp );
        std::fseek( m_fp, cur, SEEK_SET );
        return len > 0 ? static_cast<size_t>( len ) : 0;
    }

    size_t Read( void* aBuf, size_t aCount ) const
    {
        return m_fp ? std::fread( aBuf, 1, aCount, m_fp ) : 0;
    }

    size_t Write( const void* aBuf, size_t aCount )
    {
        return m_fp ? std::fwrite( aBuf, 1, aCount, m_fp ) : 0;
    }

    bool Seek( long aOffset, int aWhence = SEEK_SET )
    {
        return m_fp ? std::fseek( m_fp, aOffset, aWhence ) == 0 : false;
    }

    long Tell() const { return m_fp ? std::ftell( m_fp ) : -1; }

private:
    std::FILE* m_fp = nullptr;
};

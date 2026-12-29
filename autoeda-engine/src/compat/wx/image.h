// autoeda-engine compat: minimal wxImage for GAL screenshots.
#pragma once

#include "wx/defs.h"
#include "wx/string.h"
#include "wx/window.h"

#include <cstdlib>
#include <cstring>
#include <vector>

class wxImage
{
public:
    wxImage() = default;
    wxImage( int aWidth, int aHeight, bool aClear = true )
        : m_width( aWidth ), m_height( aHeight ), m_hasAlpha( false )
    {
        const std::size_t count = static_cast<std::size_t>( aWidth > 0 ? aWidth : 0 )
                                  * static_cast<std::size_t>( aHeight > 0 ? aHeight : 0 );
        m_data.assign( count * 3, 0 );
    }

    ~wxImage() = default;

    int  GetWidth() const { return m_width; }
    int  GetHeight() const { return m_height; }
    bool IsOk() const { return m_width > 0 && m_height > 0; }
    wxSize GetSize() const { return wxSize( m_width, m_height ); }
    bool HasMask() const { return false; }
    unsigned char GetMaskRed() const { return 0; }
    unsigned char GetMaskGreen() const { return 0; }
    unsigned char GetMaskBlue() const { return 0; }

    unsigned char* GetData() { return m_data.empty() ? nullptr : m_data.data(); }
    const unsigned char* GetData() const { return m_data.empty() ? nullptr : m_data.data(); }
    void SetData( unsigned char* aData )
    {
        if( !aData )
            return;
        m_data.assign( aData, aData + static_cast<std::size_t>( m_width ) * m_height * 3 );
        std::free( aData );
    }

    // wxImage::SetData(rgb, w, h, static_data): takes ownership of the malloc'ed buffer.
    void SetData( unsigned char* aData, int aWidth, int aHeight, bool aStaticData = false )
    {
        m_width = aWidth;
        m_height = aHeight;
        const std::size_t bytes = static_cast<std::size_t>( aWidth > 0 ? aWidth : 0 )
                                  * static_cast<std::size_t>( aHeight > 0 ? aHeight : 0 ) * 3;

        if( aData )
        {
            m_data.assign( aData, aData + bytes );
            if( !aStaticData )
                std::free( aData );
        }
        else
        {
            m_data.assign( bytes, 0 );
        }
    }

    unsigned char* GetAlpha() { return m_alpha.empty() ? nullptr : m_alpha.data(); }
    const unsigned char* GetAlpha() const { return m_alpha.empty() ? nullptr : m_alpha.data(); }
    void SetAlpha( unsigned char* aAlpha )
    {
        if( !aAlpha )
            return;
        m_alpha.assign( aAlpha, aAlpha + static_cast<std::size_t>( m_width ) * m_height );
        std::free( aAlpha );
    }

    void SetAlpha( unsigned char* aAlpha, bool aStaticData = false )
    {
        const std::size_t bytes = static_cast<std::size_t>( m_width > 0 ? m_width : 0 )
                                  * static_cast<std::size_t>( m_height > 0 ? m_height : 0 );

        if( aAlpha )
        {
            m_alpha.assign( aAlpha, aAlpha + bytes );
            if( !aStaticData )
                std::free( aAlpha );
        }
        else
        {
            m_alpha.assign( bytes, 255 );
        }
    }
    bool HasAlpha() const { return !m_alpha.empty(); }
    void InitAlpha( unsigned char aValue = 255 ) { m_alpha.assign( static_cast<std::size_t>( m_width ) * m_height, aValue ); }

    void SetRGB( int aX, int aY, unsigned char aRed, unsigned char aGreen, unsigned char aBlue )
    {
        if( aX < 0 || aY < 0 || aX >= m_width || aY >= m_height )
            return;

        std::size_t idx = ( static_cast<std::size_t>( aY ) * m_width + aX ) * 3;
        m_data[idx] = aRed;
        m_data[idx + 1] = aGreen;
        m_data[idx + 2] = aBlue;
    }

    void SetAlpha( int aX, int aY, unsigned char aAlpha )
    {
        if( m_alpha.empty() )
            m_alpha.assign( static_cast<std::size_t>( m_width ) * m_height, 255 );

        if( aX < 0 || aY < 0 || aX >= m_width || aY >= m_height )
            return;

        m_alpha[static_cast<std::size_t>( aY ) * m_width + aX] = aAlpha;
    }

    unsigned char GetRed( int aX, int aY ) const
    {
        return m_data[( static_cast<std::size_t>( aY ) * m_width + aX ) * 3];
    }

    unsigned char GetGreen( int aX, int aY ) const
    {
        return m_data[( static_cast<std::size_t>( aY ) * m_width + aX ) * 3 + 1];
    }

    unsigned char GetBlue( int aX, int aY ) const
    {
        return m_data[( static_cast<std::size_t>( aY ) * m_width + aX ) * 3 + 2];
    }

    wxImage& Mirror( bool aHorizontally = true )
    {
        if( aHorizontally )
        {
            for( int y = 0; y < m_height; ++y )
            {
                for( int x = 0; x < m_width / 2; ++x )
                {
                    const int x2 = m_width - 1 - x;
                    for( int c = 0; c < 3; ++c )
                        std::swap( m_data[( static_cast<std::size_t>( y ) * m_width + x ) * 3 + c],
                                   m_data[( static_cast<std::size_t>( y ) * m_width + x2 ) * 3 + c] );
                }
            }
        }
        else
        {
            for( int y = 0; y < m_height / 2; ++y )
            {
                const int y2 = m_height - 1 - y;
                for( int x = 0; x < m_width; ++x )
                {
                    for( int c = 0; c < 3; ++c )
                        std::swap( m_data[( static_cast<std::size_t>( y ) * m_width + x ) * 3 + c],
                                   m_data[( static_cast<std::size_t>( y2 ) * m_width + x ) * 3 + c] );
                }
            }
        }

        return *this;
    }

    wxImage Scale( int aWidth, int aHeight, int aQuality = 0 ) const
    {
        wxImage out( aWidth, aHeight, false );

        if( m_width <= 0 || m_height <= 0 || aWidth <= 0 || aHeight <= 0 )
            return out;

        for( int y = 0; y < aHeight; ++y )
        {
            const int srcY = std::min( m_height - 1, y * m_height / aHeight );
            for( int x = 0; x < aWidth; ++x )
            {
                const int srcX = std::min( m_width - 1, x * m_width / aWidth );
                out.SetRGB( x, y, GetRed( srcX, srcY ), GetGreen( srcX, srcY ), GetBlue( srcX, srcY ) );
            }
        }

        return out;
    }

    bool HasOption( const wxString& aName ) const { return false; }
    int GetOptionInt( const wxString& aName, int aDefault = 0 ) const { return aDefault; }
    void SetOption( const wxString& aName, int aValue ) {}

private:
    int           m_width = 0;
    int           m_height = 0;
    bool          m_hasAlpha = false;
    std::vector<unsigned char> m_data;
    std::vector<unsigned char> m_alpha;
};

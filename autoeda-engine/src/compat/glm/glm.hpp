// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compat: minimal GLM subset used by KiCad GAL vertex_manager.
#pragma once

#include <cmath>
#include <cstddef>

namespace glm
{
struct vec3
{
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;

    vec3() = default;
    explicit vec3( float aScalar ) : x( aScalar ), y( aScalar ), z( aScalar ) {}
    vec3( float aX, float aY, float aZ ) : x( aX ), y( aY ), z( aZ ) {}
};

struct vec4
{
    float x = 0.0f;
    float y = 0.0f;
    float z = 0.0f;
    float w = 0.0f;

    vec4() = default;
    explicit vec4( float aScalar ) : x( aScalar ), y( aScalar ), z( aScalar ), w( aScalar ) {}
    vec4( float aX, float aY, float aZ, float aW ) : x( aX ), y( aY ), z( aZ ), w( aW ) {}

    float& operator[]( std::size_t aIndex )
    {
        return aIndex == 0 ? x : ( aIndex == 1 ? y : ( aIndex == 2 ? z : w ) );
    }

    const float& operator[]( std::size_t aIndex ) const
    {
        return aIndex == 0 ? x : ( aIndex == 1 ? y : ( aIndex == 2 ? z : w ) );
    }
};

/// Column-major 4x4 matrix, matching GLM storage and multiplication order.
struct mat4
{
    vec4 col[4];

    mat4()
    {
        col[0] = vec4( 1.0f, 0.0f, 0.0f, 0.0f );
        col[1] = vec4( 0.0f, 1.0f, 0.0f, 0.0f );
        col[2] = vec4( 0.0f, 0.0f, 1.0f, 0.0f );
        col[3] = vec4( 0.0f, 0.0f, 0.0f, 1.0f );
    }

    explicit mat4( float aDiagonal )
    {
        col[0] = vec4( aDiagonal, 0.0f, 0.0f, 0.0f );
        col[1] = vec4( 0.0f, aDiagonal, 0.0f, 0.0f );
        col[2] = vec4( 0.0f, 0.0f, aDiagonal, 0.0f );
        col[3] = vec4( 0.0f, 0.0f, 0.0f, aDiagonal );
    }

    vec4& operator[]( std::size_t aIndex ) { return col[aIndex]; }
    const vec4& operator[]( std::size_t aIndex ) const { return col[aIndex]; }
};

inline vec4 operator*( const mat4& aMatrix, const vec4& aVector )
{
    return vec4( aMatrix.col[0].x * aVector.x + aMatrix.col[1].x * aVector.y
                         + aMatrix.col[2].x * aVector.z + aMatrix.col[3].x * aVector.w,
                 aMatrix.col[0].y * aVector.x + aMatrix.col[1].y * aVector.y
                         + aMatrix.col[2].y * aVector.z + aMatrix.col[3].y * aVector.w,
                 aMatrix.col[0].z * aVector.x + aMatrix.col[1].z * aVector.y
                         + aMatrix.col[2].z * aVector.z + aMatrix.col[3].z * aVector.w,
                 aMatrix.col[0].w * aVector.x + aMatrix.col[1].w * aVector.y
                         + aMatrix.col[2].w * aVector.z + aMatrix.col[3].w * aVector.w );
}

inline mat4 operator*( const mat4& aLhs, const mat4& aRhs )
{
    mat4 result( 0.0f );

    for( std::size_t c = 0; c < 4; ++c )
    {
        for( std::size_t r = 0; r < 4; ++r )
        {
            float sum = 0.0f;

            for( std::size_t k = 0; k < 4; ++k )
                sum += aLhs.col[k][r] * aRhs.col[c][k];

            result.col[c][r] = sum;
        }
    }

    return result;
}
} // namespace glm

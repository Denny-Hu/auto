// SPDX-License-Identifier: GPL-3.0-or-later
// autoeda-engine compat: GLM matrix transform helpers used by KiCad GAL.
#pragma once

#include <glm/glm.hpp>

namespace glm
{
inline mat4 translate( const mat4& aMatrix, const vec3& aVector )
{
    mat4 result = aMatrix;
    result.col[3].x += aMatrix.col[0].x * aVector.x + aMatrix.col[1].x * aVector.y
                       + aMatrix.col[2].x * aVector.z;
    result.col[3].y += aMatrix.col[0].y * aVector.x + aMatrix.col[1].y * aVector.y
                       + aMatrix.col[2].y * aVector.z;
    result.col[3].z += aMatrix.col[0].z * aVector.x + aMatrix.col[1].z * aVector.y
                       + aMatrix.col[2].z * aVector.z;
    result.col[3].w += aMatrix.col[0].w * aVector.x + aMatrix.col[1].w * aVector.y
                       + aMatrix.col[2].w * aVector.z;
    return result;
}

inline mat4 scale( const mat4& aMatrix, const vec3& aVector )
{
    mat4 result = aMatrix;

    for( std::size_t r = 0; r < 4; ++r )
    {
        result.col[0][r] = aMatrix.col[0][r] * aVector.x;
        result.col[1][r] = aMatrix.col[1][r] * aVector.y;
        result.col[2][r] = aMatrix.col[2][r] * aVector.z;
    }

    return result;
}

inline mat4 rotate( const mat4& aMatrix, float aAngle, const vec3& aAxis )
{
    const float len = std::sqrt( aAxis.x * aAxis.x + aAxis.y * aAxis.y + aAxis.z * aAxis.z );

    if( len < 1e-8f )
        return aMatrix;

    const float x = aAxis.x / len;
    const float y = aAxis.y / len;
    const float z = aAxis.z / len;
    const float c = std::cos( aAngle );
    const float s = std::sin( aAngle );
    const float t = 1.0f - c;

    mat4 rotation( 1.0f );
    rotation.col[0] = vec4( t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0.0f );
    rotation.col[1] = vec4( t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0.0f );
    rotation.col[2] = vec4( t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0.0f );
    rotation.col[3] = vec4( 0.0f, 0.0f, 0.0f, 1.0f );

    return aMatrix * rotation;
}
} // namespace glm

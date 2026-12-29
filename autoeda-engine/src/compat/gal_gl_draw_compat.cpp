// SPDX-License-Identifier: GPL-3.0-or-later
//
// autoeda-engine compat: WebGL2 bridge for the legacy vertex-array draw path of
// KiCad's GAL (GPU_MANAGER).
//
// KiCad's GAL submits its cached and non-cached vertex containers through the
// desktop-GL client-array API (glEnableClientState / glVertexPointer /
// glColorPointer / glVertexAttribPointer / glDrawArrays / glDrawElements) while
// its own GAL shader is bound. Emscripten's LEGACY_GL_EMULATION cannot run
// that path as-is:
//
//  * When a client attribute is enabled, GLImmediate takes over the draw and
//    replays it through its fixed-function renderer. That renderer replaces
//    the active program and knows nothing about KiCad's a_shaderParams
//    attribute, and it validates the vertex pointers against a heap layout the
//    GAL does not use.
//  * WebGL2 rejects a non-zero pointer when no ARRAY_BUFFER is bound, so the
//    non-cached manager (which passes heap addresses) fails with
//    GL_INVALID_OPERATION, and the cached manager passes CPU index pointers to
//    glDrawElements, which WebGL2 also rejects.
//
// This file records the client-array state in JS and replays the draw against
// the real WebGL2 context: client-side vertex data is streamed from the WASM
// heap into a scratch VBO, element indices are streamed into a scratch EBO,
// attribute pointers are bound for the active KiCad GAL shader, and the
// GLImmediate modelview/projection matrices are uploaded as the shader's
// u_modelView / u_projection uniforms. The GLImmediate fixed-function state
// (glBegin/glEnd used by the compositor and antialiasing helpers) is left
// untouched: none of the bookkeeping below goes through it.

#include <emscripten.h>
#include <GLES3/gl3.h>

namespace
{
void ensure_gal_draw_state()
{
    static bool initialized = false;

    if( initialized )
        return;

    initialized = true;

    EM_ASM( {
        if( typeof GLctx === 'undefined' || !GLctx || GLctx.__aeGalDraw )
            return;

        var state = {};
        state.vertex = {};
        state.vertex.size = 3;
        state.vertex.type = GLctx.FLOAT;
        state.vertex.stride = 0;
        state.vertex.pointer = 0;
        state.vertex.enabled = false;
        state.color = {};
        state.color.size = 4;
        state.color.type = GLctx.UNSIGNED_BYTE;
        state.color.stride = 0;
        state.color.pointer = 0;
        state.color.enabled = false;
        state.shader = {};
        state.shader.index = -1;
        state.shader.size = 4;
        state.shader.type = GLctx.FLOAT;
        state.shader.normalized = false;
        state.shader.stride = 0;
        state.shader.pointer = 0;
        state.shader.enabled = false;
        state.tempVbo = null;
        state.tempEbo = null;
        state.progs = new WeakMap();
        GLctx.__aeGalDraw = state;
    } );
}
} // namespace

extern "C"
{

void ae_gal_glEnableClientState( GLenum aCap )
{
    ensure_gal_draw_state();

    EM_ASM( {
        var S = GLctx && GLctx.__aeGalDraw;

        if( !S )
            return;

        if( $0 === 0x8074 )
            S.vertex.enabled = true;
        else if( $0 === 0x8076 )
            S.color.enabled = true;
    }, (unsigned) aCap );
}

void ae_gal_glDisableClientState( GLenum aCap )
{
    ensure_gal_draw_state();

    EM_ASM( {
        var S = GLctx && GLctx.__aeGalDraw;

        if( !S )
            return;

        if( $0 === 0x8074 )
            S.vertex.enabled = false;
        else if( $0 === 0x8076 )
            S.color.enabled = false;
    }, (unsigned) aCap );
}

void ae_gal_glVertexPointer( GLint aSize, GLenum aType, GLsizei aStride, const void* aPointer )
{
    ensure_gal_draw_state();

    EM_ASM( {
        var S = GLctx && GLctx.__aeGalDraw;

        if( !S )
            return;

        S.vertex.size = $0 | 0;
        S.vertex.type = $1 >>> 0;
        S.vertex.stride = $2 | 0;
        S.vertex.pointer = $3 >>> 0;
    }, (int) aSize, (unsigned) aType, (int) aStride, (unsigned) aPointer );
}

void ae_gal_glColorPointer( GLint aSize, GLenum aType, GLsizei aStride, const void* aPointer )
{
    ensure_gal_draw_state();

    EM_ASM( {
        var S = GLctx && GLctx.__aeGalDraw;

        if( !S )
            return;

        S.color.size = $0 | 0;
        S.color.type = $1 >>> 0;
        S.color.stride = $2 | 0;
        S.color.pointer = $3 >>> 0;
    }, (int) aSize, (unsigned) aType, (int) aStride, (unsigned) aPointer );
}

void ae_gal_glEnableVertexAttribArray( GLuint aIndex )
{
    ensure_gal_draw_state();

    EM_ASM( {
        var S = GLctx && GLctx.__aeGalDraw;

        if( !S )
            return;

        S.shader.index = $0 | 0;
        S.shader.enabled = true;
    }, (int) aIndex );
}

void ae_gal_glDisableVertexAttribArray( GLuint aIndex )
{
    ensure_gal_draw_state();

    EM_ASM( {
        var S = GLctx && GLctx.__aeGalDraw;

        if( !S )
            return;

        if( S.shader.index === ( $0 | 0 ) )
            S.shader.enabled = false;
    }, (int) aIndex );
}

void ae_gal_glVertexAttribPointer( GLuint aIndex, GLint aSize, GLenum aType, GLboolean aNormalized,
                                   GLsizei aStride, const void* aPointer )
{
    ensure_gal_draw_state();

    EM_ASM( {
        var S = GLctx && GLctx.__aeGalDraw;

        if( !S )
            return;

        S.shader.index = $0 | 0;
        S.shader.size = $1 | 0;
        S.shader.type = $2 >>> 0;
        S.shader.normalized = !!$3;
        S.shader.stride = $4 | 0;
        S.shader.pointer = $5 >>> 0;
    }, (int) aIndex, (int) aSize, (unsigned) aType, (int) aNormalized, (int) aStride,
       (unsigned) aPointer );
}

void ae_gal_glDrawArrays( GLenum aMode, GLint aFirst, GLsizei aCount )
{
    ensure_gal_draw_state();

    EM_ASM( {
        var S = GLctx && GLctx.__aeGalDraw;

        if( !S || ( $2 | 0 ) <= 0 )
            return;

        var mode = $0 >>> 0;
        var first = $1 | 0;
        var count = $2 | 0;
        var prog = GLctx.getParameter( GLctx.CURRENT_PROGRAM );

        if( !prog )
        {
            GLctx.drawArrays( mode, first, count );
            return;
        }

        var info = S.progs.get( prog );

        if( !info )
        {
            info = {};
            info.pos = GLctx.getAttribLocation( prog, 'a_position' );
            info.color = GLctx.getAttribLocation( prog, 'a_color' );
            info.mv = GLctx.getUniformLocation( prog, 'u_modelView' );
            info.proj = GLctx.getUniformLocation( prog, 'u_projection' );
            S.progs.set( prog, info );
        }

        if( info.pos < 0 )
        {
            // Not a GAL shader (no rewritten gl_Vertex); keep the plain path.
            GLctx.drawArrays( mode, first, count );
            return;
        }

        if( typeof GLImmediate !== 'undefined' && GLImmediate.matrix )
        {
            if( info.mv )
                GLctx.uniformMatrix4fv( info.mv, false, GLImmediate.matrix[0] );

            if( info.proj )
                GLctx.uniformMatrix4fv( info.proj, false, GLImmediate.matrix[1] );
        }

        var v = S.vertex;
        var c = S.color;
        var sh = S.shader;
        var boundVbo = GLctx.getParameter( GLctx.ARRAY_BUFFER_BINDING );
        var posOffset = v.pointer >>> 0;
        var colorOffset = c.pointer >>> 0;
        var shaderOffset = sh.pointer >>> 0;
        var drawFirst = first;

        if( !boundVbo )
        {
            // Client-side vertex data: upload the slice into the scratch VBO.
            if( v.stride <= 0 )
                return;

            var base = v.pointer >>> 0;
            var start = base + first * v.stride;
            var bytes = count * v.stride;

            if( start < 0 || start + bytes > HEAPU8.length )
                return;

            if( !S.tempVbo )
                S.tempVbo = GLctx.createBuffer();

            GLctx.bindBuffer( GLctx.ARRAY_BUFFER, S.tempVbo );
            GLctx.bufferData( GLctx.ARRAY_BUFFER, HEAPU8.subarray( start, start + bytes ),
                              GLctx.DYNAMIC_DRAW );

            posOffset = 0;
            colorOffset = ( c.pointer >>> 0 ) - base;
            shaderOffset = ( sh.pointer >>> 0 ) - base;
            drawFirst = 0;
        }

        var attribs = [];

        if( v.enabled && v.size > 0 && v.stride > 0 )
            attribs.push( [ info.pos, v.size, v.type, false, v.stride, posOffset ] );

        if( c.enabled && c.size > 0 && c.stride > 0 && info.color >= 0
            && colorOffset >= 0 && colorOffset < v.stride )
            attribs.push( [ info.color, c.size, c.type, true, c.stride, colorOffset ] );

        if( sh.enabled && sh.size > 0 && sh.stride > 0 && sh.index >= 0
            && shaderOffset >= 0 && shaderOffset < v.stride )
            attribs.push( [ sh.index, sh.size, sh.type, !!sh.normalized, sh.stride, shaderOffset ] );

        var prevEnabled = [];

        for( var i = 0; i < attribs.length; i++ )
        {
            var a = attribs[i];
            prevEnabled.push( GLctx.getVertexAttrib( a[0], GLctx.VERTEX_ATTRIB_ARRAY_ENABLED ) );
            GLctx.vertexAttribPointer( a[0], a[1], a[2], a[3], a[4], a[5] );
            GLctx.enableVertexAttribArray( a[0] );
        }

        GLctx.drawArrays( mode, drawFirst, count );

        for( var i = 0; i < attribs.length; i++ )
        {
            if( prevEnabled[i] )
                GLctx.enableVertexAttribArray( attribs[i][0] );
            else
                GLctx.disableVertexAttribArray( attribs[i][0] );
        }

        if( !boundVbo )
            GLctx.bindBuffer( GLctx.ARRAY_BUFFER, null );
    }, (unsigned) aMode, (int) aFirst, (int) aCount );
}

void ae_gal_glDrawElements( GLenum aMode, GLsizei aCount, GLenum aType, const void* aIndices )
{
    ensure_gal_draw_state();

    EM_ASM( {
        var S = GLctx && GLctx.__aeGalDraw;

        if( !S || ( $1 | 0 ) <= 0 )
            return;

        var mode = $0 >>> 0;
        var count = $1 | 0;
        var type = $2 >>> 0;
        var indices = $3 >>> 0;
        var prog = GLctx.getParameter( GLctx.CURRENT_PROGRAM );

        if( !prog )
            return;

        var info = S.progs.get( prog );

        if( !info )
        {
            info = {};
            info.pos = GLctx.getAttribLocation( prog, 'a_position' );
            info.color = GLctx.getAttribLocation( prog, 'a_color' );
            info.mv = GLctx.getUniformLocation( prog, 'u_modelView' );
            info.proj = GLctx.getUniformLocation( prog, 'u_projection' );
            S.progs.set( prog, info );
        }

        if( info.pos < 0 )
            return;

        var elemSize = ( type === GLctx.UNSIGNED_INT ) ? 4
                     : ( type === GLctx.UNSIGNED_SHORT ? 2 : 1 );
        var idxBytes = count * elemSize;

        if( indices + idxBytes > HEAPU8.length )
            return;

        var savedElement = GLctx.getParameter( GLctx.ELEMENT_ARRAY_BUFFER_BINDING );

        if( !S.tempEbo )
            S.tempEbo = GLctx.createBuffer();

        GLctx.bindBuffer( GLctx.ELEMENT_ARRAY_BUFFER, S.tempEbo );
        GLctx.bufferData( GLctx.ELEMENT_ARRAY_BUFFER,
                          HEAPU8.subarray( indices, indices + idxBytes ), GLctx.DYNAMIC_DRAW );

        if( typeof GLImmediate !== 'undefined' && GLImmediate.matrix )
        {
            if( info.mv )
                GLctx.uniformMatrix4fv( info.mv, false, GLImmediate.matrix[0] );

            if( info.proj )
                GLctx.uniformMatrix4fv( info.proj, false, GLImmediate.matrix[1] );
        }

        var v = S.vertex;
        var c = S.color;
        var sh = S.shader;
        var boundVbo = GLctx.getParameter( GLctx.ARRAY_BUFFER_BINDING );
        var posOffset = v.pointer >>> 0;
        var colorOffset = c.pointer >>> 0;
        var shaderOffset = sh.pointer >>> 0;
        var uploaded = false;

        if( !boundVbo )
        {
            // Indices address client-side vertex data: upload the referenced
            // prefix into the scratch VBO.
            if( v.stride <= 0 )
            {
                GLctx.bindBuffer( GLctx.ELEMENT_ARRAY_BUFFER, savedElement );
                return;
            }

            var maxIndex = 0;

            if( type === GLctx.UNSIGNED_INT )
            {
                var idx32 = new Uint32Array( HEAPU8.buffer, indices, count );
                for( var i = 0; i < count; i++ )
                    if( idx32[i] > maxIndex )
                        maxIndex = idx32[i];
            }
            else if( type === GLctx.UNSIGNED_SHORT )
            {
                var idx16 = new Uint16Array( HEAPU8.buffer, indices, count );
                for( var i = 0; i < count; i++ )
                    if( idx16[i] > maxIndex )
                        maxIndex = idx16[i];
            }
            else
            {
                for( var i = 0; i < count; i++ )
                    if( HEAPU8[indices + i] > maxIndex )
                        maxIndex = HEAPU8[indices + i];
            }

            var base = v.pointer >>> 0;
            var bytes = ( maxIndex + 1 ) * v.stride;

            if( base + bytes > HEAPU8.length )
            {
                GLctx.bindBuffer( GLctx.ELEMENT_ARRAY_BUFFER, savedElement );
                return;
            }

            if( !S.tempVbo )
                S.tempVbo = GLctx.createBuffer();

            GLctx.bindBuffer( GLctx.ARRAY_BUFFER, S.tempVbo );
            GLctx.bufferData( GLctx.ARRAY_BUFFER, HEAPU8.subarray( base, base + bytes ),
                              GLctx.DYNAMIC_DRAW );

            posOffset = 0;
            colorOffset = ( c.pointer >>> 0 ) - base;
            shaderOffset = ( sh.pointer >>> 0 ) - base;
            uploaded = true;
        }

        var attribs = [];

        if( v.enabled && v.size > 0 && v.stride > 0 )
            attribs.push( [ info.pos, v.size, v.type, false, v.stride, posOffset ] );

        if( c.enabled && c.size > 0 && c.stride > 0 && info.color >= 0
            && colorOffset >= 0 && colorOffset < v.stride )
            attribs.push( [ info.color, c.size, c.type, true, c.stride, colorOffset ] );

        if( sh.enabled && sh.size > 0 && sh.stride > 0 && sh.index >= 0
            && shaderOffset >= 0 && shaderOffset < v.stride )
            attribs.push( [ sh.index, sh.size, sh.type, !!sh.normalized, sh.stride, shaderOffset ] );

        var prevEnabled = [];

        for( var i = 0; i < attribs.length; i++ )
        {
            var a = attribs[i];
            prevEnabled.push( GLctx.getVertexAttrib( a[0], GLctx.VERTEX_ATTRIB_ARRAY_ENABLED ) );
            GLctx.vertexAttribPointer( a[0], a[1], a[2], a[3], a[4], a[5] );
            GLctx.enableVertexAttribArray( a[0] );
        }

        GLctx.drawElements( mode, count, type, 0 );

        for( var i = 0; i < attribs.length; i++ )
        {
            if( prevEnabled[i] )
                GLctx.enableVertexAttribArray( attribs[i][0] );
            else
                GLctx.disableVertexAttribArray( attribs[i][0] );
        }

        GLctx.bindBuffer( GLctx.ELEMENT_ARRAY_BUFFER, savedElement );

        if( uploaded )
            GLctx.bindBuffer( GLctx.ARRAY_BUFFER, null );
    }, (unsigned) aMode, (int) aCount, (unsigned) aType, (unsigned) aIndices );
}

} // extern "C"
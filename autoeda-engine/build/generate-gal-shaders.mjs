#!/usr/bin/env node
// Generates embedded GLSL headers from the read-only KiCad GAL shader sources.
// Emscripten's LEGACY_GL_EMULATION rewrites the OpenGL 2 fixed-function tokens
// at link time. It cannot parse `#version 120` in WebGL2, and legacy shader
// prefixing makes ESSL1 extension directives order-dependent, so the adapter
// strips the version line and applies the two numeric/derivative compatibility
// edits below. KiCad upstream files stay untouched.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MODULE_ROOT = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(MODULE_ROOT, '..')
const SHADER_DIR = path.join(REPO_ROOT, 'kicad-source', 'common', 'gal', 'shaders')
const OUT_DIR = path.join(HERE, 'generated')

const shaders = [
  ['kicad_vert.glsl', 'glsl_kicad_vert'],
  ['kicad_frag.glsl', 'glsl_kicad_frag'],
  ['smaa_base.glsl', 'glsl_smaa_base'],
  ['smaa_pass_1_frag_color.glsl', 'glsl_smaa_pass_1_frag_color'],
  ['smaa_pass_1_frag_luma.glsl', 'glsl_smaa_pass_1_frag_luma'],
  ['smaa_pass_1_vert.glsl', 'glsl_smaa_pass_1_vert'],
  ['smaa_pass_2_frag.glsl', 'glsl_smaa_pass_2_frag'],
  ['smaa_pass_2_vert.glsl', 'glsl_smaa_pass_2_vert'],
  ['smaa_pass_3_frag.glsl', 'glsl_smaa_pass_3_frag'],
  ['smaa_pass_3_vert.glsl', 'glsl_smaa_pass_3_vert'],
  ['xor_diff_frag.glsl', 'glsl_xor_diff_frag'],
  ['xor_diff_vert.glsl', 'glsl_xor_diff_vert'],
]

function transform(name, source) {
  let text = source.replace(/^\s*#version\s+120\s*$/m, '')

  // Emscripten's LEGACY_GL_EMULATION rewrites gl_TexCoord[i]/gl_MultiTexCoord<i>
  // inside a loop bounded by GLImmediate.MAX_TEXTURES. That counter is only set by
  // GLImmediate.init(), which runs from Browser.createContext(); the engine creates
  // its WebGL2 context directly through emscripten_webgl_create_context() so the
  // loop is a no-op and gl_TexCoord stays behind as an undeclared identifier.
  // Apply the same canonical rename here and declare the attribute/varying that the
  // emulation would have injected. Names match what libglemu links against.
  const isVertexShader = /_vert\.glsl$/.test(name)
  const isFragmentShader = /_frag\.glsl$/.test(name)
  const usesTexCoordOut = /gl_TexCoord\s*\[0\]/.test(text)
  const usesTexCoordIn = /gl_MultiTexCoord0/.test(text)

  if (usesTexCoordOut || usesTexCoordIn) {
    text = text.replace(/gl_TexCoord\s*\[0\]/g, 'v_texCoord0')

    if (isVertexShader) {
      let decls = ''

      if (usesTexCoordIn) {
        text = text.replace(/gl_MultiTexCoord0/g, 'a_texCoord0')
        decls += 'attribute vec4 a_texCoord0;\n'
      }

      decls += 'varying vec4 v_texCoord0;\n'
      text = decls + text
    } else if (isFragmentShader) {
      text = 'varying vec4 v_texCoord0;\n' + text
    }
  }

  if (name === 'kicad_vert.glsl') {
    text = text.replace(/2 \* pixelR/g, '2.0 * pixelR')
    // Emscripten rewrites gl_ModelViewProjectionMatrix to the parenthesized
    // expression (u_projection * u_modelView), which ESSL1 cannot index.
    // Bind it to a local matrix first so the sign test remains valid.
    text = text.replace(
      'vec2 s = sign( vec2( gl_ModelViewProjectionMatrix[0][0], gl_ModelViewProjectionMatrix[1][1] ) );',
      'mat4 ae_modelViewProjection = gl_ModelViewProjectionMatrix;\n    vec2 s = sign( vec2( ae_modelViewProjection[0][0], ae_modelViewProjection[1][1] ) );',
    )
  } else if (name === 'kicad_frag.glsl') {
    // The fragment shader is ESSL1 under Emscripten's legacy-GL composer. That
    // composer inserts varying declarations before the user source, which makes
    // `#extension GL_OES_standard_derivatives` illegal, and dFdx therefore
    // cannot be enabled. Use a fixed screen-space derivative for MSDF text.
    text = text.replace(
      /length\(\s*dFdx\(\s*tex\s*\)\s*\)\s*\*\s*u_fontTextureWidth\s*\/\s*4/,
      '0.1 * float( u_fontTextureWidth ) / 4.0',
    )
  }

  return text
}

mkdirSync(OUT_DIR, { recursive: true })
let definitions = '#include <string>\n'
let declarations = '#pragma once\n#include <string>\n'

for (const [file, symbol] of shaders) {
  const source = readFileSync(path.join(SHADER_DIR, file), 'utf8')
  const text = transform(file, source)
  const safe = text.replace(/\)AE"/g, ')AE" "')
  definitions += `namespace KIGFX { namespace BUILTIN_SHADERS {\n`
  definitions += `static const char ${symbol}_bytes[] = R"AE(${safe})AE";\n`
  definitions += `std::string ${symbol}( ${symbol}_bytes, sizeof( ${symbol}_bytes ) - 1 );\n`
  definitions += `} }\n`
  writeFileSync(
    path.join(OUT_DIR, `${symbol}.h`),
    `#pragma once\n#include <string>\nnamespace KIGFX { namespace BUILTIN_SHADERS { extern std::string ${symbol}; } }\n`,
    'utf8',
  )
}

writeFileSync(path.join(OUT_DIR, 'gal_shaders.cpp'), definitions, 'utf8')
console.log(`[autoeda-engine] generated ${shaders.length} GAL shader headers in ${OUT_DIR}`)
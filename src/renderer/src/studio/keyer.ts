import type { SourceFilter } from '@shared/filters'

const VERTEX = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`

/**
 * Keys on chroma alone - how far a pixel's colour is from the key colour with
 * its brightness set aside - so the shadows and highlights of a green screen
 * go with the rest of it. What survives near the edge has the key colour's
 * cast taken off by pulling it towards grey.
 */
const FRAGMENT = `
precision mediump float;
uniform sampler2D u_tex;
uniform vec2 u_key;
uniform float u_similarity;
uniform float u_smoothness;
uniform float u_spill;
varying vec2 v_uv;
vec2 chroma(vec3 c) {
  return vec2(-0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b, 0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b);
}
void main() {
  vec4 c = texture2D(u_tex, v_uv);
  float base = distance(chroma(c.rgb), u_key) - u_similarity;
  float mask = clamp(base / max(u_smoothness, 0.0001), 0.0, 1.0);
  float keep = clamp(base / max(u_spill, 0.0001), 0.0, 1.0);
  float grey = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
  gl_FragColor = vec4(mix(vec3(grey), c.rgb, keep), c.a * mask);
}`

/** The longest side a keyed picture is worked on at. */
const MAX_SIDE = 1920

function chromaOf(hex: string): [number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  const [r, g, b] = m ? [m[1], m[2], m[3]].map((v) => parseInt(v, 16) / 255) : [0, 1, 0]
  return [-0.168736 * r - 0.331264 * g + 0.5 * b, 0.5 * r - 0.418688 * g - 0.081312 * b]
}

/**
 * Removes a key colour from a picture, for a chroma key filter.
 *
 * The 2D canvas the stream is painted on cannot do this at video rate, so each
 * keyed source has a small WebGL canvas of its own that the frame is run
 * through on its way to the stream.
 */
export class Keyer {
  readonly canvas = document.createElement('canvas')
  private gl: WebGLRenderingContext | null
  private uniforms: Record<string, WebGLUniformLocation | null> = {}
  private ready = false

  constructor() {
    this.gl = this.canvas.getContext('webgl', { premultipliedAlpha: false, alpha: true })
    const gl = this.gl
    if (!gl) return
    const compile = (type: number, source: string): WebGLShader | null => {
      const shader = gl.createShader(type)
      if (!shader) return null
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null
    }
    const vertex = compile(gl.VERTEX_SHADER, VERTEX)
    const fragment = compile(gl.FRAGMENT_SHADER, FRAGMENT)
    const program = gl.createProgram()
    if (!vertex || !fragment || !program) return
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return
    gl.useProgram(program)

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    const at = gl.getAttribLocation(program, 'a_pos')
    gl.enableVertexAttribArray(at)
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0)

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1)

    for (const name of ['u_key', 'u_similarity', 'u_smoothness', 'u_spill']) {
      this.uniforms[name] = gl.getUniformLocation(program, name)
    }
    this.ready = true
  }

  /**
   * The picture with the key colour made transparent, or null when it cannot
   * be keyed - in which case the caller paints it as it is.
   */
  render(
    media: TexImageSource,
    width: number,
    height: number,
    filter: SourceFilter
  ): HTMLCanvasElement | null {
    const gl = this.gl
    if (!gl || !this.ready || gl.isContextLost() || width <= 0 || height <= 0) return null
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height))
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    if (this.canvas.width !== w) this.canvas.width = w
    if (this.canvas.height !== h) this.canvas.height = h
    try {
      gl.viewport(0, 0, w, h)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, media)
      const [cb, cr] = chromaOf(filter.keyColor ?? '#00ff00')
      gl.uniform2f(this.uniforms.u_key, cb, cr)
      gl.uniform1f(this.uniforms.u_similarity, filter.similarity ?? 0.4)
      gl.uniform1f(this.uniforms.u_smoothness, filter.smoothness ?? 0.08)
      gl.uniform1f(this.uniforms.u_spill, filter.spill ?? 0.1)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    } catch {
      // A video between frames, or a picture the GPU will not take.
      return null
    }
    return this.canvas
  }

  dispose(): void {
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext()
    this.gl = null
    this.ready = false
  }
}

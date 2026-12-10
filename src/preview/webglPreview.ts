import { IDENTITY_GRADE, type Effect, type PictureView, type Zoom } from "../model/picture";
import { frameChecksum } from "./checksum";

export type PreviewSnapshot = {
  width: number;
  height: number;
  checksum: number;
  glChecksum: number;
  pixel: [number, number, number];
};

const FULL_FRAME: PictureView = { zoom: null, effect: "none", grade: IDENTITY_GRADE, fade: 0 };

const VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vUv = vec2(aPos.x * 0.5 + 0.5, 1.0 - (aPos.y * 0.5 + 0.5));
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uTex;
uniform vec4 uCrop;
uniform int uEffect;
uniform vec3 uGrade;
uniform float uFade;
void main() {
  vec2 uv = (uCrop.x == 0.0 && uCrop.y == 0.0 && uCrop.z == 1.0 && uCrop.w == 1.0)
    ? vUv
    : clamp(uCrop.xy + vUv * uCrop.zw, 0.0, 1.0);
  vec4 color = texture(uTex, uv);
  if (uEffect == 1) {
    color.rgb *= 0.55;
  } else if (uEffect == 2) {
    float luma = dot(color.rgb, vec3(0.299, 0.587, 0.114));
    color.rgb = vec3(luma);
  } else if (uEffect == 3) {
    color.rgb = clamp(color.rgb * vec3(1.12, 1.0, 0.82), 0.0, 1.0);
  }
  if (!(uGrade.x == 0.0 && uGrade.y == 1.0 && uGrade.z == 1.0)) {
    vec3 graded = (color.rgb - 0.5) * uGrade.y + 0.5 + uGrade.x;
    float luma = dot(graded, vec3(0.299, 0.587, 0.114));
    color.rgb = clamp(mix(vec3(luma), graded, uGrade.z), 0.0, 1.0);
  }
  if (uFade > 0.0) {
    color.rgb *= clamp(1.0 - uFade, 0.0, 1.0);
  }
  fragColor = color;
}`;

export class WebGLPreview {
  private readonly gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private texture: WebGLTexture;
  private vertexBuffer: WebGLBuffer;
  private hasFrame = false;
  private view: PictureView = FULL_FRAME;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      preserveDrawingBuffer: true,
      premultipliedAlpha: false,
      alpha: true,
    });
    if (!gl) throw new Error("无法创建 WebGL2 预览");
    this.gl = gl;
    const canvasWithSpace = canvas as HTMLCanvasElement & { drawingBufferColorSpace?: string };
    if ("drawingBufferColorSpace" in canvas) canvasWithSpace.drawingBufferColorSpace = "srgb";
    this.program = createProgram(gl);
    this.texture = createTexture(gl);
    this.vertexBuffer = createQuad(gl);
    canvas.dataset.webgl = "2";
  }

  upload(width: number, height: number, rgba: Uint8Array, view: PictureView = FULL_FRAME): PreviewSnapshot {
    const gl = this.gl;
    this.resize(width, height);
    gl.viewport(0, 0, width, height);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    this.hasFrame = true;
    this.view = view;
    return this.readback(frameChecksum(rgba, width, height, "top"));
  }

  present(view: PictureView): { glChecksum: number; pixel: [number, number, number] } | null {
    if (!this.hasFrame || this.canvas.width < 2 || this.canvas.height < 2) return null;
    this.view = view;
    const shot = this.readback(0);
    return { glChecksum: shot.glChecksum, pixel: shot.pixel };
  }

  clear(): void {
    this.hasFrame = false;
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.draw();
  }

  private resize(width: number, height: number): void {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    this.program = createProgram(this.gl);
    this.texture = createTexture(this.gl);
    this.vertexBuffer = createQuad(this.gl);
    this.hasFrame = false;
  }

  destroy(): void {
    const gl = this.gl;
    gl.deleteTexture(this.texture);
    gl.deleteProgram(this.program);
    gl.deleteBuffer(this.vertexBuffer);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private draw(): void {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    const location = gl.getAttribLocation(this.program, "aPos");
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    const sampler = gl.getUniformLocation(this.program, "uTex");
    gl.uniform1i(sampler, 0);
    const crop = gl.getUniformLocation(this.program, "uCrop");
    const [x, y, w, h] = cropOf(this.view.zoom);
    gl.uniform4f(crop, x, y, w, h);
    const effect = gl.getUniformLocation(this.program, "uEffect");
    gl.uniform1i(effect, effectIndex(this.view.effect));
    const grade = gl.getUniformLocation(this.program, "uGrade");
    gl.uniform3f(grade, this.view.grade.brightness, this.view.grade.contrast, this.view.grade.saturation);
    const fade = gl.getUniformLocation(this.program, "uFade");
    gl.uniform1f(fade, this.view.fade);
    gl.clearColor(0.05, 0.06, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (this.hasFrame) gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private readback(checksum: number): PreviewSnapshot {
    const gl = this.gl;
    const width = this.canvas.width;
    const height = this.canvas.height;
    gl.viewport(0, 0, width, height);
    this.draw();
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return {
      width,
      height,
      checksum,
      glChecksum: frameChecksum(pixels, width, height, "bottom"),
      pixel: averageCenter(pixels, width, height),
    };
  }
}

function cropOf(zoom: Zoom | null): [number, number, number, number] {
  if (!zoom) return [0, 0, 1, 1];
  return [zoom.x, zoom.y, zoom.w, zoom.h];
}

function effectIndex(effect: Effect): number {
  if (effect === "dim") return 1;
  if (effect === "mono") return 2;
  if (effect === "warm") return 3;
  return 0;
}

function averageCenter(pixels: Uint8Array, width: number, height: number): [number, number, number] {
  const half = 8;
  const x0 = Math.max(0, Math.floor(width / 2) - half);
  const x1 = Math.min(width, Math.floor(width / 2) + half);
  const y0 = Math.max(0, Math.floor(height / 2) - half);
  const y1 = Math.min(height, Math.floor(height / 2) + half);
  let red = 0;
  let green = 0;
  let blue = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const index = (y * width + x) * 4;
      red += pixels[index];
      green += pixels[index + 1];
      blue += pixels[index + 2];
      count += 1;
    }
  }
  if (count === 0) return [0, 0, 0];
  return [Math.round(red / count), Math.round(green / count), Math.round(blue / count)];
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error("无法创建 WebGL 程序");
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? "link failed";
    gl.deleteProgram(program);
    throw new Error(log);
  }
  return program;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("无法创建着色器");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "compile failed";
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function createTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error("无法创建纹理");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function createQuad(gl: WebGL2RenderingContext): WebGLBuffer {
  const buffer = gl.createBuffer();
  if (!buffer) throw new Error("无法创建顶点缓冲");
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  return buffer;
}

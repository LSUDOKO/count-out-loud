/**
 * A pool of liquid with a glass lens floating on it. Each count drops into the
 * pool and sends out a ring, so the spacing of the rings is the rhythm.
 *
 * The glass is drawn by hand in WebGL. It is not Apple's Liquid Glass.
 */
const DROPS = 10;

const FRAG = `#version 300 es
precision highp float;
uniform vec2 res; uniform vec3 lens; uniform float t; uniform float drops[${DROPS}];
uniform float heat; uniform vec3 pale; uniform vec3 mid; uniform vec3 deep; uniform vec3 hot; uniform float dark;
out vec4 o;

float height(vec2 p) {
  float d = length(p), s = 0.;
  for (int i = 0; i < ${DROPS}; i++) {
    float a = drops[i];
    if (a < 0.) continue;
    float x = d - .82 - a * 1.15;
    s += exp(-x * x * 18.) * cos(x * 15.) * exp(-a * .75) * smoothstep(0., .12, a);
  }
  s += .22 * sin(p.x * 1.1 + t * .33 + 1.4 * sin(p.y * .9 - t * .21));
  s += .16 * sin(p.y * 1.7 - t * .27 + 1.2 * sin(p.x * .8 + t * .17));
  return s;
}
vec3 pool(vec2 p) {
  float swirl = .5 + .5 * sin(p.x * .7 + 1.3 * sin(p.y * .6 + t * .07) + t * .05);
  float depth = smoothstep(2.6, -.4, length(p * vec2(.8, 1.)));
  vec3 c = mix(pale, mid, clamp(depth * (.55 + .45 * swirl), 0., 1.));
  c = mix(c, deep, depth * depth * .55 * smoothstep(.35, 1., swirl));
  return mix(c, hot, heat * .55 * exp(-dot(p - vec2(.1, -.35), p - vec2(.1, -.35)) * 1.1));
}
vec3 water(vec2 p) {
  float e = .012, h = height(p);
  vec2 g = vec2(height(p + vec2(e, 0.)) - h, height(p + vec2(0., e)) - h) / e;
  vec3 c = pool(p - g * .05);
  vec3 n = normalize(vec3(-g * .16, 1.));
  float shine = pow(max(dot(n, normalize(vec3(-.42, .62, .75))), 0.), 34.);
  c += shine * mix(.5, .34, dark) * smoothstep(3.4, .6, length(p));
  c = mix(c, hot, heat * .35 * smoothstep(.25, 1., h) * smoothstep(3., 1., length(p)));
  return c;
}
void main() {
  vec2 p = (gl_FragCoord.xy - lens.xy) / lens.z;
  float d = length(p);
  vec3 c = water(p);
  float px = 1.5 / lens.z;
  float shadow = exp(-pow(max(length(p - vec2(.05, -.12)) - .93, 0.), 2.) * 26.);
  c *= 1. - .16 * shadow * smoothstep(1. - px, 1. + px, d);
  if (d < 1. + px) {
    float z = sqrt(max(1. - d * d, 0.));
    float bend = pow(1. - z, 1.6);
    vec2 q = p * (.62 + .9 * bend);
    vec3 g;
    g.r = water(q * 1.00).r; g.g = water(q * 1.012).g; g.b = water(q * 1.028).b;
    g = mix(g, pale, mix(.52, .3, dark) * z);
    float rim = pow(1. - z, 2.6);
    float top = smoothstep(.1, 1., dot(normalize(p + 1e-4), normalize(vec2(-.5, .85))));
    float bot = smoothstep(.45, 1., dot(normalize(p + 1e-4), normalize(vec2(.5, -.85))));
    g += rim * (top * .75 + bot * .4) * mix(1., .6, dark);
    g -= rim * .12;
    vec2 s = p - vec2(-.42, .58);
    g += .42 * exp(-dot(s * vec2(1., 2.6), s * vec2(1., 2.6)) * 16.) * mix(1., .5, dark);
    c = mix(c, g, smoothstep(1. + px, 1. - px, d));
  }
  o = vec4(c, 1.);
}`;

const VERT = `#version 300 es
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;

export const still = matchMedia("(prefers-reduced-motion: reduce)");
const night = matchMedia("(prefers-color-scheme: dark)");

export class Liquid {
  private gl: WebGL2RenderingContext | null;
  private at: Record<string, WebGLUniformLocation | null> = {};
  private drops: number[] = [];
  private heat = 0;
  private seen = true;
  private frame = 0;
  private colors: Record<string, number[]> = {};
  /** 0 when off target, 1 when on target. The pool warms up towards it. */
  warmth = 0;

  /** `lens` is the page element the glass sits behind. */
  constructor(private canvas: HTMLCanvasElement, private lens: HTMLElement) {
    this.gl = canvas.getContext("webgl2", { antialias: false, powerPreference: "low-power" });
    if (!this.gl || !this.build(this.gl)) {
      this.gl = null;
      canvas.remove(); // The CSS lens underneath shows instead.
      return;
    }
    document.documentElement.classList.add("has-liquid");
    this.paint();
    night.addEventListener("change", () => this.paint());
    still.addEventListener("change", () => this.wake());
    const sizes = new ResizeObserver(() => this.wake());
    sizes.observe(canvas);
    sizes.observe(lens);
    new IntersectionObserver(([e]) => {
      this.seen = e!.isIntersecting;
      this.wake();
    }).observe(canvas);
    canvas.addEventListener("webglcontextlost", () => canvas.remove());
  }

  /** One count lands in the pool. */
  drop() {
    if (still.matches) return;
    this.drops.unshift(performance.now());
    this.drops.length = Math.min(this.drops.length, DROPS);
    this.wake();
  }

  private build(gl: WebGL2RenderingContext) {
    const program = gl.createProgram()!;
    for (const [kind, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const s = gl.createShader(kind)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    for (const n of ["res", "lens", "t", "drops", "heat", "pale", "mid", "deep", "hot", "dark"]) this.at[n] = gl.getUniformLocation(program, n);
    return true;
  }

  private paint() {
    const css = getComputedStyle(document.documentElement);
    for (const n of ["pale", "mid", "deep", "hot"]) {
      const hex = css.getPropertyValue(`--${n}`).trim();
      this.colors[n] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    }
    this.wake();
  }

  private wake() {
    if (!this.frame && this.gl) this.frame = requestAnimationFrame(this.draw);
  }

  private draw = () => {
    this.frame = 0;
    const gl = this.gl!;
    if (!this.seen) return;
    const dpr = Math.min(devicePixelRatio, 1.5);
    const box = this.canvas.getBoundingClientRect();
    const [w, h] = [Math.round(box.width * dpr), Math.round(box.height * dpr)];
    if (!w || !h) return;
    if (this.canvas.width !== w || this.canvas.height !== h) [this.canvas.width, this.canvas.height] = [w, h];
    gl.viewport(0, 0, w, h);
    const l = this.lens.getBoundingClientRect();
    // With the dial hidden there is no lens to draw around.
    this.canvas.style.visibility = l.width ? "" : "hidden";
    if (!l.width) return;
    const now = performance.now();
    this.heat += (this.warmth - this.heat) * (still.matches ? 1 : 0.04);
    gl.uniform2f(this.at.res!, w, h);
    gl.uniform3f(this.at.lens!, (l.left + l.width / 2 - box.left) * dpr, h - (l.top + l.height / 2 - box.top) * dpr, (l.width / 2) * dpr);
    gl.uniform1f(this.at.t!, still.matches ? 4 : now / 1000);
    gl.uniform1fv(this.at.drops!, Array.from({ length: DROPS }, (_, i) => (this.drops[i] === undefined ? -1 : (now - this.drops[i]!) / 1000)));
    gl.uniform1f(this.at.heat!, this.heat);
    gl.uniform1f(this.at.dark!, night.matches ? 1 : 0);
    for (const n of ["pale", "mid", "deep", "hot"]) gl.uniform3fv(this.at[n]!, this.colors[n]!);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!still.matches) this.wake();
  };
}

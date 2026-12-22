export type RgbaColor = [number, number, number, number]

export function hexToRgba(input: string): RgbaColor {
  const raw = (input || '').trim()
  if (!raw || raw === 'transparent') {
    return [0, 0, 0, 0]
  }
  if (raw.startsWith('rgba(') || raw.startsWith('rgb(')) {
    const nums = raw.match(/[\d.]+/g)?.map(Number) ?? []
    const r = (nums[0] ?? 249) / 255
    const g = (nums[1] ?? 115) / 255
    const b = (nums[2] ?? 22) / 255
    const a = nums[3] !== undefined && Number.isFinite(nums[3]) ? Math.max(0, Math.min(1, nums[3])) : 1
    return [r, g, b, a]
  }
  let hex = raw.startsWith('#') ? raw.slice(1) : raw
  if (hex.length === 3 || hex.length === 4) {
    hex = hex
      .split('')
      .map((ch) => ch + ch)
      .join('')
  }
  if (hex.length === 6) {
    hex += 'ff'
  }
  if (!/^[0-9a-fA-F]{8}$/.test(hex)) {
    return [249 / 255, 115 / 255, 22 / 255, 1]
  }
  const r = parseInt(hex.slice(0, 2), 16) / 255
  const g = parseInt(hex.slice(2, 4), 16) / 255
  const b = parseInt(hex.slice(4, 6), 16) / 255
  const a = parseInt(hex.slice(6, 8), 16) / 255
  return [r, g, b, a]
}

const COMMON_GLSL = /* glsl */ `
precision mediump float;
varying vec2 v_uv;

uniform vec2 u_resolution;
uniform float u_time;
uniform float u_shape;
uniform float u_scale;
uniform float u_pxSize;
uniform vec4 u_color;
uniform vec4 u_colorBack;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float shapeField(vec2 p, float t, float shapeId) {
  float r = length(p);
  float a = atan(p.y, p.x);

  if (shapeId > 2.5) {
    // Ripple: bright expanding concentric rings with lively phase motion
    float ringWave = sin(r * 14.0 - t * 5.2) * 0.5 + 0.5;
    float pulse = 0.9 + 0.1 * sin(t * 2.8);
    float env = smoothstep(0.98 * pulse, 0.08, r);
    float core = smoothstep(0.42, 0.0, r) * (0.65 + 0.35 * sin(t * 4.4));
    return clamp(env * (0.3 + 0.7 * ringWave) + core * 0.35, 0.0, 1.0);
  }

  if (shapeId > 1.5) {
    // Swirl: bold counter-rotating spiral arms unmistakably alive at 20x20
    float rotA = a + r * 4.2 - t * 3.8;
    float rotB = a * 2.0 - r * 2.6 + t * 2.4;
    float arms = sin(rotA * 3.0) * 0.5 + 0.5;
    float crossArms = cos(rotB) * 0.5 + 0.5;
    float morph = 0.12 * sin(a * 3.0 - t * 3.2) + 0.08 * cos(a * 2.0 + t * 2.6);
    float core = smoothstep(0.94 + morph, 0.1, r);
    float eye = smoothstep(0.32, 0.0, r) * (0.55 + 0.45 * sin(t * 4.8));
    return clamp(core * (0.28 + 0.54 * arms + 0.24 * crossArms) + eye * 0.25, 0.0, 1.0);
  }

  // Sphere: breathing luminous orb with orbiting highlight and fluid flow
  float breath = 0.86 + 0.12 * sin(t * 3.1);
  vec2 flow = vec2(cos(t * 1.9), sin(t * 1.6)) * 0.65;
  float n = noise(p * 2.8 + flow * 2.2);
  float wave = sin(a * 2.0 - t * 3.4 + r * 3.2) * 0.5 + 0.5;
  float wobble = (n - 0.5) * 0.22 + (wave - 0.5) * 0.08;
  float edge = smoothstep(breath + wobble, 0.12, r);
  vec2 orbit = vec2(cos(t * 2.9), sin(t * 2.9)) * 0.34;
  float highlight = smoothstep(0.68, 0.0, length(p - orbit));
  return clamp(edge * (0.38 + 0.42 * n + 0.32 * wave) + highlight * edge * 0.52, 0.0, 1.0);
}

vec3 shadedColor(vec2 p, float density, float t) {
  vec3 base = u_color.rgb;
  vec3 warmGlow = mix(base, vec3(1.0, 0.94, 0.84), 0.56);
  vec3 deep = base * 0.68;
  vec2 orbit = vec2(cos(t * 2.9), sin(t * 2.9)) * 0.32;
  float spec = smoothstep(0.72, 0.0, length(p - orbit));
  float rim = 0.5 + 0.5 * sin(length(p) * 5.8 - t * 3.6 + atan(p.y, p.x));
  float mixAmt = clamp(density * 0.58 + spec * 0.42 + rim * 0.22, 0.0, 1.0);
  return mix(deep, warmGlow, mixAmt);
}
`

export const plainFragmentShader = /* glsl */ `
${COMMON_GLSL}

void main() {
  vec2 aspect = vec2(u_resolution.x / max(u_resolution.y, 1.0), 1.0);
  vec2 p = ((v_uv - 0.5) * 2.0 * aspect) / max(u_scale, 0.2);
  float field = shapeField(p, u_time, u_shape);
  float mask = smoothstep(0.14, 0.34, field);
  vec3 fg = shadedColor(p, field, u_time);
  gl_FragColor = mix(u_colorBack, vec4(fg, u_color.a), mask);
}
`

export const blurFragmentShader = /* glsl */ `
${COMMON_GLSL}

void main() {
  vec2 aspect = vec2(u_resolution.x / max(u_resolution.y, 1.0), 1.0);
  vec2 p = ((v_uv - 0.5) * 2.0 * aspect) / max(u_scale, 0.2);
  float field = shapeField(p, u_time, u_shape);
  float soft = pow(clamp(field, 0.0, 1.0), 1.15);
  vec3 fg = shadedColor(p, field, u_time);
  vec4 glow = vec4(fg, u_color.a * soft);
  gl_FragColor = mix(u_colorBack, glow, soft);
}
`

export const ditherFragmentShader = /* glsl */ `
${COMMON_GLSL}

float bayer4x4(vec2 pos) {
  int x = int(mod(pos.x, 4.0));
  int y = int(mod(pos.y, 4.0));
  int index = x + y * 4;
  if (index == 0) return 0.0 / 16.0;
  if (index == 1) return 8.0 / 16.0;
  if (index == 2) return 2.0 / 16.0;
  if (index == 3) return 10.0 / 16.0;
  if (index == 4) return 12.0 / 16.0;
  if (index == 5) return 4.0 / 16.0;
  if (index == 6) return 14.0 / 16.0;
  if (index == 7) return 6.0 / 16.0;
  if (index == 8) return 3.0 / 16.0;
  if (index == 9) return 11.0 / 16.0;
  if (index == 10) return 1.0 / 16.0;
  if (index == 11) return 9.0 / 16.0;
  if (index == 12) return 15.0 / 16.0;
  if (index == 13) return 7.0 / 16.0;
  if (index == 14) return 13.0 / 16.0;
  return 5.0 / 16.0;
}

void main() {
  vec2 aspect = vec2(u_resolution.x / max(u_resolution.y, 1.0), 1.0);
  vec2 p = ((v_uv - 0.5) * 2.0 * aspect) / max(u_scale, 0.2);

  // Crisp pixel grid scaled cleanly so even 20x20 loaders show fluid moving pixels
  float basePx = u_pxSize > 0.5 ? u_pxSize : 2.0;
  float minRes = min(u_resolution.x, u_resolution.y);
  float pixelSize = clamp(basePx, 1.5, max(2.0, minRes / 16.0));
  vec2 cell = floor(gl_FragCoord.xy / pixelSize);
  vec2 cellUv = ((cell + 0.5) * pixelSize) / max(u_resolution, vec2(1.0));
  vec2 pCell = ((cellUv - 0.5) * 2.0 * aspect) / max(u_scale, 0.2);

  float field = shapeField(pCell, u_time, u_shape);
  float threshold = bayer4x4(cell);

  // Rich glowing core + crisp animated Bayer pixel shimmer around the edge
  float ditherMask = step(threshold * 0.72 + 0.06, field);
  float coreGlow = smoothstep(0.06, 0.42, field) * 0.55;
  float alpha = clamp(max(ditherMask, coreGlow) * u_color.a, 0.0, 1.0);

  vec3 fg = shadedColor(p, field, u_time);
  gl_FragColor = mix(u_colorBack, vec4(fg, alpha), alpha);
}
`

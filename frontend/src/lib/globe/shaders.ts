const CAMERA = `
uniform vec3 uCam;
uniform vec3 uFwd;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uFocal;
uniform vec2 uAspect;
`

export const SPHERE_VERTEX = `#version 300 es
in vec2 aCorner;
uniform vec2 uAspect;
out vec2 vPlane;
void main() {
  vPlane = aCorner / uAspect;
  gl_Position = vec4(aCorner, 0.0, 1.0);
}`

export const SPHERE_FRAGMENT = `#version 300 es
precision highp float;
${CAMERA}
in vec2 vPlane;
out vec4 outColor;
uniform vec3 uSun;
uniform float uTime;
uniform float uRich;
uniform float uReveal;
uniform sampler2D uEarth;
uniform sampler2D uIndia;
uniform sampler2D uLights;
uniform sampler2D uWorldCloud;
uniform sampler2D uCloudA;
uniform sampler2D uCloudB;
uniform float uCloudMix;
uniform float uCloudOn;
uniform float uIndiaOn;
uniform float uWorldOn;
uniform float uNearOn;
uniform vec4 uIndiaBox;
uniform vec4 uCloudBox;
uniform sampler2D uFieldA;
uniform sampler2D uFieldB;
uniform sampler2D uPalette;
uniform float uFieldMix;
uniform float uFieldOn;
uniform vec4 uFieldBox;
uniform vec2 uFieldSize;
const float PI = 3.14159265359;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float stars(vec3 d) {
  vec3 q = d * 170.0;
  vec3 cell = floor(q);
  float h = hash(cell);
  if (h < 0.986) return 0.0;
  float away = length(fract(q) - 0.5);
  float twinkle = 0.72 + 0.28 * sin(uTime * (1.0 + h * 3.0) + h * 900.0);
  return smoothstep(0.34, 0.0, away) * twinkle * (h - 0.986) * 62.0;
}

vec2 inside(vec4 box, vec2 ll) {
  return (ll - box.xy) / (box.zw - box.xy);
}

float edge(vec2 t, float soft) {
  vec2 s = smoothstep(vec2(0.0), vec2(soft), t) * smoothstep(vec2(0.0), vec2(soft), 1.0 - t);
  return s.x * s.y;
}

float smoothField(sampler2D tex, vec2 t) {
  vec2 p = t * uFieldSize - 0.5;
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1;
  vec2 g1 = w2 + w3;
  vec2 h0 = (i - 0.5 + w1 / g0) / uFieldSize;
  vec2 h1 = (i + 1.5 + w3 / g1) / uFieldSize;
  return g0.y * (g0.x * texture(tex, vec2(h0.x, h0.y)).r + g1.x * texture(tex, vec2(h1.x, h0.y)).r)
    + g1.y * (g0.x * texture(tex, vec2(h0.x, h1.y)).r + g1.x * texture(tex, vec2(h1.x, h1.y)).r);
}

float clouds(vec2 ll, vec2 uv) {
  vec2 t = inside(uCloudBox, ll);
  float near = 0.0;
  float blend = 0.0;
  if (uNearOn > 0.5 && t.x > 0.0 && t.y > 0.0 && t.x < 1.0 && t.y < 1.0) {
    vec2 q = vec2(t.x, 1.0 - t.y);
    near = mix(texture(uCloudA, q).r, texture(uCloudB, q).r, uCloudMix);
    blend = edge(t, 0.12) * uNearOn;
  }
  float far = uWorldOn > 0.0 ? textureLod(uWorldCloud, uv, 0.0).r * uWorldOn : 0.0;
  return mix(far, near, blend);
}

void main() {
  vec3 dir = normalize(uFwd * uFocal + uRight * vPlane.x + uUp * vPlane.y);
  float b = dot(uCam, dir);
  float cc = dot(uCam, uCam);
  float disc = b * b - cc + 1.0;
  float near = sqrt(max(0.0, cc - b * b));
  vec3 sky = vec3(0.012, 0.020, 0.045) + stars(dir) * vec3(0.86, 0.92, 1.0);
  float height = max(0.0, near - 1.0);
  vec3 limb = normalize(uCam + dir * -b);
  float lit = smoothstep(-0.35, 0.45, dot(limb, uSun));
  float halo = b < 0.0 ? exp(-height * 15.0) * 0.62 + exp(-height * 60.0) * 0.55 : 0.0;
  sky += vec3(0.20, 0.47, 1.0) * halo * (0.16 + 0.84 * lit);

  float t = -b - sqrt(max(disc, 0.0));
  vec3 p = normalize(uCam + dir * t);
  float lat = asin(clamp(p.z, -1.0, 1.0));
  float lon = atan(p.y, p.x);
  vec2 uv = vec2(lon / (2.0 * PI) + 0.5, 0.5 - lat / PI);
  vec2 dx = dFdx(uv);
  vec2 dy = dFdy(uv);
  dx.x -= floor(dx.x + 0.5);
  dy.x -= floor(dy.x + 0.5);
  if (disc <= 0.0) {
    outColor = vec4(sky * uReveal, 1.0);
    return;
  }
  vec2 ll = vec2(lon, lat) * 180.0 / PI;
  vec3 ground = textureGrad(uEarth, uv, dx, dy).rgb;
  vec2 it = inside(uIndiaBox, ll);
  if (uIndiaOn > 0.0 && it.x > 0.0 && it.y > 0.0 && it.x < 1.0 && it.y < 1.0) {
    vec2 scale = vec2(360.0, 180.0) / (uIndiaBox.zw - uIndiaBox.xy);
    ground = mix(ground, textureGrad(uIndia, vec2(it.x, 1.0 - it.y), dx * scale, dy * scale).rgb, edge(it, 0.08) * uIndiaOn);
  }
  float water = smoothstep(0.02, 0.16, ground.b - ground.r);
  ground = pow(ground, vec3(0.86)) * 1.12;

  float sun = dot(p, uSun);
  float day = smoothstep(-0.14, 0.24, sun);
  vec3 dusk = vec3(1.0, 0.52, 0.26) * smoothstep(-0.16, 0.02, sun) * (1.0 - smoothstep(0.02, 0.28, sun));
  float lamp = textureGrad(uLights, uv, dx, dy).r;
  vec3 color = ground * (0.17 + 0.95 * day) * mix(vec3(0.72, 0.84, 1.25), vec3(1.0), day) + ground * dusk * 0.35;
  color += vec3(1.0, 0.74, 0.38) * lamp * (1.0 - day) * 1.25;
  vec3 mirror = reflect(-uSun, p);
  color += vec3(1.0, 0.9, 0.72) * pow(max(0.0, dot(mirror, -dir)), 42.0) * water * day * 0.42;

  if (uCloudOn > 0.0) {
    float cloud = clouds(ll, uv);
    if (uRich > 0.5) {
      vec3 east = normalize(vec3(-p.y, p.x, 0.0001));
      vec3 north = cross(p, east);
      vec2 lean = vec2(dot(uSun, east), dot(uSun, north)) * 0.55;
      float shade = clouds(ll + lean, uv + vec2(lean.x / 360.0, -lean.y / 180.0));
      color *= 1.0 - 0.38 * shade * day * uCloudOn;
      cloud *= 0.9 + 0.22 * clamp(cloud - shade, -0.5, 0.5);
    }
    vec3 white = mix(vec3(0.30, 0.37, 0.52), vec3(1.0, 1.0, 1.02), day) + dusk * 0.3;
    white = mix(white, vec3(0.93, 0.86, 1.05) * (0.5 + 0.5 * day), smoothstep(0.78, 1.0, cloud));
    color = mix(color, white, clamp(cloud * 1.05, 0.0, 0.97) * uCloudOn);
  }

  if (uFieldOn > 0.0) {
    vec2 ft = inside(uFieldBox, ll);
    if (ft.x > 0.0 && ft.y > 0.0 && ft.x < 1.0 && ft.y < 1.0) {
      vec2 grid = (ft * (uFieldSize - 1.0) + 0.5) / uFieldSize;
      float value = mix(smoothField(uFieldA, grid), smoothField(uFieldB, grid), uFieldMix);
      vec4 tint = texture(uPalette, vec2(clamp(value, 0.002, 0.998), 0.5));
      color = mix(color * mix(1.0, 0.75, tint.a * uFieldOn), tint.rgb * (0.72 + 0.28 * day), tint.a * 0.92 * edge(ft, 0.13) * uFieldOn);
    }
  }

  float facing = max(0.0, dot(p, -dir));
  float rim = pow(1.0 - facing, 3.2);
  color = mix(color, vec3(0.33, 0.60, 1.0) * (0.10 + 0.95 * day), rim * 0.72);
  float cover = smoothstep(0.0, 0.0035 * max(1.0, cc - 1.0), disc);
  outColor = vec4(mix(sky, color, cover) * uReveal, 1.0);
}`

export const LINE_VERTEX = `#version 300 es
precision highp float;
${CAMERA}
in vec2 aCorner;
in vec3 aFrom;
in vec3 aTo;
in vec4 aColor;
in float aBirth;
uniform vec2 uPixel;
uniform float uWidth;
uniform float uNow;
uniform float uLife;
out vec4 vColor;
out float vSide;

vec3 project(vec3 p) {
  vec3 v = p - uCam;
  float z = dot(v, uFwd);
  return vec3(vec2(dot(v, uRight), dot(v, uUp)) / max(z, 0.0001) * uFocal * uAspect, z);
}

void main() {
  vec3 a = project(aFrom);
  vec3 b = project(aTo);
  float seen = min(dot(aFrom, uCam), dot(aTo, uCam)) - 1.0;
  float age = uLife > 0.0 ? (uNow - aBirth) / uLife : 0.0;
  if (seen < 0.0 || age > 1.0 || age < 0.0 || a.z < 0.001 || b.z < 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 along = (b.xy - a.xy) / uPixel;
  float size = length(along);
  vec2 unit = size > 0.0001 ? along / size : vec2(1.0, 0.0);
  vec2 across = vec2(-unit.y, unit.x);
  vec2 at = mix(a.xy, b.xy, aCorner.x) + (across * aCorner.y * uWidth + unit * (aCorner.x * 2.0 - 1.0) * 0.4) * uPixel;
  vSide = aCorner.y;
  float fade = uLife > 0.0 ? (1.0 - age) * smoothstep(0.0, 0.05, age + 0.03) : 1.0;
  vColor = vec4(aColor.rgb, aColor.a * fade * smoothstep(0.0, 0.10 * min(1.0, dot(uCam, uCam) - 1.0), seen));
  gl_Position = vec4(at, 0.0, 1.0);
}`

export const LINE_FRAGMENT = `#version 300 es
precision mediump float;
in vec4 vColor;
in float vSide;
out vec4 outColor;
void main() {
  float a = vColor.a * smoothstep(1.0, 0.35, abs(vSide));
  outColor = vec4(vColor.rgb * a, a);
}`

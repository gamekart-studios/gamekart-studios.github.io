/* The 3D effects on the home page: the moving game controller at the top, the room behind the games, the direction pad
   behind the contact details, and the game pictures that tilt with the mouse. Everything is drawn here, without an outside library.
   The still pictures stay when a device cannot show 3D, or when the visitor asked for less motion or less data. */
"use strict";

(() => {
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const file = new URL(document.currentScript.src);
  if (calm.matches) return;

  /* The pictures of each game tilt towards the mouse */
  if (matchMedia("(hover: hover)").matches) for (const media of document.querySelectorAll(".media")) {
    const set = (rx, ry) => { media.style.setProperty("--rx", rx + "deg"); media.style.setProperty("--ry", ry + "deg"); };
    media.addEventListener("pointermove", event => {
      const box = media.parentElement.getBoundingClientRect(), x = (event.clientX - box.left - media.offsetLeft) / media.offsetWidth, y = (event.clientY - box.top - media.offsetTop) / media.offsetHeight;
      set((.5 - y) * 9, (x - .5) * 11);
      media.style.setProperty("--mx", x * 100 + "%"); media.style.setProperty("--my", y * 135 + "%");
    }, { passive: true });
    media.addEventListener("pointerleave", () => set(0, 0));
  }

  if (navigator.connection?.saveData || !window.WebGL2RenderingContext || !window.Worker) return;

  /* ---------- Helpers ---------- */

  const { sin, cos, min, max } = Math;
  const clamp = (v, a, b) => min(b, max(a, v));
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const overshoot = t => { t = clamp(t, 0, 1) - 1; return 1 + 2.4 * t * t * t + 1.4 * t * t; };

  /* A value that swings to its target like something on a spring */
  const spring = (stiff, damp) => ({
    x: 0, v: 0,
    to(target, dt) {
      const n = Math.ceil(dt * 120) || 1, h = dt / n;
      for (let i = 0; i < n; i++) { this.v += ((target - this.x) * stiff - this.v * damp) * h; this.x += this.v * h; }
      return this.x;
    },
  });

  /* 4x4 matrices, column by column. place: move, turn around z, x and y, then scale. */
  const place = (x, y, z, rx = 0, ry = 0, rz = 0, s = 1) => {
    const a = cos(rx), b = sin(rx), c = cos(ry), d = sin(ry), e = cos(rz), f = sin(rz);
    return [(e * c - f * b * d) * s, (f * c + e * b * d) * s, -a * d * s, 0, -f * a * s, e * a * s, b * s, 0, (e * d + f * b * c) * s, (f * d - e * b * c) * s, a * c * s, 0, x, y, z, 1];
  };
  const mul = (a, b) => {
    const o = [];
    for (let c = 0; c < 16; c += 4) for (let r = 0; r < 4; r++) o[c + r] = a[r] * b[c] + a[r + 4] * b[c + 1] + a[r + 8] * b[c + 2] + a[r + 12] * b[c + 3];
    return o;
  };

  /* ---------- Surfaces ---------- */

  const color = hex => [1, 3, 5].map(i => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2);
  /* shade: from which place to which place a part gets darker, along x, y and z */
  const skin = (hex, rough, shine, { kind = 0, mark = hex, axis = 2, shade } = {}) => {
    const s = [0, 0, 0, 1];
    if (shade) { s[axis] = 1 / (shade[1] - shade[0]); s[3] = -shade[0] * s[axis]; }
    return { color: color(hex), mark: color(mark), rough, shine, kind, shade: s };
  };
  const BODY = 1, PLUS = 2, PAD_WELL = 3, BUTTON_WELL = 4, STICK_WELL = 5;
  const SKIN = {
    body: skin("#7a45f0", .34, 1.1, { kind: BODY, mark: "#4a20b2" }),
    trigger: skin("#6236de", .24, 1.3, { axis: 1, shade: [-6, 46] }),
    padWell: skin("#451da8", .5, .7, { kind: PAD_WELL }),
    buttonWell: skin("#451da8", .5, .7, { kind: BUTTON_WELL }),
    plus: skin("#f6f8ff", .2, 1.2, { kind: PLUS, mark: "#a3b6ee", shade: [-16, 4] }),
    pinkButton: skin("#ff7fb2", .09, 1.7, { shade: [-20, 6] }),
    blueButton: skin("#62bdff", .09, 1.7, { shade: [-20, 6] }),
    base: skin("#33157a", .3, 1, { kind: STICK_WELL, shade: [-34, 2] }),
    stick: skin("#4f2bb4", .5, 1, { shade: [6, 40] }),
    dark: skin("#3f1b9e", .3, 1, { shade: [-9, 2] }),
    pink: skin("#ff7fb2", .26, 1.3),
    blue: skin("#5cb6ff", .26, 1.3),
    ice: skin("#f1f4ff", .28, 1.2),
    violet: skin("#8456f5", .26, 1.4),
    pad: skin("#3a1a80", .8, .25),
  };

  /* The four looks of the games section, one after the other: large shape and its colour, wall, light behind the pictures */
  const LOOKS = [["bigRing", "#4c22a6", "#2e1468", "#ff6fae"], ["bigPlay", "#43279e", "#28186d", "#5aa8ff"], ["bigStar", "#5c229c", "#3a1466", "#b36bff"], ["bigHeart", "#42299f", "#261a6f", "#6cb4ff"]]
    .map(([shape, body, wall, glow], i) => ({ shape, look: skin(body, .7, .35), wall: color(wall), glow: color(glow), turn: i === 1 ? -Math.PI / 2 : 0 }));

  /* ---------- Programs for the graphics chip ---------- */

  const VERTEX = `#version 300 es
    layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aNor;
    uniform mat4 uView, uModel; uniform vec3 uLamp;
    out vec3 vPos, vNor, vObj, vToLamp;
    void main() {
      vec4 world = uModel * vec4(aPos, 1.);
      vPos = world.xyz; vNor = mat3(uModel) * aNor; vObj = aPos;
      vToLamp = (uLamp - vPos) * mat3(uModel);  // the way to the lamp, seen from the part itself
      gl_Position = uView * world;
    }`;

  const FRAGMENT = `#version 300 es
    precision highp float;
    in vec3 vPos, vNor, vObj, vToLamp;
    uniform vec3 uEye, uLamp, uColor, uMark;
    uniform vec4 uLook, uShade;  // uLook: roughness, shine, soft edge, haze
    uniform float uGlow;
    uniform vec3 uSpots[3], uGlows[3];  // coloured lights: place and colour
    uniform int uKind;
    out vec4 outColor;

    float line(float d, float width) { float w = fwidth(d) + .001; return 1. - smoothstep(width - w, width + w, abs(d)); }
    float fill(float d) { float w = fwidth(d) + .001; return 1. - smoothstep(-w, w, d); }

    // How much of a light panel is seen when looking in one direction
    float panel(vec3 d, vec3 to, vec3 side, vec2 size, float blur) {
      float z = dot(d, to);
      vec2 p = abs(vec2(dot(d, side), dot(d, cross(to, side)))) / max(z, .001) - size;
      vec2 m = 1. - smoothstep(-blur, blur, p);
      return step(0., z) * m.x * m.y;
    }

    // A small photo studio: one large lamp at the upper left, a cool strip on the right and a pink one low on the left
    vec3 studio(vec3 d, vec3 lamp, float rough) {
      float blur = .03 + rough * .9, spread = 1. + rough * 4.;
      vec3 c = mix(vec3(.02, .008, .08), vec3(.2, .11, .62), smoothstep(-.6, 1., d.y));
      c += vec3(1., .97, 1.) * 9. / spread * panel(d, lamp, normalize(vec3(lamp.z, 0., -lamp.x)), vec2(.4, .24), blur);
      c += vec3(.42, .46, 1.) * 5. / (spread * spread) * panel(d, normalize(vec3(.95, .05, .12)), vec3(0., 1., 0.), vec2(1.2, .13), blur);
      c += vec3(1., .3, .62) * 3. / spread * panel(d, normalize(vec3(-.8, -.5, .1)), normalize(vec3(-.5, .8, 0.)), vec2(.9, .12), blur);
      return c;
    }

    // Distance to the parts that stand above this one, for their shadows
    float above(vec2 p) {
      if (uKind == ${BODY}) return length(vec2(abs(p.x) - 104., p.y + 34.)) - 48.;
      if (uKind == ${STICK_WELL}) return length(p) - 48.;
      p = abs(p); p = p.y > p.x ? p.yx : p;
      if (uKind == ${BUTTON_WELL}) return length(p - vec2(47., 0.)) - 27.;
      vec2 q = p - vec2(64., 22.); float k = max(q.x, q.y);
      return sign(k) * length(max(k > 0. ? q : vec2(22. - p.x, -k), 0.));
    }

    void main() {
      vec3 n = normalize(vNor), v = normalize(uEye - vPos), base = uColor;
      vec2 at = vObj.xy, tilt = vToLamp.xy / max(vToLamp.z, .1);
      float rough = uLook.x, shine = uLook.y, open = mix(.14, 1., smoothstep(0., 1., dot(vObj, uShade.xyz) + uShade.w)), lit = 1.;

      if (uKind == ${BODY}) {
        vec2 side = vec2(abs(at.x), at.y);
        float middle = -62. * pow(smoothstep(285., 590., 330. - at.y), 1.6);
        if (vObj.z > middle + 8.) {
          // Round openings for the controls, with a soft shade where parts touch the body
          float opening = min(min(length(side - vec2(226., 94.)) - 84., length(side - vec2(104., -34.)) - 59.), length(side - vec2(0., 52.)) - 22.);
          if (opening < 0.) discard;
          float keys = length(vec2(max(abs(side.x - 42.) - 14., 0.), at.y - 131.)) - 9.;
          open *= 1. - .5 * exp(-max(opening - 7., 0.) / 7.) - .35 * exp(-max(keys, 0.) / 4.);
          lit = smoothstep(-6., 12., min(above(at + tilt * 14.), above(at + tilt * 24.)));
        }
        // Dark hand grips with small dots and a fine groove around them, and the seam between the front and back shell
        float grip = (length((side - vec2(430., -200.)) / vec2(218., 200.)) - 1.) * 205., hold = fill(grip);
        vec2 dots = fract(vec2(at.x + at.y, at.x - at.y) / 13.) - .5;
        base = mix(base, uMark, hold);
        base *= 1. - .3 * hold * clamp(1.6 - fwidth(at.x) * 1.1, 0., 1.) * fill(length(dots) * 13. - 2.1) * smoothstep(-8., -34., grip);
        rough = mix(rough, .5, hold); shine = mix(shine, .8, hold);
        open *= 1. - .6 * max(line(grip, 1.1), line(vObj.z - middle, 1.1));
      } else if (uKind == ${PLUS}) {
        // Arrows on the direction pad
        vec2 p = abs(at); p = p.x > p.y ? p.yx : p;
        float arrow = max(38.5 - p.y, (p.x - (52. - p.y) * .69) * .823) - 1.2;
        base = mix(base, uMark, fill(arrow) * step(6., vObj.z));
      } else if (uKind == ${STICK_WELL}) {
        lit = smoothstep(-4., 10., min(above(at + tilt * 10.), above(at + tilt * 20.)));
      } else if (uKind != 0) {
        float shade = 99.;
        for (float h = 2.; h < 23.; h += 2.5) shade = min(shade, above(at + tilt * h));
        lit = smoothstep(-4., 7., shade);
        open *= mix(.4, 1., smoothstep(-6., 16., above(at)));
      }

      vec3 lamp = uLamp - vPos;
      float near = 1.62e6 / dot(lamp, lamp), facing = max(dot(n, v), 0.);
      lamp = normalize(lamp);
      vec3 light = vec3(1., .96, .98) * 1.12 * pow(near, 1.15) * max(dot(n, lamp) * .92 + .08, 0.) * lit;
      light += mix(vec3(.16, .07, .34), vec3(.42, .34, .82), n.y * .5 + .5) * .5 * open;
      light += vec3(.22, .5, 1.) * .3 * max(dot(n, normalize(vec3(.9, -.1, .3))), 0.) * open;
      for (int i = 0; i < 3; i++) {
        vec3 way = uSpots[i] - vPos;
        float far = dot(way, way), reach = 1. / (1. + far / 2.2e5);
        light += uGlows[i] * reach * reach * max(dot(n, way), 0.) / sqrt(far + 1.) * open;
      }
      float fresnel = .045 + .8 * pow(1. - facing, 5.);
      vec3 c = base * light + studio(reflect(-v, n), lamp, rough) * fresnel * shine * open * mix(.35, 1., lit) + base * uGlow;

      // Keep bright spots soft instead of cutting them off, then let far pieces fade into the background
      c = mix(c, 1. - .45 * exp(-(c - .55) / .45), step(.55, c));
      c = mix(c, vec3(.03, .009, .14), uLook.w * .7) * mix(vec3(1.), vec3(.86, .78, 1.), uLook.w);
      float alpha = uLook.z > 0. ? smoothstep(0., uLook.z, facing) : 1.;
      outColor = vec4(pow(c, vec3(1. / 2.2)) * alpha, alpha);
    }`;

  const SHADOW_VERTEX = `#version 300 es
    layout(location = 0) in vec2 aPos;
    uniform mat4 uView, uModel; uniform vec4 uMap;  // columns, rows, step, half height
    out vec2 vAt;
    void main() {
      vAt = aPos * vec2((uMap.x - 1.) * uMap.z, uMap.w);
      gl_Position = uView * uModel * vec4(vAt, 0., 1.);
    }`;

  const SHADOW_FRAGMENT = `#version 300 es
    precision highp float;
    in vec2 vAt; uniform vec4 uMap; uniform vec3 uFade; uniform sampler2D uTex;
    out vec4 outColor;
    void main() {
      vec2 uv = (vec2(abs(vAt.x), vAt.y + uMap.w) / uMap.z + .5) / uMap.xy;
      float a = smoothstep(uFade.x, uFade.y, texture(uTex, uv).r) * uFade.z;
      a = max(a + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 128. * step(.002, a), 0.);  // hides colour steps
      outColor = vec4(vec3(.055, .02, .16) * a, a);
    }`;

  /* The wall behind the games, with raised controller symbols that slowly breathe */
  const WALL_VERTEX = `#version 300 es
    layout(location = 0) in vec2 aPos;
    uniform mat4 uView; uniform vec4 uWall;  // half width, half height, depth, how far the page has moved
    out vec3 vPos; out float vUp;
    void main() {
      vPos = vec3(aPos * uWall.xy, uWall.z); vUp = aPos.y * .5 + .5;
      gl_Position = uView * vec4(vPos, 1.);
    }`;

  const WALL_FRAGMENT = `#version 300 es
    precision highp float;
    in vec3 vPos; in float vUp;
    uniform vec3 uLamp, uTint[3], uSpots[3], uGlows[3];
    uniform vec4 uWall; uniform float uTime;
    out vec4 outColor;

    // Distance to the edge of a plus, a ring, a triangle or a dot
    float symbol(vec2 p, float kind) {
      if (kind < .34) { p = abs(p); p = p.y > p.x ? p.yx : p; return length(max(p - vec2(31., 8.), 0.)) - 7.; }
      if (kind < .62) return abs(length(p) - 28.) - 9.;
      if (kind < .86) {
        p.x = abs(p.x) - 23.; p.y += 13.3;
        if (p.x + 1.732 * p.y > 0.) p = vec2(p.x - 1.732 * p.y, -1.732 * p.x - p.y) / 2.;
        p.x -= clamp(p.x, -46., 0.);
        return -length(p) * sign(p.y) - 11.;
      }
      return length(p) - 15.;
    }

    void main() {
      vec2 p = vPos.xy - vec2(0., uWall.w), size = vec2(230., 200.);
      float row = floor(p.y / size.y);
      p.x += mod(row, 2.) * size.x * .5;
      vec2 cell = vec2(floor(p.x / size.x), row), q = p - (cell + .5) * size;
      float chance = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453), kind = fract(chance * 7.31), a = chance * 6.283;
      mat2 turn = mat2(cos(a), sin(a), -sin(a), cos(a));
      float rise = .55 + .45 * sin(uTime * .9 + cell.x * .8 - cell.y * .6), d = symbol(turn * q, kind);

      // Rounded edge of the symbol, and its shadow on the wall
      vec2 lean = vec2(0.);
      if (abs(d + 2.) < 7.) {
        float up = (d + 9.) / 14.;
        lean = vec2(symbol(turn * (q + vec2(.8, 0.)), kind) - symbol(turn * (q - vec2(.8, 0.)), kind), symbol(turn * (q + vec2(0., .8)), kind) - symbol(turn * (q - vec2(0., .8)), kind)) / 1.6 * up * (1. - up) * 4.4 * rise;
      }
      float shade = 1. - .34 * rise * (1. - smoothstep(-12., 14., symbol(turn * (q - vec2(9., -11.) * (.4 + rise)), kind))) * smoothstep(-4., 4., d);
      shade *= 1. + .16 * rise * (1. - smoothstep(-6., 2., d));

      vec3 n = normalize(vec3(lean, 1.)), way = uLamp - vPos, tint = vUp > .5 ? mix(uTint[1], uTint[0], vUp * 2. - 1.) : mix(uTint[2], uTint[1], vUp * 2.);
      vec3 c = tint * (.5 + 1.5 * pow(4.2e6 / dot(way, way), 1.2) * max(dot(n, normalize(way)), 0.));
      for (int i = 0; i < 3; i++) {
        way = uSpots[i] - vPos;
        float far = dot(way, way), reach = 1. / (1. + far / 2.2e5);
        c += (tint * 1.6 + .035) * uGlows[i] * reach * reach * max(dot(n, way), 0.) / sqrt(far + 1.);
      }
      c = pow(c * shade, vec3(1. / 2.2)) + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 160.;  // hides colour steps
      outColor = vec4(c, 1.);
    }`;

  /* ---------- One moving picture ---------- */

  /* Adds a canvas to a section, keeps its size right and draws only while it can be seen */
  function stage(host, models, build, { holder = host, more = [] } = {}) {
    const canvas = document.createElement("canvas");
    canvas.className = "scene";
    canvas.setAttribute("aria-hidden", "true");
    const gl = canvas.getContext("webgl2", { powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
    if (!gl) return;

    const link = (vertex, fragment) => {
      const program = gl.createProgram();
      for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      return program;
    };
    const programs = [[VERTEX, FRAGMENT], [SHADOW_VERTEX, SHADOW_FRAGMENT], ...more].map(source => link(...source)), [solid, flat, back] = programs;
    const later = gl.getExtension("KHR_parallel_shader_compile");
    const uniforms = program => Object.fromEntries(Array.from({ length: gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) },
      (_, i) => gl.getActiveUniform(program, i).name).map(name => [name.replace("[0]", ""), gl.getUniformLocation(program, name)]));
    const upload = (type, data) => { gl.bindBuffer(type, gl.createBuffer()); gl.bufferData(type, data, gl.STATIC_DRAW); };

    const shapes = {}, shadows = {};
    let square;
    const useSquare = () => {
      if (square) return gl.bindVertexArray(square);
      gl.bindVertexArray(square = gl.createVertexArray());
      upload(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    };
    const shapeOf = name => {
      if (shapes[name]) return shapes[name];
      const { data, index } = models.shapes[name], vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      upload(gl.ARRAY_BUFFER, data); upload(gl.ELEMENT_ARRAY_BUFFER, index);
      for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12); }
      return shapes[name] = { vao, count: index.length };
    };
    const shadowOf = name => {
      if (shadows[name]) return shadows[name];
      const map = models.shadows[name], texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, map.w, map.h, 0, gl.RED, gl.UNSIGNED_BYTE, map.data);
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
      return shadows[name] = { texture, map };
    };

    let u, w, behind, scene, sized = false, seen = false, running = false, last = 0, time = 0, quality = 1, slow = [];

    /* Drawing tools for the scenes */
    const tools = {
      host, canvas, at: models.at,
      camera({ x, y, distance, wide, high, lamp }) {
        const far = 7000, near = 200, a = (far + near) / (far - near), b = -2 * far * near / (far - near);
        const view = [distance / wide, 0, 0, 0, 0, distance / high, 0, 0, -x / wide, -y / high, -a, -1, 0, 0, a * distance + b, distance];
        if (back) { gl.useProgram(back); gl.uniformMatrix4fv(behind.uView, false, view); gl.uniform3fv(behind.uLamp, lamp); }
        gl.useProgram(flat); gl.uniformMatrix4fv(w.uView, false, view);
        gl.useProgram(solid); gl.uniformMatrix4fv(u.uView, false, view); gl.uniform3f(u.uEye, x, y, distance); gl.uniform3fv(u.uLamp, lamp);
      },
      shadow(name, model, from, to, strength) {
        const { texture, map } = shadowOf(name);
        gl.useProgram(flat); gl.depthMask(false); gl.disable(gl.CULL_FACE);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniformMatrix4fv(w.uModel, false, model); gl.uniform4f(w.uMap, map.w, map.h, map.step, map.y1); gl.uniform3f(w.uFade, from, to, strength);
        useSquare(); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.useProgram(solid); gl.depthMask(true); gl.enable(gl.CULL_FACE);
      },
      /* Up to three coloured lights: [place, colour]. On the wall they shine from closer to it. */
      lights(list, closer) {
        const glows = list.flatMap(([, glow]) => glow);
        gl.useProgram(back); gl.uniform3fv(behind.uSpots, list.flatMap(([[x, y, z]]) => [x, y, z - closer])); gl.uniform3fv(behind.uGlows, glows);
        gl.useProgram(solid); gl.uniform3fv(u.uSpots, list.flatMap(([spot]) => spot)); gl.uniform3fv(u.uGlows, glows);
      },
      wall({ x, y, distance, wide, high }, depth, moved, tints, t) {
        const far = (distance - depth) / distance;
        gl.useProgram(back);
        gl.uniform4f(behind.uWall, wide * far + Math.abs(x) + 20, high * far + Math.abs(y) + 20, depth, moved); gl.uniform3fv(behind.uTint, tints.flat()); gl.uniform1f(behind.uTime, t);
        useSquare(); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.useProgram(solid);
      },
      draw(name, model, look, { glow = 0, soft = 0, haze = 0 } = {}) {
        const shape = shapeOf(name);
        gl.uniformMatrix4fv(u.uModel, false, model);
        gl.uniform3fv(u.uColor, look.color); gl.uniform3fv(u.uMark, look.mark); gl.uniform4fv(u.uShade, look.shade);
        gl.uniform4f(u.uLook, look.rough, look.shine, soft, haze); gl.uniform1f(u.uGlow, glow); gl.uniform1i(u.uKind, look.kind);
        gl.bindVertexArray(shape.vao); gl.drawElements(gl.TRIANGLES, shape.count, gl.UNSIGNED_SHORT, 0);
      },
    };

    /* Goes back to the still picture */
    const stop = () => { seen = false; watch.disconnect(); fit.disconnect(); host.classList.remove("is-3d"); canvas.remove(); };

    const frame = now => {
      if (!seen) {
        // Out of sight: stop, and give the memory back until it is needed again
        running = sized = false; canvas.width = canvas.height = 1;
        return;
      }
      requestAnimationFrame(frame);
      if (now - last < 9) return;  // very fast screens: every second picture is enough, and saves battery
      if (!u) {
        // Wait until the graphics chip has prepared the programs, so the page never stalls
        if (later && !programs.every(p => gl.getProgramParameter(p, later.COMPLETION_STATUS_KHR))) return;
        if (!programs.every(p => gl.getProgramParameter(p, gl.LINK_STATUS))) return stop();
        [u, w, behind] = programs.map(uniforms);
        gl.enable(gl.SCISSOR_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE);
        scene = build(tools);
        last = now;
      }
      const gap = (now - last) / 1000, dt = clamp(gap, 0, .05);
      last = now;
      if (document.querySelector("dialog[open]")) return;

      if (gap > 0 && gap < .25) slow.push(gap);
      if (slow.length === 45) {
        // Slow device: draw fewer pixels, and go back to the still picture if that does not help
        const usual = slow.sort((a, b) => a - b)[22];
        slow = [];
        if (usual > .038) { if (quality < .5) return stop(); quality *= .7; sized = false; }
      }
      if (!sized) {
        const W = canvas.clientWidth, H = canvas.clientHeight, ratio = min(devicePixelRatio || 1, 2, Math.sqrt(3.2e6 / (W * H))) * quality;
        canvas.width = Math.round(W * ratio); canvas.height = Math.round(H * ratio);
        gl.viewport(0, 0, canvas.width, canvas.height);
        scene.layout(W, H);
        sized = true;
      }
      // Draw only the part that is in the window, and a little more for fast scrolling
      const box = canvas.getBoundingClientRect(), k = canvas.height / box.height, spare = innerHeight * .3;
      const from = clamp(-box.top - spare, 0, box.height), to = clamp(innerHeight - box.top + spare, 0, box.height);
      gl.scissor(0, Math.floor((box.height - to) * k), canvas.width, Math.ceil((to - from) * k));
      time += dt;
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      scene.draw(time, dt);
      host.classList.add("is-3d");
    };

    const watch = new IntersectionObserver(entries => {
      seen = entries[entries.length - 1].isIntersecting;
      if (seen && !running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
    });
    const fit = new ResizeObserver(() => { sized = false; });
    canvas.addEventListener("webglcontextlost", stop);
    calm.addEventListener("change", stop);
    holder.append(canvas);
    watch.observe(host); fit.observe(host); fit.observe(canvas);
  }

  /* Where the mouse or finger is over a section, from -1 to 1. A finger lets go again, a mouse stays.
     On phones that allow it, tilting the phone works too. */
  function follow(host, tapped, frame = host) {
    const p = { x: 0, y: 0, tx: 0, ty: 0, until: 0, level: null };
    const aim = event => {
      const box = frame.getBoundingClientRect();
      p.tx = clamp((event.clientX - box.left) / box.width * 2 - 1, -1, 1);
      p.ty = clamp(1 - (event.clientY - box.top) / box.height * 2, -1, 1);
      p.until = event.pointerType === "mouse" ? Infinity : performance.now() + 1600;
    };
    addEventListener("pointermove", event => { if (event.pointerType === "mouse") aim(event); }, { passive: true });
    document.documentElement.addEventListener("pointerleave", () => { p.until = 0; });
    host.addEventListener("pointerdown", event => {
      if (event.button || event.target.closest("a, button")) return;
      aim(event);
      const box = host.getBoundingClientRect();
      tapped?.(event.clientX - box.left, event.clientY - box.top);
    }, { passive: true });
    addEventListener("deviceorientation", ({ beta, gamma }) => {
      if (beta === null || gamma === null || performance.now() < p.until) return;
      // However the phone is held becomes "level" after a moment
      p.level ??= [gamma, beta];
      p.level[0] += (gamma - p.level[0]) * .012; p.level[1] += (beta - p.level[1]) * .012;
      p.lean = [clamp((gamma - p.level[0]) / 16, -1, 1), clamp((p.level[1] - beta) / 16, -1, 1)];
    });
    p.update = dt => {
      const [x, y] = performance.now() < p.until ? [p.tx, p.ty] : p.lean || [0, 0], ease = 1 - Math.exp(-dt * 4.5);
      p.x += (x - p.x) * ease; p.y += (y - p.y) * ease;
    };
    return p;
  }

  /* ---------- Floating game pieces ---------- */

  /* Each piece: shape, surface, place on the screen, depth, size, soft edge. Places are measured from "home" in controller units.
     "middle" is where the viewer looks from. */
  function floating(list, home, middle = home) {
    const pieces = list.map(([shape, look, x, y, z, size, soft = 0], i) => (
      { shape, look: SKIN[look], x, y, z, size, soft, seed: i * 2.399, slide: [spring(14, 3.2), spring(14, 3.2)], spin: spring(5, 2.2) }
    )).sort((a, b) => a.z - b.z);
    return {
      /* Pushes everything away from a point */
      push(x, y, force) {
        for (const p of pieces) {
          const dx = p.x - x, dy = p.y - y, far = Math.hypot(dx, dy) || 1, power = force / (1 + far / 420);
          p.slide[0].v += dx / far * power; p.slide[1].v += dy / far * power; p.spin.v += power * .012 * (p.seed % 2 > 1 ? 1 : -1);
        }
      },
      /* Makes everything turn, for example while scrolling */
      stir(force) { for (const p of pieces) p.spin.v += force * (p.seed % 2 > 1 ? 1 : -1); },
      /* "space" may shrink a piece that has no room: place, depth and radius in, part of its size out */
      draw({ draw }, t, dt, { distance, wide }, front, space = () => 1) {
        pieces.forEach((p, i) => {
          if (p.z > 0 !== front || Math.abs(home.x + p.x) > wide + 90) return;
          // At the start the pieces fly out from behind "home" to their own places. Those further away just grow.
          const go = overshoot((t - .35 - i * .06) / 1.5), way = Math.abs(p.x) > 600 ? 1 : go, stretch = (distance - p.z) / distance, s = p.seed, turn = p.spin.to(0, dt);
          const x = (p.x + p.slide[0].to(0, dt) + 12 * sin(t * .37 + s)) * way, y = (p.y + p.slide[1].to(0, dt) + 17 * sin(t * .53 + s * 1.7)) * way;
          const px = middle.x + (home.x + x - middle.x) * stretch, py = home.y + y * stretch, free = space(px, py, p.z, 56 * p.size * stretch);
          if (go <= 0 || free <= 0) return;
          draw(p.shape, place(px, py, p.z,
            .35 * sin(t * .43 + s) + turn * .4, .6 * sin(t * .31 + s * 1.3) + turn, .3 * sin(t * .27 + s * 2.1), p.size * go * free * stretch), p.look,
            { soft: p.soft, haze: clamp(-p.z / 1900, 0, .55) });
        });
      },
    };
  }

  /* Pieces that jump out towards the viewer, turn and fall */
  function jumping() {
    const list = [];
    return {
      add(shape, look, from, t) { list.push({ shape, look, from, born: t }); if (list.length > 9) list.shift(); },
      draw({ draw }, t, where) {
        for (const { shape, look, from, born } of list) {
          const age = t - born, seed = born * 7, side = sin(seed);
          if (age > 2.2) continue;
          const [x, y, z] = where(from);
          draw(shape, place(x + side * 150 * age, y + 420 * age - 400 * age * age, z + 230 * age, .5 * sin(age * 2 + seed), age * 2.6, side * age, .62 * overshoot((age + .06) / .4)), SKIN[look]);
        }
      },
    };
  }

  /* ---------- The controller ---------- */

  function controller(tools) {
    const { host, at, draw, shadow, camera } = tools, picture = host.querySelector(".hero-pad"), home = { x: 0, y: 0 }, DISTANCE = 1700;
    let scale = 1, roll = 0, wide = 1, high = 1, height = 1, clock = 0, beat = 0, light = 0, pieces, body;

    const [[lx, ly], [bx, by]] = at.wells;
    const CONTROLS = {
      up: [lx, ly + 44], down: [lx, ly - 44], left: [lx - 44, ly], right: [lx + 44, ly],
      x: [bx, by + 47], a: [bx + 47, by], b: [bx, by - 47], y: [bx - 47, by], l: at.sticks[0], r: at.sticks[1], home: at.home,
    };
    const BUTTONS = [["x", "blue", "star"], ["a", "pink", "heart"], ["b", "blue", "ring"], ["y", "pink", "ball"]];
    const pressed = BUTTONS.map(() => spring(1100, 42)), pad = [spring(900, 38), spring(900, 38)], kick = [spring(90, 7), spring(90, 7)];
    const sticks = at.sticks.map(() => [spring(260, 22), spring(260, 22)]), held = {}, pops = jumping();

    /* The controller plays by itself: first the famous cheat code, then freely. [second, control] */
    const LOOP = 15.5;
    const TUNE = "up up down down left right left right b a".split(" ").map((name, i) => [2.2 + i * .44, name]);
    TUNE.push([8.6, "x"], [9.5, "y"], [10.6, "a"], [11.3, "b"], [12.6, "x"], [12.9, "a"]);

    function hit(name, strong = 1) {
      const [x, y] = CONTROLS[name], button = BUTTONS.find(b => b[0] === name);
      held[name] = clock + .17; light = 1;
      kick[0].v -= y * .0042 * strong; kick[1].v += x * .0036 * strong;
      pieces.push(x, y, button ? 70 : 26);
      if (button) pops.add(button[2], button[1], [x, y], clock);
    }

    /* A tap or click presses the nearest control */
    const pointer = follow(host, (x, y) => {
      if (!body) return;
      let best = 62, name;
      for (const [key, [cx, cy]] of Object.entries(CONTROLS)) {
        const [px, py, pz] = mul(body, place(cx, cy, at.wellZ)).slice(12), k = DISTANCE / (DISTANCE - pz);
        const far = Math.hypot(home.x + (px - home.x) * k + wide - x / scale, high - home.y - (py - home.y) * k - y / scale);
        if (far < best) { best = far; name = key; }
      }
      if (name) hit(name, 1.8);
    });

    return {
      /* Puts the 3D controller exactly where the still picture is */
      layout(W, H) {
        const box = host.getBoundingClientRect(), pic = picture.getBoundingClientRect(), m = new DOMMatrix(getComputedStyle(picture).transform);
        height = H; scale = picture.offsetWidth / 940; roll = -Math.atan2(m.b, m.a); wide = W / 2 / scale; high = H / 2 / scale;
        // The middle of the controller is a little up and left of the middle of the picture
        home.x = (pic.left + pic.width / 2 - box.left) / scale - (m.a * 20 + m.c * 10) - wide;
        home.y = high - (pic.top + pic.height / 2 - box.top) / scale + (m.b * 20 + m.d * 10);
        // None of the places are behind the words
        pieces = floating(matchMedia("(max-width: 960px)").matches ? [
          ["ring", "blue", -352, 212, -420, .8], ["star", "ice", 24, 246, -420, .66], ["ball", "pink", 384, 250, -380, .55],
          ["heart", "pink", 352, -262, -300, .9], ["cross", "violet", -12, -238, -360, .85], ["ball", "blue", 178, -300, -620, .5],
        ] : [
          ["ring", "blue", -430, 292, -420, 1], ["star", "ice", 10, 322, -420, .95], ["ball", "pink", 322, 325, -420, .8],
          ["heart", "pink", -458, -288, -330, 1.05], ["cross", "violet", 40, -305, -420, .95], ["ring", "violet", 440, -285, -520, .85],
          ["star", "violet", -800, 300, -900, .7], ["cross", "blue", -870, -322, -900, .62], ["ball", "violet", -220, 330, -800, .5],
          ["cross", "ice", 600, 150, -640, .75], ["ball", "blue", 690, -120, -800, .8],
          ["ring", "violet", -1330, 130, -700, .9], ["ball", "pink", -1290, -240, -560, .7], ["star", "blue", -1520, -60, -900, .8],
        ], home);
      },

      draw(t, dt) {
        const before = beat;
        clock = t; beat = t % LOOP;
        for (const [second, name] of TUNE) if (before < second && beat >= second) { hit(name); if (name === "a" && second < 7) pieces.push(0, 0, 420); }
        const down = name => held[name] > t ? 1 : 0;

        pointer.update(dt);
        const wake = smooth(.2, 1.8, t), gone = clamp(-host.getBoundingClientRect().top / height, 0, 1);
        const rx = kick[0].to(0, dt) + wake * .11 * sin(t * .62 + .6) - pointer.y * .2 + gone * .55;
        const ry = kick[1].to(0, dt) + wake * (.24 * sin(t * .5) + .05 * sin(t * 1.3)) + pointer.x * .3;
        const rz = roll + wake * .03 * sin(t * .41), lift = wake * 9 * sin(t * .8) - gone * 60;
        const eye = { x: home.x + pointer.x * 90, y: home.y + pointer.y * 60, distance: DISTANCE, wide, high, lamp: [home.x - 540, home.y + 790, 850] };
        camera(eye);

        shadow("controller", place(home.x + 46 - ry * 90, home.y + lift * .6 - 62 + rx * 70, -150, rx * .5, ry * .5, rz), .3, .85, .75);
        pieces.draw(tools, t, dt, eye, false);

        body = place(home.x, home.y + lift, 0, rx, ry, rz);
        const part = (shape, look, x, y, z, more, ax = 0, ay = 0) => draw(shape, mul(body, place(x, y, z, ax, ay)), SKIN[look], more);
        part("trigger", "trigger", -222, 200, -8); part("trigger", "trigger", 222, 200, -8);
        part("body", "body", 0, 0, 0);
        part("well", "padWell", lx, ly, at.wellZ); part("well", "buttonWell", bx, by, at.wellZ);
        part("plus", "plus", lx, ly, at.wellZ, {}, pad[0].to((down("down") - down("up")) * .1, dt), pad[1].to((down("right") - down("left")) * .1, dt));
        BUTTONS.forEach(([name, look], i) => {
          const p = pressed[i].to(down(name), dt), [x, y] = CONTROLS[name];
          part("button", look + "Button", x, y, at.wellZ - 9 * p, { glow: .35 * clamp(p, 0, 1) });
        });

        const free = smooth(7.6, 8.4, beat) * (1 - smooth(13.4, 14.2, beat));
        at.sticks.forEach(([x, y], i) => {
          const a = t * (i ? 1.7 : 2.6), [sx, sy] = i ? [sin(a), sin(a * 2) * .6] : [cos(a), sin(a)];
          part("base", "base", x, y, at.stickZ);
          part("stick", "stick", x, y, at.stickZ - 26 - down(i ? "r" : "l") * 6, {}, sticks[i][0].to(-sy * .24 * free, dt), sticks[i][1].to(sx * .24 * free, dt));
        });

        light *= Math.exp(-dt * 3.2);
        part("homeRing", "dark", ...at.home, at.homeZ);
        part("homeLight", "ice", ...at.home, at.homeZ, { glow: .1 + .5 * light });
        part("dot", "violet", ...at.home, at.homeZ);
        part("pill", "pink", -44, 131, at.keyZ); part("play", "blue", 40, 131, at.keyZ);

        // Every round button lets a small piece jump out towards the viewer
        pops.draw(tools, t, ([x, y]) => mul(body, place(x, y, at.wellZ + 10)).slice(12));
        pieces.draw(tools, t, dt, eye, true);
      },
    };
  }

  /* ---------- The room behind the games ---------- */

  /* Small pieces around each game */
  const PIECES = [
    [["star", "ice"], ["ball", "blue"], ["cross", "violet"], ["heart", "pink"], ["ring", "blue"]],
    [["heart", "pink"], ["ball", "ice"], ["star", "violet"], ["ring", "blue"], ["cross", "pink"]],
    [["cross", "blue"], ["ball", "pink"], ["ring", "violet"], ["star", "ice"], ["heart", "pink"]],
    [["ring", "pink"], ["heart", "ice"], ["ball", "blue"], ["cross", "violet"], ["star", "blue"]],
  ];
  /* Their places on wide screens: across and down in sizes of the pictures, depth and size. Never behind the words. */
  const PLACES = [
    [[.07, -.03, -260, .85], [.86, -.08, -420, .5], [-.07, .62, -180, .75], [.36, 1.09, -300, .7], [1.86, -.06, -500, .95]],
    [[.9, -.03, -240, .8], [.14, -.06, -460, .5], [-.06, .3, -200, .8], [-.015, .94, -320, .75], [1.68, .02, -380, .7]],
    [[.5, -.05, -260, .75], [-.055, .12, -200, .6], [.93, 1.07, -300, .8], [1.86, .92, -420, .85], [1.72, -.09, -360, .6]],
    [[.08, -.05, -240, .8], [.82, -.07, -400, .6], [-.065, .5, -180, .65], [.6, 1.08, -300, .75], [1.87, .08, -460, .95]],
  ];

  function room(tools) {
    const { host, canvas, draw, shadow, camera, lights, wall } = tools, DEPTH = -330, WALL = -800;
    const pointer = follow(host, null, canvas), pops = jumping();
    const rows = Array.from(host.querySelectorAll(".game"), (game, i) => ({ ...LOOKS[i % LOOKS.length], game, media: game.querySelector(".media"), i, home: { x: 0, y: 0 } }));
    const dots = Array.from({ length: 34 }, (_, i) => {
      const any = k => { const v = sin(i * 127.1 + k * 311.7) * 43758.5453; return v - Math.floor(v); };
      return { x: any(1) * 2 - 1, y: any(2), z: -640 + any(3) * 760, size: .05 + any(4) * .07, look: SKIN[["ice", "pink", "blue"][i % 3]], seed: any(5) * 6.3 };
    });
    let W = 1, H = 1, scale = 1, wide = 1, high = 1, distance = 1700, far = 1, top = 0, clock = 0, hold = 0, clicks = 0, reach = 1, title;

    /* From page pixels inside the section to places in the room. "top" is how far the section has moved under the picture. */
    const across = x => (x - W / 2) / scale, level = y => (top + H / 2 - y) / scale;
    /* Where something is inside the section, without its tilt */
    const spot = element => { let x = 0, y = 0; for (let e = element; e && e !== host; e = e.offsetParent) { x += e.offsetLeft; y += e.offsetTop; } return { x, y, w: element.offsetWidth, h: element.offsetHeight }; };
    /* The same for the words of an element, as wide as the words really are */
    const text = element => {
      const range = document.createRange(), box = host.getBoundingClientRect();
      range.selectNodeContents(element);
      const words = range.getBoundingClientRect();
      return { x: words.left - box.left, y: words.top - box.top, w: words.width, h: words.height };
    };
    /* The colour of the wall changes slowly from game to game */
    const tint = y => {
      const i = rows.findIndex(row => row.middle > y);
      if (i < 1) return rows[i < 0 ? rows.length - 1 : 0].wall;
      const a = rows[i - 1], b = rows[i], k = smooth(a.middle, b.middle, y);
      return a.wall.map((v, c) => v + (b.wall[c] - v) * k);
    };

    /* A click or tap beside the pictures lets a piece jump out, and moving over the pictures pushes the pieces around them */
    host.addEventListener("click", event => {
      if (event.target.closest("a, button")) return;
      const box = canvas.getBoundingClientRect(), x = across(event.clientX - box.left), y = event.clientY - box.top + top;
      pops.add(PIECES[clicks % 4][clicks % 5][0], ["pink", "blue", "violet"][clicks++ % 3], [x, y], clock);
      for (const row of rows) row.pieces?.push(x - row.home.x, level(y) - row.home.y, 90);
    });
    for (const row of rows) row.media.addEventListener("pointerenter", event => { if (event.pointerType === "mouse") row.pieces?.push(0, 0, 70); });

    return {
      layout(width, height) {
        W = width; H = height; scale = clamp(W / 1600, .52, .82); wide = W / 2 / scale; high = H / 2 / scale;
        // Wide windows are seen from further away, so nothing looks stretched at the sides
        distance = max(1700, wide * 1.7); far = (distance - DEPTH) / distance;
        title = Array.from(host.querySelectorAll(".section-title, .section-sub"), text);
        for (const row of rows) {
          const flat = getComputedStyle(row.game, "::before"), side = parseFloat(flat.width), g = spot(row.game), m = spot(row.media);
          row.x = across(g.x + parseFloat(flat.left) + side / 2); row.y = g.y + parseFloat(flat.top) + side / 2; row.size = side / 128 / scale;
          row.middle = m.y + m.h / 2; row.home.x = across(m.x + m.w / 2); row.end = g.y + g.h; row.tall = g.h / 2 / scale + 300;
          row.words = [...Array.from(row.game.querySelectorAll("h3, .genre, .game-info > p, .features li"), text), ...Array.from(row.game.querySelectorAll(".btn, .soon, .legal a"), spot)];
          let places = PLACES[row.i % 4].map(([x, y, z, size]) => [m.x + m.w * x, m.y + m.h * y, z, size]);
          // Very wide screens have room for two more at the sides
          if (W > 1700) places.push([m.x * .3, m.y + m.h * (row.i % 2 ? .75 : .3), -420, .95], [W - m.x * .34, m.y + m.h * (row.i % 2 ? .35 : .8), -380, .9]);
          if (W <= 960) {
            // Small screens: beside the name, beside the button and behind the upper edge of the pictures
            const name = spot(row.game.querySelector(".game-head")), button = spot(row.game.querySelector(".actions").firstElementChild), edge = W - max(46, W * .11);
            places = [[edge, name.y + name.h / 2, -60, .95], [m.x + m.w * .24, m.y - 8, -260, .7], [edge - 8, button.y + button.h / 2, -60, .85], [m.x + m.w * .8, m.y - 14, -420, .5]];
          }
          row.pieces = floating(places.map(([x, y, z, size], i) => [...PIECES[row.i % 4][i % 5], across(x) - row.home.x, (row.middle - y) / scale, z, size]), row.home, { x: 0 });
        }
        // How far the light of a game reaches: never further than to the next game
        reach = min(high * 1.35, ...rows.slice(1).map((row, i) => (row.middle - rows[i].middle) / scale));
      },

      draw(t, dt) {
        const before = top;
        clock = t; top = canvas.getBoundingClientRect().top - host.getBoundingClientRect().top;
        const speed = Math.abs(top - before) < H ? (top - before) / max(dt, .008) : 0;
        pointer.update(dt);
        hold += ((performance.now() < pointer.until ? 1 : 0) - hold) * (1 - Math.exp(-dt * 3));
        const eye = { x: pointer.x * 90, y: pointer.y * 60, distance, wide, high, lamp: [-820 + pointer.x * 420, 940 + pointer.y * 260, 900] };
        camera(eye);

        // Every game in view is lit from behind in its own colour. A third light follows the mouse, or wanders by itself.
        for (const row of rows) { row.home.y = level(row.middle); row.near = clamp((reach - Math.abs(row.home.y)) / reach * 1.35, 0, 1); }
        const lit = [...rows].sort((a, b) => b.near - a.near).slice(0, 2).map(row => [[row.home.x, row.home.y, -60], row.glow.map(c => c * row.near * (4.6 + .5 * sin(t * 1.3 + row.i)))]);
        const idle = [wide * .75 * sin(t * .33), high * .6 * sin(t * .47 + 1)];
        lit.push([[idle[0] + (pointer.x * wide - idle[0]) * hold, idle[1] + (pointer.y * high - idle[1]) * hold, 40], [1, .8, 2.3]]);
        lights(lit, 500);

        const seen = rows.filter(row => Math.abs(row.home.y) < high + row.tall), shades = [];
        // Which part of its size a piece can have at a place without touching words, from 0 to 1
        const words = [...title, ...seen.flatMap(row => row.words)], space = (x, y, z, radius) => {
          const near = scale * distance / (distance - z), px = W / 2 + (x - eye.x) * near + eye.x * scale, py = top + H / 2 - (y - eye.y) * near - eye.y * scale;
          let free = W;
          for (const b of words) free = min(free, Math.hypot(max(b.x - px, px - b.x - b.w, 0), max(b.y - py, py - b.y - b.h, 0)));
          const fits = clamp((free - 6) / (radius * near), 0, 1);
          return fits * smooth(.25, .5, fits);
        };
        for (const row of seen) {
          const passed = clamp(row.home.y / high, -1.3, 1.3), x = row.x * far, y = row.home.y + (row.middle - row.y) / scale * far;
          const rx = .07 * sin(t * .5 + row.i) - passed * .42 - pointer.y * .12, ry = .14 * sin(t * .38 + row.i * 2) + pointer.x * .18, rz = row.turn - passed * .3 + .04 * sin(t * .3 + row.i);
          draw(row.shape, place(x, y, DEPTH, rx, ry, rz, row.size * far), row.look);
          const [lx, ly, lz] = eye.lamp, k = (WALL - lz) / (DEPTH - lz);
          shades.push([row.shape, place(lx + (x - lx) * k, ly + (y - ly) * k, WALL + 8, 0, 0, rz, row.size * far * k), .22, .95, .55]);
          // The pieces fly out from behind the pictures when the game comes into view
          if (row.born === undefined && row.middle < top + H * .95 && row.end > top + H * .1) row.born = t;
          if (row.born === undefined) continue;
          row.pieces.stir(clamp(speed, -2500, 2500) * dt * .006);
          row.pieces.draw(tools, t - row.born + .35, dt, eye, false, space);
        }
        pops.draw(tools, t, ([x, y]) => [x, level(y), 40]);

        wall(eye, WALL, top / scale, [tint(top), tint(top + H / 2), tint(top + H)], t);
        for (const shade of shades) shadow(...shade);

        // Tiny lights drifting upwards. They fade out near words, where they would look like dirt.
        for (const dot of W > 700 ? dots : dots.slice(0, 22)) {
          const stretch = (distance - dot.z) / distance, span = 2 * high * stretch + 200;
          const x = dot.x * (wide * stretch + 40) + 16 * sin(t * .3 + dot.seed), y = (dot.y * span + top / scale + t * (9 + dot.seed * 3)) % span - span / 2;
          const free = space(x, y, dot.z, 56 * dot.size * stretch);
          if (free > 0) draw("ball", place(x, y, dot.z, 0, 0, 0, dot.size * free * (1 + .25 * sin(t * 1.6 + dot.seed))), dot.look, { soft: .95, glow: .5 });
        }
      },
    };
  }

  /* ---------- The direction pad behind the contact details ---------- */

  function directionPad(tools) {
    const { host, draw, shadow, camera } = tools, home = { x: 0, y: 0 }, DISTANCE = 1700, pointer = follow(host);
    let scale = 1, size = 1, roll = 0, wide = 1, high = 1, pieces;
    return {
      /* Puts the 3D pad exactly where the flat one is */
      layout(W, H) {
        const flat = getComputedStyle(host, "::before"), m = new DOMMatrix(flat.transform), side = parseFloat(flat.width);
        scale = side / 1130; size = 1130 / 128; roll = -Math.atan2(m.b, m.a); wide = W / 2 / scale; high = H / 2 / scale;
        home.x = (W - parseFloat(flat.right) - side / 2) / scale - wide;
        home.y = high - (parseFloat(flat.top) + side / 2 + m.f) / scale;
        // Places next to the words, in pixels from the top left of the section
        const box = host.getBoundingClientRect(), [title, social] = ["h2", ".social-title"].map(name => { const r = host.querySelector(name).getBoundingClientRect(); return [r.left - box.left, r.top - box.top]; });
        const near = ([x, y], dx, dy) => [(x + dx) / scale - wide - home.x, high - (y + dy) / scale - home.y];
        pieces = floating(social[0] < title[0] + 200 ? [
          ["star", "ice", ...near([W, title[1]], -62, 12), 240, .9], ["ring", "blue", ...near([W, social[1]], -50, 40), 200, .8],
        ] : [
          ["ring", "blue", ...near(social, -168, -78), 120, .95], ["cross", "violet", ...near(social, 96, -92), 200, .75], ["star", "ice", ...near(social, 330, -84), 240, .85],
          ["ball", "pink", ...near(social, -52, 74), 220, .6], ["heart", "pink", ...near(social, 432, 66), 260, .8],
        ], home);
      },
      draw(t, dt) {
        pointer.update(dt);
        const box = host.getBoundingClientRect(), passed = clamp((box.top + box.height / 2) / innerHeight - .5, -1, 1);
        const rx = .1 * sin(t * .5) - pointer.y * .16 + passed * .5, ry = .16 * sin(t * .38 + 1) + pointer.x * .22, rz = roll + .03 * sin(t * .3);
        const eye = { x: home.x + pointer.x * 80, y: home.y + pointer.y * 50, distance: DISTANCE, wide, high, lamp: [home.x - 640, home.y + 760, 900] };
        camera(eye);
        shadow("bigPlus", place(home.x + 60 - ry * 120, home.y - 80 + rx * 90, -220, rx * .5, ry * .5, rz, size), .25, .9, .7);
        pieces.draw(tools, t, dt, eye, false);
        draw("bigPlus", place(home.x, home.y, 0, rx, ry, rz, size), SKIN.pad);
        pieces.draw(tools, t, dt, eye, true);
      },
    };
  }

  /* ---------- Start ---------- */

  const [hero, games, contact] = [".hero", ".games", ".contact"].map(name => document.querySelector(name));
  if (!hero) return;
  /* Starts a picture shortly before it scrolls into view */
  const soon = (host, ...rest) => {
    const near = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) { near.disconnect(); stage(host, ...rest); } }, { rootMargin: "500px" });
    near.observe(host);
  };
  const worker = new Worker(new URL("models.js" + file.search, file));
  let models;
  worker.onmessage = ({ data }) => {
    if (!models) return stage(hero, models = data, controller);
    // The large shapes come second. A short pause lets the top of the page start smoothly.
    worker.terminate();
    Object.assign(models.shapes, data.shapes); Object.assign(models.shadows, data.shadows);
    setTimeout(() => {
      if (CSS.supports("overflow", "clip")) soon(games, models, room, { holder: games.querySelector(".backdrop"), more: [[WALL_VERTEX, WALL_FRAGMENT]] });
      soon(contact, models, directionPad);
    }, 500);
  };
  worker.postMessage("build");
})();

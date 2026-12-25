/* The 3D effects on the home page: the moving game controller at the top, the direction pad behind the contact details,
   and the game pictures that tilt with the mouse. Everything is drawn here, without an outside library.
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

  /* ---------- One moving picture ---------- */

  /* Adds a canvas to a section, keeps its size right and draws only while it can be seen */
  function stage(host, models, build) {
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
    const programs = [link(VERTEX, FRAGMENT), link(SHADOW_VERTEX, SHADOW_FRAGMENT)], [solid, flat] = programs;
    const later = gl.getExtension("KHR_parallel_shader_compile");
    const uniforms = program => Object.fromEntries(Array.from({ length: gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) },
      (_, i) => gl.getActiveUniform(program, i).name).map(name => [name, gl.getUniformLocation(program, name)]));
    const upload = (type, data) => { gl.bindBuffer(type, gl.createBuffer()); gl.bufferData(type, data, gl.STATIC_DRAW); };

    const shapes = {}, shadows = {};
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
      const map = models.shadows[name], vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      upload(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, map.w, map.h, 0, gl.RED, gl.UNSIGNED_BYTE, map.data);
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
      return shadows[name] = { vao, map };
    };

    let u, w, scene, sized = false, seen = false, running = false, last = 0, time = 0, quality = 1, slow = [];

    /* Drawing tools for the scenes */
    const tools = {
      host, at: models.at,
      camera({ x, y, distance, wide, high, lamp }) {
        const far = 7000, near = 200, a = (far + near) / (far - near), b = -2 * far * near / (far - near);
        const view = [distance / wide, 0, 0, 0, 0, distance / high, 0, 0, -x / wide, -y / high, -a, -1, 0, 0, a * distance + b, distance];
        gl.useProgram(flat); gl.uniformMatrix4fv(w.uView, false, view);
        gl.useProgram(solid); gl.uniformMatrix4fv(u.uView, false, view); gl.uniform3f(u.uEye, x, y, distance); gl.uniform3fv(u.uLamp, lamp);
      },
      shadow(name, model, from, to, strength) {
        const { vao, map } = shadowOf(name);
        gl.useProgram(flat); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
        gl.uniformMatrix4fv(w.uModel, false, model); gl.uniform4f(w.uMap, map.w, map.h, map.step, map.y1); gl.uniform3f(w.uFade, from, to, strength);
        gl.bindVertexArray(vao); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.useProgram(solid); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE);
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
        [u, w] = programs.map(uniforms);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE);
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
        const W = host.clientWidth, H = host.clientHeight, ratio = min(devicePixelRatio || 1, 2, Math.sqrt(3.2e6 / (W * H))) * quality;
        canvas.width = Math.round(W * ratio); canvas.height = Math.round(H * ratio);
        gl.viewport(0, 0, canvas.width, canvas.height);
        scene.layout(W, H);
        sized = true;
      }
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
    host.append(canvas);
    watch.observe(host); fit.observe(host);
  }

  /* Where the mouse or finger is over a section, from -1 to 1. A finger lets go again, a mouse stays.
     On phones that allow it, tilting the phone works too. */
  function follow(host, tapped) {
    const p = { x: 0, y: 0, tx: 0, ty: 0, until: 0, level: null };
    const aim = event => {
      const box = host.getBoundingClientRect();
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

  /* Each piece: shape, surface, place on the screen, depth, size, soft edge. Places are measured from "home" in controller units. */
  function floating(list, home) {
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
      draw({ draw }, t, dt, { distance, wide }, front) {
        pieces.forEach((p, i) => {
          if (p.z > 0 !== front || Math.abs(home.x + p.x) > wide + 90) return;
          // At the start the pieces fly out from behind "home" to their own places. Those further away just grow.
          const go = overshoot((t - .35 - i * .06) / 1.5), way = Math.abs(p.x) > 600 ? 1 : go, stretch = (distance - p.z) / distance, s = p.seed, turn = p.spin.to(0, dt);
          const x = (p.x + p.slide[0].to(0, dt) + 12 * sin(t * .37 + s)) * way, y = (p.y + p.slide[1].to(0, dt) + 17 * sin(t * .53 + s * 1.7)) * way;
          if (go <= 0) return;
          draw(p.shape, place(home.x + x * stretch, home.y + y * stretch, p.z,
            .35 * sin(t * .43 + s) + turn * .4, .6 * sin(t * .31 + s * 1.3) + turn, .3 * sin(t * .27 + s * 2.1), p.size * go * stretch), p.look,
            { soft: p.soft, haze: clamp(-p.z / 1900, 0, .55) });
        });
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
    const sticks = at.sticks.map(() => [spring(260, 22), spring(260, 22)]), held = {}, pops = [];

    /* The controller plays by itself: first the famous cheat code, then freely. [second, control] */
    const LOOP = 15.5;
    const TUNE = "up up down down left right left right b a".split(" ").map((name, i) => [2.2 + i * .44, name]);
    TUNE.push([8.6, "x"], [9.5, "y"], [10.6, "a"], [11.3, "b"], [12.6, "x"], [12.9, "a"]);

    function hit(name, strong = 1) {
      const [x, y] = CONTROLS[name], button = BUTTONS.find(b => b[0] === name);
      held[name] = clock + .17; light = 1;
      kick[0].v -= y * .0042 * strong; kick[1].v += x * .0036 * strong;
      pieces.push(x, y, button ? 70 : 26);
      if (button) pops.push({ x, y, look: SKIN[button[1]], shape: button[2], born: clock, seed: clock * 7 });
      if (pops.length > 9) pops.shift();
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
        for (const p of pops) {
          const age = t - p.born;
          if (age > 2.2) continue;
          const [x, y, z] = mul(body, place(p.x, p.y, at.wellZ + 10)).slice(12), side = sin(p.seed);
          draw(p.shape, place(x + side * 150 * age, y + 420 * age - 400 * age * age, z + 230 * age, .5 * sin(age * 2 + p.seed), age * 2.6, side * age, .62 * overshoot((age + .06) / .4)), p.look);
        }
        pieces.draw(tools, t, dt, eye, true);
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
        shadow("pad", place(home.x + 60 - ry * 120, home.y - 80 + rx * 90, -220, rx * .5, ry * .5, rz, size), .25, .9, .7);
        pieces.draw(tools, t, dt, eye, false);
        draw("bigPlus", place(home.x, home.y, 0, rx, ry, rz, size), SKIN.pad);
        pieces.draw(tools, t, dt, eye, true);
      },
    };
  }

  /* ---------- Start ---------- */

  const hero = document.querySelector(".hero"), contact = document.querySelector(".contact");
  if (!hero) return;
  const worker = new Worker(new URL("models.js" + file.search, file));
  worker.onmessage = ({ data }) => {
    worker.terminate();
    stage(hero, data, controller);
    const near = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) { near.disconnect(); stage(contact, data, directionPad); } }, { rootMargin: "500px" });
    near.observe(contact);
  };
  worker.postMessage("build");
})();

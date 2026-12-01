// Explorador de Citações (Artigos Científicos) - WebGL2
document.addEventListener('DOMContentLoaded', async () => {
  const $ = id => document.getElementById(id);
  const canvas = $('graphCanvas'), lab = $('labelCanvas'), ctx = lab.getContext('2d');
  const statusEl = $('status'), tooltip = $('tooltip'), infoPanel = $('infoPanel');
  const searchInput = $('searchInput'), searchResults = $('searchResults');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  const esc = s => s.replace(/[&<>]/g, c => '&#' + c.charCodeAt(0) + ';');
  const shortLabel = (t, max) => {
    if (!t || t.length <= max) return t;
    const cut = t.slice(0, max - 1);
    const sp = cut.lastIndexOf(' ');
    return (sp > max * 0.6 ? cut.slice(0, sp) : cut) + '…';
  };

  let dirty = true, labelsDirty = true;
  const resize = () => {
    canvas.width = lab.width = innerWidth * dpr;
    canvas.height = lab.height = innerHeight * dpr;
    dirty = labelsDirty = true;
  };
  addEventListener('resize', resize);
  resize();
  const bridge = window.PresentationBridge;
  const notifyProg = (pct, msg) => { if (bridge && bridge.onGraphProgress) bridge.onGraphProgress(pct, msg); };

  const THEMES = {
    paper: {
      isLight: true,
      bg: [0.973, 0.969, 0.957],
      dot: [0.855, 0.840, 0.815],
      dimBg: [0.915, 0.905, 0.888],
      edgeNeutral: [0.48, 0.47, 0.45],
      hovEdge: [0.851, 0.306, 0.204, 0.58],
      ring: [0.851, 0.306, 0.204],
      labelStroke: 'rgba(248, 247, 244, 0.94)',
      labelPrimary: '#18181b',
      labelSecondary: '#3f3f46',
    },
    blueprint: {
      isLight: false,
      bg: [0.071, 0.082, 0.102],
      dot: [0.165, 0.188, 0.228],
      dimBg: [0.115, 0.130, 0.160],
      edgeNeutral: [0.40, 0.45, 0.53],
      hovEdge: [0.961, 0.620, 0.043, 0.55],
      ring: [0.961, 0.620, 0.043],
      labelStroke: 'rgba(18, 21, 26, 0.92)',
      labelPrimary: '#f1f5f9',
      labelSecondary: '#cbd5e1',
    },
  };
  const getTheme = () => document.documentElement.dataset.theme === 'blueprint' ? THEMES.blueprint : THEMES.paper;
  window.addEventListener('themechange', () => { dirty = labelsDirty = true; });

  // --- Shaders ---
  const VIEW = `uniform vec2 u_res; uniform float u_scale; uniform vec2 u_trans; uniform vec2 u_rot;
  vec4 project(vec2 p) {
    vec2 r = vec2(p.x * u_rot.x - p.y * u_rot.y, p.x * u_rot.y + p.y * u_rot.x);
    vec2 c = (r * u_scale + u_trans) / u_res * 2.0 - 1.0;
    return vec4(c.x, -c.y, 0.0, 1.0);
  }`;
  const LAYOUT = `uniform sampler2D u_centTex; uniform float u_spread, u_gravScale;
  vec2 transformPos(vec2 p0, float cid) {
    int ic = int(cid + 0.5);
    vec2 c = texelFetch(u_centTex, ivec2(ic & 1023, ic >> 10), 0).xy;
    return c * u_spread + (p0 - c) * u_gravScale;
  }`;
  const HIDE = 'gl_Position = vec4(2.0, 2.0, 2.0, 1.0);';

  const program = (vs, fs) => {
    const p = gl.createProgram();
    [[gl.VERTEX_SHADER, '#version 300 es\n' + VIEW + vs],
     [gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;\n' + fs]].forEach(([t, src]) => {
      const s = gl.createShader(t);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
    });
    gl.linkProgram(p);
    return p;
  };

  const gridProg = program(`
    void main() {
      vec2 p[3] = vec2[](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
      gl_Position = vec4(p[gl_VertexID], 0.0, 1.0);
    }`, `
    uniform vec2 u_res, u_trans, u_rot;
    uniform float u_scale, u_dpr;
    uniform vec3 u_bg, u_dot;
    out vec4 o;
    void main() {
      vec2 px = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
      vec2 d = (px - u_trans) / u_scale;
      vec2 w = vec2(d.x * u_rot.x + d.y * u_rot.y, -d.x * u_rot.y + d.y * u_rot.x);
      float lvl = log2(max(1e-6, (28.0 * u_dpr) / u_scale));
      float fl = floor(lvl);
      float f = lvl - fl;
      float s0 = exp2(fl), s1 = s0 * 2.0;
      vec2 g0 = abs(fract(w / s0 + 0.5) - 0.5) * s0 * u_scale;
      vec2 g1 = abs(fract(w / s1 + 0.5) - 0.5) * s1 * u_scale;
      float r = 1.0 * u_dpr;
      float d0 = (1.0 - smoothstep(r - 0.5, r + 0.5, length(g0))) * (1.0 - f);
      float d1 = 1.0 - smoothstep(r - 0.5, r + 0.5, length(g1));
      float dotA = clamp(max(d0 * 0.30, d1 * (0.32 + 0.24 * f)), 0.0, 1.0);
      o = vec4(mix(u_bg, u_dot, dotA), 1.0);
    }`);

  const nodeProg = program(LAYOUT + `
    layout(location=0) in vec2 a_pos; layout(location=1) in vec4 a_color;
    layout(location=2) in float a_deg; layout(location=3) in float a_comm;
    layout(location=4) in float a_pass;
    uniform float u_pscale, u_filter, u_minDeg, u_nodeSize, u_hasFilter;
    out vec3 v_color;
    void main() {
      if ((u_hasFilter > 0.5 && a_pass < 0.5) || (u_filter >= 0.0 && a_comm != u_filter) || a_deg < u_minDeg) { ${HIDE} gl_PointSize = 0.0; return; }
      vec4 clip = project(transformPos(a_pos, a_comm));
      if (abs(clip.x) > 1.06 || abs(clip.y) > 1.06) { ${HIDE} gl_PointSize = 0.0; return; }
      gl_Position = clip;
      gl_PointSize = u_nodeSize * (1.4 + 4.2 * clamp(log(1.0 + a_deg) / 7.2, 0.0, 1.0)) * u_pscale;
      v_color = a_color.rgb;
    }`, `
    in vec3 v_color; uniform float u_dim; uniform vec3 u_dimBg; out vec4 o;
    void main() {
      float r = length(gl_PointCoord - 0.5) * 2.0;
      if (r > 1.0) discard;
      vec3 dimCol = mix(u_dimBg, v_color, 0.22);
      vec3 c = mix(v_color, dimCol, u_dim);
      float alpha = (1.0 - smoothstep(0.82, 1.0, r)) * mix(0.92, 0.10, u_dim);
      o = vec4(c, alpha);
    }`);

  const edgeProg = program(LAYOUT + `
    layout(location=0) in vec2 a_pos; layout(location=1) in vec4 a_color;
    layout(location=2) in vec2 a_comm; layout(location=3) in vec2 a_meta;
    layout(location=4) in float a_pass;
    uniform float u_filter, u_minDeg, u_alpha, u_zoom, u_hasFilter;
    uniform vec3 u_neutral;
    out vec3 v_color; out float v_alpha;
    void main() {
      float fade = 1.0 / (1.0 + pow(a_meta.y * 2.2, 1.4));
      float a = min(0.30, u_alpha * fade * clamp(pow(u_zoom, 0.25), 1.0, 1.8));
      if ((u_hasFilter > 0.5 && a_pass < 0.5) || (u_filter >= 0.0 && a_comm.x != u_filter && a_comm.y != u_filter) || a_meta.x < u_minDeg || a < 0.002) { ${HIDE} return; }
      gl_Position = project(transformPos(a_pos, a_comm.x));
      v_color = mix(u_neutral, a_color.rgb, 0.68);
      v_alpha = a;
    }`, `
    in vec3 v_color; in float v_alpha; out vec4 o;
    void main() { o = vec4(v_color, v_alpha); }`);

  // mode 0: linha | 1: nó destacado com contorno | 2: anel de centro/seleção
  const hlProg = program(`
    layout(location=0) in vec2 a_pos; layout(location=1) in float a_scale;
    uniform float u_size, u_mode; uniform vec2 u_off;
    void main() {
      gl_Position = project(a_pos);
      gl_Position.xy += vec2(u_off.x, -u_off.y) / u_res * 2.0;
      float sc = a_scale > 0.0 ? a_scale : 1.0;
      gl_PointSize = u_mode > 0.5 ? u_size * sc : u_size;
    }`, `
    uniform vec4 u_color; uniform float u_mode; uniform vec3 u_bg; out vec4 o;
    void main() {
      if (u_mode < 0.5) { o = u_color; return; }
      float d = length(gl_PointCoord - 0.5) * 2.0;
      if (d > 1.0) discard;
      if (u_mode < 1.5) {
        vec3 rgb = mix(u_color.rgb, u_bg, smoothstep(0.70, 0.84, d));
        o = vec4(rgb, (1.0 - smoothstep(0.88, 1.0, d)) * u_color.a);
        return;
      }
      float ring = smoothstep(0.95, 0.84, d) - smoothstep(0.68, 0.58, d);
      float core = smoothstep(0.28, 0.14, d);
      float backing = (smoothstep(1.0, 0.88, d) - smoothstep(0.62, 0.50, d)) * 0.80;
      vec3 col = mix(u_bg, u_color.rgb, clamp(ring + core, 0.0, 1.0));
      o = vec4(col, max(max(ring, core), backing) * u_color.a);
    }`);

  gl.useProgram(nodeProg); gl.uniform1i(gl.getUniformLocation(nodeProg, 'u_centTex'), 0);
  gl.useProgram(edgeProg); gl.uniform1i(gl.getUniformLocation(edgeProg, 'u_centTex'), 0);

  const u = (p, n, ...v) => gl['uniform' + v.length + 'f'](gl.getUniformLocation(p, n), ...v);
  const buf = (loc, data, size, type = gl.FLOAT, norm = false, usage = gl.STATIC_DRAW) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, type, norm, 0, 0);
    return b;
  };
  const vao = () => { const v = gl.createVertexArray(); gl.bindVertexArray(v); return v; };

  // --- Estado ---
  let minDeg = 0, nodeSize = 1, edgeAlpha = 0.045;
  let filterComm = -1, sel = -1, hov = -1, showEdges = true, showLabels = true;
  let selTitle = '';
  // Destaque atual (vizinhança, caminho ou Modo Rede): { layers, centers, labels } -> ver uploadHL()
  let hoodHL = null, pathHL = null, pathOnly = true;
  let netMode = false, netCross = false, netDir = 'both', netCap = 3000, netEdgeAlpha = 0.16;
  const netSources = new Map(), netSim = GraphAlgos.createNetLayout();
  let netHL = null, netNodeSet = new Set(), lastNetSeedMs = 0, savedGlobalCam = null;
  // Com um caminho ou rede na tela, o grafo de fundo é ocultado (no Modo Rede, os nós usam layout próprio).
  const focusPath = () => pathOnly && pathHL !== null;
  const inLocalNet = () => netMode && netHL !== null;
  const hideBg = () => focusPath() || inLocalNet();
  const nodeX = i => {
    if (inLocalNet()) { const k = netSim.idxOf.get(i); if (k !== undefined) return netSim.x[k]; }
    return pos[i * 2];
  };
  const nodeY = i => {
    if (inLocalNet()) { const k = netSim.idxOf.get(i); if (k !== undefined) return netSim.y[k]; }
    return pos[i * 2 + 1];
  };
  let hl = null, hlRanges = null, hoodDepth = 1, hoodDir = 'both', maxShown = 2000;

  // --- Câmera ---
  const cam = { zoom: 1, panX: 0, panY: 0, angle: 0 };
  let target = null;
  const base = () => Math.min(canvas.width, canvas.height) * 0.49;
  const scale = () => base() * cam.zoom;
  const transX = () => canvas.width / 2 + cam.panX;
  const transY = () => canvas.height / 2 + cam.panY;
  const normAngle = a => {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a <= -Math.PI) a += Math.PI * 2;
    return a;
  };
  const screenToWorld = (sx, sy) => {
    const c = Math.cos(cam.angle), sn = Math.sin(cam.angle), s = scale();
    const dx = (sx - transX()) / s, dy = (sy - transY()) / s;
    return [dx * c + dy * sn, -dx * sn + dy * c];
  };
  const centerWorldOf = st => {
    const c = Math.cos(st.angle), sn = Math.sin(st.angle), s = base() * st.zoom;
    const dx = -st.panX / s, dy = -st.panY / s;
    return [dx * c + dy * sn, -dx * sn + dy * c];
  };
  const syncRotUI = () => {
    const degVal = Math.round(normAngle(cam.angle) * 180 / Math.PI);
    $('valRot').textContent = degVal + '°';
    $('rotReadout').textContent = degVal + '°';
    $('sliderRot').value = degVal;
  };
  const rotateTo = (newAngle, px = canvas.width / 2, py = canvas.height / 2) => {
    const [wx, wy] = screenToWorld(px, py);
    cam.angle = normAngle(newAngle);
    const c = Math.cos(cam.angle), sn = Math.sin(cam.angle), s = scale();
    cam.panX = px - (wx * c - wy * sn) * s - canvas.width / 2;
    cam.panY = py - (wx * sn + wy * c) * s - canvas.height / 2;
    syncRotUI();
    dirty = labelsDirty = true;
  };
  const setAngleSmooth = newAng => {
    const baseT = target || cam;
    const [wx, wy] = centerWorldOf(baseT);
    const ang = normAngle(newAng), c = Math.cos(ang), sn = Math.sin(ang), s = base() * baseT.zoom;
    target = { zoom: baseT.zoom, panX: -(wx * c - wy * sn) * s, panY: -(wx * sn + wy * c) * s, angle: ang };
    dirty = labelsDirty = true;
  };
  const rotateBySmooth = deltaRad => setAngleSmooth((target ? target.angle : cam.angle) + deltaRad);
  const flyTo = (wx, wy, zoom = Math.max(cam.zoom, 6), angle = cam.angle) => {
    const a = normAngle(angle), c = Math.cos(a), sn = Math.sin(a), s = base() * zoom;
    target = { zoom, panX: -(wx * c - wy * sn) * s, panY: -(wx * sn + wy * c) * s, angle: a };
    dirty = labelsDirty = true;
  };

  const POPOVERS = [
    ['btnToggleControls', 'controlsPanel'],
    ['btnToggleComms', 'commPanel'],
    ['btnToggleFilters', 'filtersPanel'],
  ];
  const closePopovers = () => {
    for (const [b, p] of POPOVERS) {
      $(p).classList.add('hidden');
      $(b).classList.remove('active');
    }
  };

  let drag = false, rotDrag = false, moved = false, lx = 0, ly = 0, lastRotAng = 0;
  let pendingHov = null, hovRaf = 0;
  canvas.oncontextmenu = e => e.preventDefault();
  canvas.onpointerdown = e => {
    closePopovers();
    if (e.button === 2 || (e.button === 0 && (e.altKey || e.shiftKey))) {
      rotDrag = true;
      lastRotAng = Math.atan2(e.clientY - innerHeight / 2, e.clientX - innerWidth / 2);
    } else if (e.button === 0) {
      drag = true;
    } else {
      return;
    }
    moved = false; lx = e.clientX; ly = e.clientY; target = null;
    tooltip.classList.add('hidden');
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  };
  canvas.onpointerup = () => {
    const wasMoved = moved;
    drag = false;
    rotDrag = false;
    canvas.style.cursor = hov >= 0 ? 'pointer' : 'grab';
    if (wasMoved) dirty = true;
  };
  canvas.onpointerleave = () => {
    pendingHov = null;
    tooltip.classList.add('hidden');
    if (hov >= 0) { hov = -1; hovEdgeCount = 0; dirty = labelsDirty = true; }
  };
  canvas.onpointermove = e => {
    if (rotDrag) {
      if (Math.abs(e.clientX - lx) + Math.abs(e.clientY - ly) > 2) moved = true;
      const dx = e.clientX - innerWidth / 2, dy = e.clientY - innerHeight / 2;
      const ang = Math.atan2(dy, dx);
      const delta = (dx * dx + dy * dy) < 24 * 24 ? (e.clientX - lx) * 0.008 : normAngle(ang - lastRotAng);
      lastRotAng = ang;
      lx = e.clientX; ly = e.clientY;
      rotateTo(cam.angle + delta);
    } else if (drag) {
      if (Math.abs(e.clientX - lx) + Math.abs(e.clientY - ly) > 2) moved = true;
      cam.panX += (e.clientX - lx) * dpr;
      cam.panY += (e.clientY - ly) * dpr;
      lx = e.clientX; ly = e.clientY;
      dirty = labelsDirty = true;
    } else {
      pendingHov = e;
      if (!hovRaf) hovRaf = requestAnimationFrame(() => { hovRaf = 0; if (pendingHov) hover(pendingHov); });
    }
  };
  const zoomAt = (px, py, f) => {
    const [wx, wy] = screenToWorld(px, py);
    cam.zoom = Math.max(0.08, Math.min(cam.zoom * f, 500));
    const c = Math.cos(cam.angle), sn = Math.sin(cam.angle), s1 = scale();
    cam.panX = px - (wx * c - wy * sn) * s1 - canvas.width / 2;
    cam.panY = py - (wx * sn + wy * c) * s1 - canvas.height / 2;
    dirty = labelsDirty = true;
  };
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    target = null;
    zoomAt(e.clientX * dpr, e.clientY * dpr, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });
  canvas.ondblclick = e => {
    if (netMode) {
      if (performance.now() - lastNetSeedMs < 350) return;
      const h = nearest(e.clientX * dpr, e.clientY * dpr);
      if (h >= 0) {
        expandNetNode(h, false);
        selectNodeInNet(h);
        return;
      }
    }
    const [wx, wy] = screenToWorld(e.clientX * dpr, e.clientY * dpr);
    flyTo(wx, wy, cam.zoom * 2.5);
  };

  // --- Dados (carregamento concorrente + progresso + lookup seguro denso/esparso) ---
  async function fetchBuffer(name, onProgress) {
    for (const path of [name, '../' + name]) {
      const res = await fetch(path);
      if (!res.ok) continue;
      const rawLen = res.headers.get('X-Raw-Length');
      const enc = res.headers.get('Content-Encoding');
      const total = +(rawLen || (!enc && res.headers.get('Content-Length')) || 0);
      if (!onProgress || !res.body) return res.arrayBuffer();
      const reader = res.body.getReader();
      if (total > 0) {
        let buf = new Uint8Array(total);
        let off = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (off + value.byteLength > buf.byteLength) {
            const grown = new Uint8Array(Math.max(buf.byteLength * 2, off + value.byteLength));
            grown.set(buf.subarray(0, off));
            buf = grown;
          }
          buf.set(value, off);
          off += value.byteLength;
          onProgress(off, total);
        }
        return off === buf.byteLength ? buf.buffer : buf.slice(0, off).buffer;
      }
      const chunks = [];
      let off = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        off += value.byteLength;
        onProgress(off, 0);
      }
      const out = new Uint8Array(off);
      let posW = 0;
      for (const ch of chunks) { out.set(ch, posW); posW += ch.byteLength; }
      return out.buffer;
    }
  }

  const prog = { nodes: [0, 0], edges: [0, 0], strings: [0, 0] };
  let lastProgMs = 0;
  const reportProg = (key, got, tot) => {
    prog[key][0] = got;
    if (tot > 0) prog[key][1] = tot;
    const now = performance.now();
    if (now - lastProgMs < 80) return;
    lastProgMs = now;
    const sumGot = prog.nodes[0] + prog.edges[0] + prog.strings[0];
    const sumTot = prog.nodes[1] + prog.edges[1] + prog.strings[1];
    if (sumTot > 0 && prog.nodes[1] > 0 && prog.edges[1] > 0 && prog.strings[1] > 0) {
      const dlPct = Math.min(99, Math.round((sumGot / sumTot) * 100));
      statusEl.innerText = `Carregando binários... ${dlPct}% (${(sumGot / 1e6).toFixed(0)} / ${(sumTot / 1e6).toFixed(0)} MB)`;
      notifyProg(Math.round((sumGot / sumTot) * 78), `Baixando binários... ${dlPct}%`);
    } else {
      statusEl.innerText = `Carregando binários... ${(sumGot / 1e6).toFixed(0)} MB`;
      notifyProg(15, `Baixando ${(sumGot / 1e6).toFixed(0)} MB`);
    }
  };

  statusEl.innerText = 'Carregando binários...';
  notifyProg(2, 'Baixando binários...');
  let [nbuf, eb, strBuf] = await Promise.all([
    fetchBuffer('nodes.bin', (g, t) => reportProg('nodes', g, t)),
    fetchBuffer('edges.bin', (g, t) => reportProg('edges', g, t)),
    fetchBuffer('strings.bin', (g, t) => reportProg('strings', g, t)),
  ]);

  let dv = new DataView(nbuf);
  const N = nbuf.byteLength / 26;
  let minId = 0xffffffff, maxId = 0;
  for (let i = 0; i < N; i++) {
    const id = dv.getUint32(i * 26, true);
    if (id < minId) minId = id;
    if (id > maxId) maxId = id;
  }

  let lookup;
  const spanId = maxId - minId + 1;
  if (spanId <= 50000000) {
    lookup = new Int32Array(spanId).fill(-1);
  } else {
    const cap = 2 ** Math.ceil(Math.log2(N * 2 + 1)), mask = cap - 1;
    const hk = new Uint32Array(cap), hv = new Int32Array(cap).fill(-1);
    for (let i = 0; i < N; i++) {
      const id = dv.getUint32(i * 26, true);
      let h = (Math.imul(id, 2654435761) >>> 0) & mask;
      while (hv[h] !== -1) h = (h + 1) & mask;
      hk[h] = id; hv[h] = i;
    }
    lookup = id => {
      let h = (Math.imul(id, 2654435761) >>> 0) & mask;
      while (hv[h] !== -1) { if (hk[h] === id) return hv[h]; h = (h + 1) & mask; }
      return -1;
    };
  }

  const pos = new Float32Array(N * 2), pos0 = new Float32Array(N * 2), deg = new Float32Array(N), comm = new Uint32Array(N);
  const titleOff = new Uint32Array(N), titleLen = new Uint16Array(N);
  const denseLookup = typeof lookup !== 'function';
  let C = 0;
  for (let i = 0; i < N; i++) {
    const o = i * 26;
    if (denseLookup) lookup[dv.getUint32(o, true) - minId] = i;
    pos[i * 2] = dv.getFloat32(o + 4, true);
    pos[i * 2 + 1] = dv.getFloat32(o + 8, true);
    comm[i] = dv.getUint32(o + 16, true);
    titleOff[i] = dv.getUint32(o + 20, true);
    titleLen[i] = dv.getUint16(o + 24, true);
    if (comm[i] > C) C = comm[i];
  }
  C++;
  pos0.set(pos);
  dv = null; nbuf = null;

  let edgeU32 = new Uint32Array(eb);
  const E = eb.byteLength / 8;
  statusEl.innerText = 'Indexando citações...';
  notifyProg(82, 'Indexando citações...');
  await new Promise(r => setTimeout(r));
  const g = GraphAlgos.buildCSR(edgeU32, E, N, lookup, minId);
  edgeU32 = null; eb = null; lookup = null;

  for (let i = 0; i < N; i++) deg[i] = GraphAlgos.outDegree(g, i) + GraphAlgos.inDegree(g, i);
  notifyProg(88, 'Ordenando artigos...');
  await new Promise(r => setTimeout(r));

  const strings = new Uint8Array(strBuf);
  strBuf = null;
  const decoder = new TextDecoder();
  const titleOf = i => decoder.decode(strings.subarray(titleOff[i], titleOff[i] + titleLen[i]));

  let doiBytes = null, doiOff = null, doisLoading = true;
  const doiOf = i => {
    if (!doiBytes) return '';
    const a = doiOff[i];
    let b = doiOff[i + 1];
    if (b > a && doiBytes[b - 1] === 10) b--;
    if (b > a && doiBytes[b - 1] === 13) b--;
    return b > a ? decoder.decode(doiBytes.subarray(a, b)) : '';
  };
  fetchBuffer('dois.bin').catch(() => null).then(doiBuf => {
    if (doiBuf && doiBuf.byteLength > 0) {
      const bytes = new Uint8Array(doiBuf);
      const off = new Uint32Array(N + 1);
      let idx = 0, p = 0;
      off[0] = 0;
      while (p < bytes.length && idx < N) {
        if (bytes[p] === 10) off[++idx] = p + 1;
        p++;
      }
      while (idx < N) off[++idx] = bytes.length;
      doiOff = off;
      doiBytes = bytes;
      if (sel >= 0) {
        const doi = doiOf(sel);
        if (doi) {
          $('doiLink').textContent = doi;
          $('doiLink').href = 'https://doi.org/' + encodeURI(doi);
          $('infoDoiRow').classList.remove('hidden');
        }
      }
    }
  }).finally(() => { doisLoading = false; });

  const titleCache = new Map();
  const cachedTitleOf = i => {
    let t = titleCache.get(i);
    if (t === undefined) {
      if (titleCache.size > 8000) titleCache.clear();
      t = titleOf(i);
      titleCache.set(i, t);
    }
    return t;
  };

  // Ordenação por grau decrescente (byDeg) e índice inverso (rankOf):
  // na GPU os nós ficam ordenados por grau, então limitar a topN + minDeg
  // desenha apenas um prefixo contínuo sem processar o resto.
  const byDeg = new Int32Array(N), rankOf = new Uint32Array(N);
  {
    const SHn = 2 ** Math.ceil(Math.log2(N + 1)), keys = new Float64Array(N);
    for (let i = 0; i < N; i++) keys[i] = deg[i] * SHn + i;
    keys.sort();
    for (let k = 0; k < N; k++) { const i = keys[N - 1 - k] % SHn; byDeg[k] = i; rankOf[i] = k; }
  }

  // Comunidades: tamanho, hub (menor rankOf = maior grau, alinhado com drawCount) e centroide
  const counts = new Uint32Array(C), hubOf = new Int32Array(C).fill(-1);
  const cxs = new Float64Array(C), cys = new Float64Array(C), c0 = new Float32Array(C * 2);
  for (let r = N - 1; r >= 0; r--) {
    const i = byDeg[r], c = comm[i];
    counts[c]++;
    cxs[c] += pos[i * 2];
    cys[c] += pos[i * 2 + 1];
    hubOf[c] = i;
  }
  for (let c = 0; c < C; c++) {
    const k = Math.max(1, counts[c]);
    c0[c * 2] = cxs[c] / k;
    c0[c * 2 + 1] = cys[c] / k;
  }
  const commLabX0 = new Float32Array(C), commLabY0 = new Float32Array(C), commRad = new Float32Array(C);
  {
    const r2Sum = new Float64Array(C);
    for (let i = 0; i < N; i++) {
      const c = comm[i], dx = pos0[i * 2] - c0[c * 2], dy = pos0[i * 2 + 1] - c0[c * 2 + 1];
      r2Sum[c] += dx * dx + dy * dy;
    }
    for (let c = 0; c < C; c++) {
      const h = hubOf[c];
      const w = Math.min(1, Math.max(0, (counts[c] - 600) / 2400));
      const hx = h >= 0 ? pos0[h * 2] : c0[c * 2], hy = h >= 0 ? pos0[h * 2 + 1] : c0[c * 2 + 1];
      commLabX0[c] = w * c0[c * 2] + (1 - w) * hx;
      commLabY0[c] = w * c0[c * 2 + 1] + (1 - w) * hy;
      commRad[c] = Math.sqrt(r2Sum[c] / Math.max(1, counts[c]));
    }
  }
  const MIN_COMM_LABEL_SIZE = 150;
  const commsBySize = [];
  for (let c = 0; c < C; c++) if (counts[c] >= 2) commsBySize.push(c);
  commsBySize.sort((a, b) => counts[b] - counts[a]);
  const top = commsBySize.slice(0, 20);
  const commNames = new Array(C);
  const commZIn = new Float32Array(C);
  commsBySize.forEach((c, idx) => {
    commNames[c] = titleOf(hubOf[c]);
    commZIn[c] = idx < 20 ? 0.5 : Math.max(1.12, 4.2 - 0.75 * Math.log10(counts[c]));
  });
  const commTitle = c => commNames[c] !== undefined ? commNames[c] : (hubOf[c] >= 0 ? (commNames[c] = titleOf(hubOf[c])) : '');

  // Paleta semântica dessaturada e harmônica (alinhada em 32 bits RGBA8)
  const hueIdx = new Uint32Array(C);
  for (let c = 0; c < C; c++) hueIdx[c] = commsBySize.length + c;
  commsBySize.forEach((c, r) => hueIdx[c] = r);
  const hsl = (h, s, l) => {
    const a = s * Math.min(l, 1 - l);
    const f = n => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return [f(0), f(8), f(4)].map(v => Math.round(v * 255));
  };
  const TOP_PALETTE = [
    [82, 138, 246], [46, 198, 142], [245, 166, 56], [206, 108, 224], [48, 186, 228],
    [240, 96, 118], [144, 206, 76], [138, 118, 242], [242, 196, 58], [46, 204, 194],
    [234, 112, 168], [82, 198, 112], [166, 136, 240], [240, 128, 76], [74, 166, 242],
    [198, 198, 70], [188, 112, 208], [64, 210, 168], [238, 118, 134], [106, 152, 238],
  ];
  const palette = new Uint8Array(C * 4);
  for (let c = 0; c < C; c++) {
    const [r, gr, b] = hueIdx[c] < TOP_PALETTE.length
      ? TOP_PALETTE[hueIdx[c]]
      : hsl((hueIdx[c] * 137.508) % 360, 0.65, 0.58);
    palette[c * 4] = r; palette[c * 4 + 1] = gr; palette[c * 4 + 2] = b; palette[c * 4 + 3] = 255;
  }
  const rgb = c => `rgb(${palette[c * 4]},${palette[c * 4 + 1]},${palette[c * 4 + 2]})`;
  const commLabelColor = (c, isLight) => isLight
    ? `rgb(${(palette[c * 4] * 0.66) | 0},${(palette[c * 4 + 1] * 0.66) | 0},${(palette[c * 4 + 2] * 0.66) | 0})`
    : rgb(c);
  const colors = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    const co = comm[i] * 4, io = i * 4;
    colors[io] = palette[co]; colors[io + 1] = palette[co + 1];
    colors[io + 2] = palette[co + 2]; colors[io + 3] = 255;
  }

  // primeiro índice com arr[idx] >= v (arr crescente)
  const lowerBound = (arr, v) => {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; }
    return lo;
  };
  let topN = Math.min(N, 200000);
  const drawCount = () => {
    if (minDeg <= 0) return topN;
    let lo = 0, hi = topN;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (deg[byDeg[mid]] >= minDeg) lo = mid + 1; else hi = mid;
    }
    return lo;
  };

  // Grid espacial dinâmico para hover/clique (sem restrição ao intervalo [-1, 1])
  const GS = 256;
  const gridHead = new Int32Array(GS * GS).fill(-1), gridNext = new Int32Array(N);
  let gMinX = -1, gMinY = -1, gScaleX = GS / 2, gScaleY = GS / 2, gridSynced = true;
  const gcellX = x => Math.min(GS - 1, Math.max(0, ((x - gMinX) * gScaleX) | 0));
  const gcellY = y => Math.min(GS - 1, Math.max(0, ((y - gMinY) * gScaleY) | 0));
  const buildGrid = () => {
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (let i = 0; i < N; i++) {
      const x = pos[i * 2], y = pos[i * 2 + 1];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    gMinX = x0; gMinY = y0;
    gScaleX = (GS - 1e-4) / Math.max(x1 - x0, 1e-6);
    gScaleY = (GS - 1e-4) / Math.max(y1 - y0, 1e-6);
    gridHead.fill(-1);
    for (let r = N - 1; r >= 0; r--) {
      const i = byDeg[r];
      const cell = gcellY(pos[i * 2 + 1]) * GS + gcellX(pos[i * 2]);
      gridNext[i] = gridHead[cell];
      gridHead[cell] = i;
    }
    gridSynced = true;
  };
  buildGrid();

  // Arestas de fundo: até PER_NODE_K citações estruturais por artigo (prioriza mesma comunidade e menor distância)
  statusEl.innerText = 'Selecionando espinha dorsal...';
  notifyProg(94, 'Preparando GPU...');
  await new Promise(r => setTimeout(r));
  const MAX_BG_EDGES = 550000, PER_NODE_K = 6;
  const tmpS = new Uint32Array(MAX_BG_EDGES), tmpT = new Uint32Array(MAX_BG_EDGES);
  let w = 0;
  for (let r = 0; r < N && w < MAX_BG_EDGES; r++) {
    const u = byDeg[r];
    const ux = pos[u * 2], uy = pos[u * 2 + 1], uc = comm[u];
    const outStart = g.outOff[u], outEnd = g.outOff[u + 1];
    const useIn = outEnd - outStart <= 0;
    const start = useIn ? g.inOff[u] : outStart;
    const end = useIn ? g.inOff[u + 1] : outEnd;
    const adj = useIn ? g.inAdj : g.outAdj;
    const len = end - start;
    if (len <= 0) continue;
    if (len <= PER_NODE_K) {
      for (let k = start; k < end && w < MAX_BG_EDGES; k++) {
        const v = adj[k];
        if (v !== u) {
          tmpS[w] = useIn ? v : u;
          tmpT[w] = useIn ? u : v;
          w++;
        }
      }
    } else {
      const bestV = new Int32Array(PER_NODE_K).fill(-1);
      const bestScore = new Float64Array(PER_NODE_K).fill(1e18);
      const stride = Math.max(1, Math.floor(len / 64));
      for (let k = start; k < end; k += stride) {
        const v = adj[k];
        if (v === u) continue;
        const dx = pos[v * 2] - ux, dy = pos[v * 2 + 1] - uy;
        const score = (dx * dx + dy * dy) * (comm[v] === uc ? 0.35 : 1.0);
        let worstIdx = 0;
        for (let j = 1; j < PER_NODE_K; j++) if (bestScore[j] > bestScore[worstIdx]) worstIdx = j;
        if (score < bestScore[worstIdx]) { bestScore[worstIdx] = score; bestV[worstIdx] = v; }
      }
      for (let j = 0; j < PER_NODE_K && w < MAX_BG_EDGES; j++) {
        const v = bestV[j];
        if (v >= 0) {
          tmpS[w] = useIn ? v : u;
          tmpT[w] = useIn ? u : v;
          w++;
        }
      }
    }
  }
  const M = w;
  const es = tmpS.subarray(0, M), et = tmpT.subarray(0, M);
  const ev = new Float32Array(M * 4), ec = new Uint8Array(M * 8);
  const em = new Float32Array(M * 4), ed = new Float32Array(M * 4);
  const edgeKey = new Uint32Array(M);
  {
    const SHm = 2 ** Math.ceil(Math.log2(M + 1)), keys = new Float64Array(M);
    for (let k = 0; k < M; k++) keys[k] = Math.max(rankOf[es[k]], rankOf[et[k]]) * SHm + k;
    keys.sort();
    const s0 = es.slice(), t0 = et.slice();
    for (let k = 0; k < M; k++) {
      const j = keys[k] % SHm;
      es[k] = s0[j]; et[k] = t0[j];
      edgeKey[k] = (keys[k] - j) / SHm;
    }
  }
  for (let k = 0; k < M; k++) {
    const s = es[k], t = et[k];
    const sx = pos[s * 2], sy = pos[s * 2 + 1], tx = pos[t * 2], ty = pos[t * 2 + 1];
    const elen = Math.hypot(tx - sx, ty - sy);
    const md = Math.min(deg[s], deg[t]);
    ev[k * 4] = sx; ev[k * 4 + 1] = sy;
    ev[k * 4 + 2] = tx; ev[k * 4 + 3] = ty;
    const so = s * 4, to = t * 4, ko = k * 8;
    ec[ko] = colors[so]; ec[ko + 1] = colors[so + 1]; ec[ko + 2] = colors[so + 2]; ec[ko + 3] = 255;
    ec[ko + 4] = colors[to]; ec[ko + 5] = colors[to + 1]; ec[ko + 6] = colors[to + 2]; ec[ko + 7] = 255;
    // cada vértice leva (sua própria comunidade, comunidade da outra ponta) para transformPos(a_pos, a_comm.x)
    em[k * 4] = comm[s]; em[k * 4 + 1] = comm[t];
    em[k * 4 + 2] = comm[t]; em[k * 4 + 3] = comm[s];
    ed[k * 4] = ed[k * 4 + 2] = md;
    ed[k * 4 + 1] = ed[k * 4 + 3] = elen;
  }
  const edgeVerts = M * 2;

  // --- Buffers GPU e textura RG32F de centroides ---
  const TEX_W = 1024, TEX_H = Math.max(1, Math.ceil(C / TEX_W));
  const texData = new Float32Array(TEX_W * TEX_H * 2);
  texData.set(c0);
  const centTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, centTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, TEX_W, TEX_H, 0, gl.RG, gl.FLOAT, texData);

  const passByNode = new Uint8Array(N).fill(1), passNodeRank = new Uint8Array(N).fill(1);
  const passEdge = new Uint8Array(M * 2).fill(1), commVisCount = new Uint32Array(C);
  let metaHeader = null, metaYear = null, metaTopic = null, metaFlags = null, metaLang = null;
  let metaMinYear = 0, metaMaxYear = 0;
  let hasFilter = false, fYearFrom = 0, fYearTo = 0, fMinCit = 0, fTopic = 0, fOA = 'all', fLang = 0, fHideIso = false, fNetCited = false;
  let visNodes = N, visEdges = E, visComms = C, visBgEdges = M;
  let edgeCountTimer = 0, commRows = null;
  const visCommCounts = new Uint32Array(C);
  const visMask = new Uint8Array(N).fill(1);

  const nodeVao = vao();
  const byRank = (src, k) => {
    const o = new src.constructor(N * k);
    for (let r = 0; r < N; r++) for (let j = 0; j < k; j++) o[r * k + j] = src[byDeg[r] * k + j];
    return o;
  };
  buf(0, byRank(pos0, 2), 2); buf(1, byRank(colors, 4), 4, gl.UNSIGNED_BYTE, true);
  buf(2, byRank(deg, 1), 1); buf(3, byRank(new Float32Array(comm), 1), 1);
  const nodePassBuf = buf(4, passNodeRank, 1, gl.UNSIGNED_BYTE, false, gl.DYNAMIC_DRAW);
  const edgeVao = vao();
  buf(0, ev, 2); buf(1, ec, 4, gl.UNSIGNED_BYTE, true); buf(2, em, 2); buf(3, ed, 2);
  const edgePassBuf = buf(4, passEdge, 1, gl.UNSIGNED_BYTE, false, gl.DYNAMIC_DRAW);
  const gridVao = vao();
  const hlPtVao = vao(), hlPtBuf = buf(0, new Float32Array(2), 2, gl.FLOAT, false, gl.DYNAMIC_DRAW);
  const hlPtScaleBuf = buf(1, new Float32Array(1), 1, gl.FLOAT, false, gl.DYNAMIC_DRAW);
  const hlLnVao = vao(), hlLnBuf = buf(0, new Float32Array(2), 2, gl.FLOAT, false, gl.DYNAMIC_DRAW);
  const MAX_HOV_EDGES = 72;
  const hovEdgePts = new Float32Array(MAX_HOV_EDGES * 4);
  const hovEdgeVao = vao(), hovEdgeBuf = buf(0, hovEdgePts, 2, gl.FLOAT, false, gl.DYNAMIC_DRAW);
  let hovEdgeCount = 0;
  const hovVao = vao(), hovBuf = buf(0, new Float32Array(2), 2, gl.FLOAT, false, gl.DYNAMIC_DRAW);
  const selVao = vao(), selBuf = buf(0, new Float32Array(2), 2, gl.FLOAT, false, gl.DYNAMIC_DRAW);
  gl.enable(gl.BLEND);

  $('nodeCount').innerText = N.toLocaleString();
  $('edgeCount').innerText = E.toLocaleString();
  $('commCount').innerText = C.toLocaleString();
  const setStatus = () => statusEl.innerText = pathHL ? pathHL.status
    : (netMode && netHL) ? netHL.status
    : sel >= 0 ? selTitle
    : filterComm >= 0 ? ('Grupo: ' + commTitle(filterComm) + ((hasFilter || minDeg > 0) ? ` · ${visNodes.toLocaleString()} art.` : ''))
    : netMode ? 'Modo Rede ativo'
    : (hasFilter || minDeg > 0) ? `${visNodes.toLocaleString()} artigos · ${visBgEdges.toLocaleString()} citações base`
    : (edgeVerts / 2).toLocaleString() + ' citações base';
  setStatus();

  // --- Renderização ---
  const use = (p, v) => {
    gl.useProgram(p);
    gl.bindVertexArray(v);
    u(p, 'u_res', canvas.width, canvas.height);
    u(p, 'u_scale', scale());
    u(p, 'u_trans', transX(), transY());
    u(p, 'u_rot', Math.cos(cam.angle), Math.sin(cam.angle));
  };

  let spread = 1, grav = 0;

  function render() {
    const T = getTheme();
    const md = minDeg, dc = drawCount();
    const hovDim = !hl && hov >= 0 && hovEdgeCount > 0;
    const dim = hl ? 1 : (hovDim ? 0.72 : 0);
    const ps = Math.min(3.5, Math.sqrt(cam.zoom)) * dpr;
    const hlPs = Math.min(2.6, Math.pow(cam.zoom, 0.38)) * dpr;
    gl.viewport(0, 0, canvas.width, canvas.height);
    $('zoomReadout').textContent = (cam.zoom >= 10 ? cam.zoom.toFixed(0) : cam.zoom.toFixed(1)) + 'x';

    gl.disable(gl.BLEND);
    use(gridProg, gridVao);
    u(gridProg, 'u_dpr', dpr);
    u(gridProg, 'u_bg', ...T.bg);
    u(gridProg, 'u_dot', ...T.dot);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);

    if (showEdges && !hideBg()) {
      use(edgeProg, edgeVao);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      u(edgeProg, 'u_filter', filterComm);
      u(edgeProg, 'u_hasFilter', hasFilter ? 1 : 0);
      u(edgeProg, 'u_minDeg', md);
      u(edgeProg, 'u_alpha', hl ? Math.min(0.010, edgeAlpha * 0.25) : (hovDim ? edgeAlpha * 0.14 : edgeAlpha));
      u(edgeProg, 'u_zoom', cam.zoom);
      u(edgeProg, 'u_spread', spread);
      u(edgeProg, 'u_gravScale', 1 - grav);
      u(edgeProg, 'u_neutral', ...T.edgeNeutral);
      const eCnt = Math.min(lowerBound(edgeKey, dc) * 2, drag ? 350000 : edgeVerts);
      gl.drawArrays(gl.LINES, 0, eCnt);
    }

    if (!hideBg()) {
      use(nodeProg, nodeVao);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      u(nodeProg, 'u_pscale', ps);
      u(nodeProg, 'u_filter', filterComm);
      u(nodeProg, 'u_hasFilter', hasFilter ? 1 : 0);
      u(nodeProg, 'u_minDeg', md);
      u(nodeProg, 'u_nodeSize', nodeSize);
      u(nodeProg, 'u_dim', dim);
      u(nodeProg, 'u_dimBg', ...T.dimBg);
      u(nodeProg, 'u_spread', spread);
      u(nodeProg, 'u_gravScale', 1 - grav);
      gl.drawArrays(gl.POINTS, 0, dc);
    }

    if (hovDim) {
      use(hlProg, hovEdgeVao);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      u(hlProg, 'u_off', 0, 0);
      u(hlProg, 'u_mode', 0);
      u(hlProg, 'u_bg', ...T.bg);
      u(hlProg, 'u_color', ...T.hovEdge);
      gl.drawArrays(gl.LINES, 0, hovEdgeCount);
    }

    if (hl && hlRanges) {
      const th = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
      use(hlProg, hlLnVao);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      u(hlProg, 'u_mode', 0);
      u(hlProg, 'u_bg', ...T.bg);
      hl.layers.forEach((L, k) => {
        const R = hlRanges[k];
        if (!R.lineCount) return;
        const la = L.lineAlpha !== undefined ? L.lineAlpha : L.color[3];
        u(hlProg, 'u_color', L.color[0], L.color[1], L.color[2], la);
        for (const [ox, oy] of L.thick ? th : th.slice(0, 1)) {
          u(hlProg, 'u_off', ox * dpr * 0.7, oy * dpr * 0.7);
          gl.drawArrays(gl.LINES, R.lineStart, R.lineCount);
        }
      });
      u(hlProg, 'u_off', 0, 0);

      use(hlProg, hlPtVao);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      u(hlProg, 'u_off', 0, 0);
      u(hlProg, 'u_mode', 1);
      hl.layers.forEach((L, k) => {
        const R = hlRanges[k];
        if (!R.ptCount) return;
        const pa = L.ptAlpha !== undefined ? L.ptAlpha : 1.0;
        u(hlProg, 'u_size', (nodeSize * 6.0 + 5.0) * L.size * hlPs);
        u(hlProg, 'u_color', L.color[0], L.color[1], L.color[2], pa);
        gl.drawArrays(gl.POINTS, R.ptStart, R.ptCount);
      });
      u(hlProg, 'u_mode', 2);
      u(hlProg, 'u_size', (nodeSize * 6.8 + 15) * hlPs);
      u(hlProg, 'u_color', ...T.ring, 0.95);
      gl.drawArrays(gl.POINTS, 0, hl.centers.length);
    }

    if (sel >= 0) {
      use(hlProg, selVao);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      u(hlProg, 'u_off', 0, 0);
      u(hlProg, 'u_mode', 2);
      u(hlProg, 'u_bg', ...T.bg);
      u(hlProg, 'u_size', (nodeSize * 6.2 + 17) * hlPs);
      u(hlProg, 'u_color', ...T.ring, 0.96);
      gl.drawArrays(gl.POINTS, 0, 1);
    }

    if (hov >= 0 && hov !== sel) {
      use(hlProg, hovVao);
      u(hlProg, 'u_off', 0, 0);
      u(hlProg, 'u_mode', 2);
      u(hlProg, 'u_bg', ...T.bg);
      u(hlProg, 'u_size', 18 * dpr * Math.min(2, Math.sqrt(cam.zoom)));
      u(hlProg, 'u_color', ...T.ring, 0.85);
      gl.drawArrays(gl.POINTS, 0, 1);
    }
  }

  // --- Rótulos (canvas 2D, com anti-colisão e cache de largura de texto) ---
  const textWidthCache = new Map();
  function drawLabels() {
    ctx.clearRect(0, 0, lab.width, lab.height);
    if (!showLabels) return;
    const T = getTheme();
    const s = scale(), tx = transX(), ty = transY(), W = lab.width, H = lab.height, placed = [];
    const cosA = Math.cos(cam.angle), sinA = Math.sin(cam.angle);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    let curFont = '';
    const put = (t, wx, wy, size, fill, a = 1, bold = false, pyOff = 0) => {
      const x = (wx * cosA - wy * sinA) * s + tx;
      const y = (wx * sinA + wy * cosA) * s + ty - pyOff;
      if (x < 0 || y < 0 || x > W || y > H) return;
      const font = `${bold ? '600 ' : ''}${size * dpr}px 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif`;
      if (font !== curFont) { ctx.font = font; curFont = font; }
      const cKey = `${bold ? 1 : 0}:${size}:${t}`;
      let bw = textWidthCache.get(cKey);
      if (bw === undefined) {
        if (textWidthCache.size > 4000) textWidthCache.clear();
        bw = ctx.measureText(t).width + 8 * dpr;
        textWidthCache.set(cKey, bw);
      }
      const bh = size * dpr * 1.3;
      if (placed.some(b => Math.abs(b[0] - x) < (b[2] + bw) / 2 && Math.abs(b[1] - y) < (b[3] + bh) / 2)) return;
      placed.push([x, y, bw, bh]);
      ctx.globalAlpha = a;
      ctx.lineWidth = 3 * dpr;
      ctx.strokeStyle = T.labelStroke;
      ctx.strokeText(t, x, y);
      ctx.fillStyle = fill;
      ctx.fillText(t, x, y);
    };

    if (hl) {
      hl.centers.forEach((i, k) => put(shortLabel(hl.centerTitles[k], 62), nodeX(i), nodeY(i), 13.5, T.labelPrimary, 1, true, 16 * dpr));
      let hlPlaced = 0;
      for (const [i, t] of hl.labels) {
        const before = placed.length;
        put(shortLabel(t, 44), nodeX(i), nodeY(i), 11.5, T.labelSecondary, 0.95, false, 12 * dpr);
        if (placed.length > before && ++hlPlaced >= 85) break;
      }
    }

    if (hov >= 0 && hov !== sel && (!hl || !hl.centers.includes(hov))) {
      put(shortLabel(cachedTitleOf(hov), 62), nodeX(hov), nodeY(hov), 12, T.labelPrimary, 1, true, 14 * dpr);
    }

    if (hideBg()) { ctx.globalAlpha = 1; return; }

    const md = minDeg, dc = drawCount(), G = 1 - grav;
    const padPxX = 80 * dpr, padPxY = 24 * dpr;
    const c00 = screenToWorld(-padPxX, -padPxY), c10 = screenToWorld(W + padPxX, -padPxY);
    const c01 = screenToWorld(-padPxX, H + padPxY), c11 = screenToWorld(W + padPxX, H + padPxY);
    const vx0 = Math.min(c00[0], c10[0], c01[0], c11[0]);
    const vx1 = Math.max(c00[0], c10[0], c01[0], c11[0]);
    const vy0 = Math.min(c00[1], c10[1], c01[1], c11[1]);
    const vy1 = Math.max(c00[1], c10[1], c01[1], c11[1]);
    const [wxCam, wyCam] = screenToWorld(W * 0.5, H * 0.5);
    const labeledHubs = new Set();

    // 1) Rótulos de comunidades: entrada logarítmica por tamanho, saída pelo raio espacial real na tela
    if (filterComm < 0) {
      const commCand = [];
      for (let k = 0; k < commsBySize.length; k++) {
        const c = commsBySize[k];
        if (counts[c] < MIN_COMM_LABEL_SIZE) break;
        const zi = commZIn[c];
        if (cam.zoom <= zi) break;
        const hub = hubOf[c];
        if (hub < 0 || deg[hub] < md || rankOf[hub] >= dc) continue;
        if (hasFilter && commVisCount[c] < 10) continue;
        const zf = zi * 1.25;
        const effR = Math.max(commRad[c] * G, 0.012);
        const zfd = Math.max(zf * 2.2, 0.55 / (0.98 * effR));
        const zo = zfd * 1.55;
        if (cam.zoom >= zo) continue;
        const c2 = c * 2;
        const wx = c0[c2] * spread + (commLabX0[c] - c0[c2]) * G;
        const wy = c0[c2 + 1] * spread + (commLabY0[c] - c0[c2 + 1]) * G;
        if (wx < vx0 || wx > vx1 || wy < vy0 || wy > vy1) continue;
        const ca = Math.min(1, (cam.zoom - zi) / (zf - zi)) * Math.min(1, (zo - cam.zoom) / (zo - zfd));
        if (ca <= 0.04) continue;
        const d2 = ((wx - wxCam) * cam.zoom) ** 2 + ((wy - wyCam) * cam.zoom) ** 2;
        commCand.push({ c, hub, wx, wy, ca, prio: ca - 0.15 * Math.min(1, d2) });
      }
      commCand.sort((a, b) => (b.prio - a.prio) || (counts[b.c] - counts[a.c]));
      let commPlaced = 0;
      for (let k = 0; k < commCand.length && commPlaced < 60; k++) {
        const { c, hub, wx, wy, ca } = commCand[k];
        const fSize = counts[c] >= 20000 ? 15 : counts[c] >= 1000 ? 13.5 : 12.5;
        const before = placed.length;
        put(shortLabel(commNames[c], 38), wx, wy, fSize, commLabelColor(c, T.isLight), ca, true);
        if (placed.length > before) {
          labeledHubs.add(hub);
          commPlaced++;
        }
      }
    }

    // 2) Rótulos de artigos: vista ampla usa top global; zoom aproximado usa células visíveis do grid espacial
    if (cam.zoom >= 1.45) {
      const liveX = i => { const c2 = comm[i] * 2; return c0[c2] * spread + (pos0[i * 2] - c0[c2]) * G; };
      const liveY = i => { const c2 = comm[i] * 2; return c0[c2 + 1] * spread + (pos0[i * 2 + 1] - c0[c2 + 1]) * G; };
      const maxArt = Math.min(90, Math.floor(10 + 15 * Math.log2(cam.zoom)));
      const pyOff = cam.zoom >= 6 ? 8 * dpr : 0;
      const gx0 = gcellX(vx0), gx1 = gcellX(vx1), gy0 = gcellY(vy0), gy1 = gcellY(vy1);
      const nCells = (gx1 - gx0 + 1) * (gy1 - gy0 + 1);
      let artPlaced = 0;

      if (!gridSynced || nCells > 2200) {
        const lim = Math.min(dc, Math.floor(130 * cam.zoom * cam.zoom));
        for (let r = 0; r < lim && artPlaced < maxArt; r++) {
          const i = byDeg[r];
          if (deg[i] < md) break;
          if (hasFilter && !passByNode[i]) continue;
          if (labeledHubs.has(i) || (filterComm >= 0 && comm[i] !== filterComm)) continue;
          const wx = liveX(i), wy = liveY(i);
          if (wx < vx0 || wx > vx1 || wy < vy0 || wy > vy1) continue;
          const before = placed.length;
          const major = deg[i] >= 1500;
          put(shortLabel(cachedTitleOf(i), 44), wx, wy, major ? 12.5 : 12, T.labelSecondary, 0.88, major, pyOff);
          if (placed.length > before) artPlaced++;
        }
      } else {
        const perCell = nCells > 400 ? 10 : nCells > 80 ? 28 : 80;
        const cand = [];
        for (let gy = gy0; gy <= gy1; gy++) {
          const row = gy * GS;
          for (let gx = gx0; gx <= gx1; gx++) {
            let taken = 0;
            for (let i = gridHead[row + gx]; i !== -1; i = gridNext[i]) {
              if (deg[i] < md || rankOf[i] >= dc) break;
              if (hasFilter && !passByNode[i]) continue;
              if (labeledHubs.has(i) || (filterComm >= 0 && comm[i] !== filterComm)) continue;
              const wx = liveX(i), wy = liveY(i);
              if (wx >= vx0 && wx <= vx1 && wy >= vy0 && wy <= vy1) {
                cand.push(i);
                if (++taken >= perCell) break;
              }
            }
          }
        }
        cand.sort((a, b) => rankOf[a] - rankOf[b]);
        for (let k = 0; k < cand.length && artPlaced < maxArt; k++) {
          const i = cand[k];
          const before = placed.length;
          const major = deg[i] >= 1500;
          put(shortLabel(cachedTitleOf(i), 44), liveX(i), liveY(i), major ? 12.5 : 12, T.labelSecondary, 0.90, major, pyOff);
          if (placed.length > before) artPlaced++;
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  (function frame() {
    if (inLocalNet() && netSim.alpha > 0.004) {
      GraphAlgos.stepNetLayout(netSim, netSim.nodes.length > 1200 ? 1 : 2);
      updateHLPositions();
      dirty = labelsDirty = true;
    }
    if (target) {
      const da = normAngle(target.angle - cam.angle);
      cam.zoom += (target.zoom - cam.zoom) * 0.12;
      cam.panX += (target.panX - cam.panX) * 0.12;
      cam.panY += (target.panY - cam.panY) * 0.12;
      cam.angle = normAngle(cam.angle + da * 0.12);
      syncRotUI();
      dirty = labelsDirty = true;
      if (Math.abs(target.zoom - cam.zoom) < 0.005 && Math.abs(target.panX - cam.panX) < 0.3 && Math.abs(target.panY - cam.panY) < 0.3 && Math.abs(da) < 0.002) {
        Object.assign(cam, target);
        syncRotUI();
        target = null;
      }
    }
    if (dirty) { dirty = false; render(); }
    if (labelsDirty) { labelsDirty = false; drawLabels(); }
    requestAnimationFrame(frame);
  })();

  // --- Hover / clique ---
  function nearest(mx, my) {
    const s = scale(), [wx, wy] = screenToWorld(mx, my);
    const r = Math.max(10, 14 * nodeSize) * dpr / s, md = minDeg, dc = drawCount();
    let best = r * r, hit = -1;
    if (focusPath()) {
      for (const i of pathHL.fit) {
        const dx = pos[i * 2] - wx, dy = pos[i * 2 + 1] - wy, d = dx * dx + dy * dy;
        if (d < best) { best = d; hit = i; }
      }
      return hit;
    }
    if (inLocalNet()) {
      const ns = netSim.nodes, nx = netSim.x, ny = netSim.y;
      for (let k = 0; k < ns.length; k++) {
        const dx = nx[k] - wx, dy = ny[k] - wy, d = dx * dx + dy * dy;
        if (d < best) { best = d; hit = ns[k]; }
      }
      return hit;
    }
    for (let gy = gcellY(wy - r); gy <= gcellY(wy + r); gy++)
      for (let gx = gcellX(wx - r); gx <= gcellX(wx + r); gx++)
        for (let i = gridHead[gy * GS + gx]; i !== -1; i = gridNext[i]) {
          if (deg[i] < md || rankOf[i] >= dc) break;
          if (hasFilter && !passByNode[i]) continue;
          if (filterComm >= 0 && comm[i] !== filterComm) continue;
          const dx = pos[i * 2] - wx, dy = pos[i * 2 + 1] - wy, d = dx * dx + dy * dy;
          if (d < best) { best = d; hit = i; }
        }
    return hit;
  }

  function updateHoverEdges(h) {
    if (h < 0 || hl) { hovEdgeCount = 0; return; }
    const hx = nodeX(h), hy = nodeY(h), dc = drawCount(), md = minDeg;
    let cnt = 0;
    for (let k = g.outOff[h], e = g.outOff[h + 1]; k < e && cnt < MAX_HOV_EDGES; k++) {
      const v = g.outAdj[k];
      if (v === h || rankOf[v] >= dc || deg[v] < md || (hasFilter && !passByNode[v])) continue;
      const o = cnt * 4;
      hovEdgePts[o] = hx; hovEdgePts[o + 1] = hy;
      hovEdgePts[o + 2] = nodeX(v); hovEdgePts[o + 3] = nodeY(v);
      cnt++;
    }
    for (let k = g.inOff[h], e = g.inOff[h + 1]; k < e && cnt < MAX_HOV_EDGES; k++) {
      const v = g.inAdj[k];
      if (v === h || rankOf[v] >= dc || deg[v] < md || (hasFilter && !passByNode[v])) continue;
      const o = cnt * 4;
      hovEdgePts[o] = nodeX(v); hovEdgePts[o + 1] = nodeY(v);
      hovEdgePts[o + 2] = hx; hovEdgePts[o + 3] = hy;
      cnt++;
    }
    hovEdgeCount = cnt * 2;
    if (hovEdgeCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, hovEdgeBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, hovEdgePts.subarray(0, hovEdgeCount * 2));
    }
  }

  function hover(e) {
    const h = nearest(e.clientX * dpr, e.clientY * dpr);
    if (h !== hov) {
      hov = h;
      canvas.style.cursor = h >= 0 ? 'pointer' : 'grab';
      if (h >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, hovBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([nodeX(h), nodeY(h)]), gl.DYNAMIC_DRAW);
      }
      updateHoverEdges(h);
      dirty = labelsDirty = true;
    }
    if (h < 0) return tooltip.classList.add('hidden');
    const hYear = metaYear && metaYear[h] > 0 ? `${metaYear[h]} · ` : '';
    tooltip.innerHTML = `<div class="ttTitle">${esc(titleOf(h))}</div>` +
      `<div class="ttMeta"><span class="dot" style="background:${rgb(comm[h])}"></span>` +
      `<span>${esc(shortLabel(commTitle(comm[h]), 40))}</span><span>·</span>` +
      `<span class="monoMeta">${hYear}${GraphAlgos.inDegree(g, h).toLocaleString()} cit. · ${GraphAlgos.outDegree(g, h).toLocaleString()} refs</span></div>`;
    tooltip.style.left = '0px';
    tooltip.style.top = '0px';
    tooltip.classList.remove('hidden');
    const tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
    tooltip.style.left = Math.max(8, Math.min(e.clientX + 14, innerWidth - tw - 12)) + 'px';
    tooltip.style.top = Math.max(8, Math.min(e.clientY + 14, innerHeight - th - 12)) + 'px';
  }

  canvas.onclick = e => {
    if (moved || e.detail > 1 || e.button !== 0) return;
    const h = nearest(e.clientX * dpr, e.clientY * dpr);
    // só o caminho na tela: clique seleciona/inspeciona o nó sem desfazer o caminho
    if (focusPath()) {
      if (h >= 0) { selectNodeInPath(h); flyTo(pos[h * 2], pos[h * 2 + 1], Math.max(cam.zoom, 10)); }
      return;
    }
    if (netMode) {
      if (h >= 0) {
        if (netSources.size === 0) {
          savedGlobalCam = { zoom: cam.zoom, panX: cam.panX, panY: cam.panY, angle: cam.angle };
          lastNetSeedMs = performance.now();
          netSources.set(h, 1);
          computeNet();
          if (netHL) fitNodes(netHL.fit);
        }
        selectNodeInNet(h);
      } else if (netSources.size > 0) {
        sel = -1;
        infoPanel.classList.add('hidden');
        $('expandFromInfo').classList.add('hidden');
        setStatus();
        dirty = true;
      }
      return;
    }
    h < 0 ? clearSelection() : selectNode(h);
  };

  // --- Destaques (vizinhança / caminho) ---
  // hl = { layers: [{ color: [r,g,b,a], lineAlpha, ptAlpha, size, thick, pairs: [a,b,...], pts: [i,...] }],
  //        centers: [i], centerTitles: [], labels: [[i, titulo]], fit: [i], status }
  const LEVEL_COLORS = [[0.95, 0.72, 0.28], [0.28, 0.80, 0.56], [0.38, 0.64, 0.98], [0.66, 0.50, 0.94], [0.92, 0.44, 0.66]];
  const PATH_COLOR = [0.851, 0.306, 0.204, 0.95];
  const cssColor = c => `rgb(${c.slice(0, 3).map(v => Math.round(v * 255))})`;

  function updateSelBuf() {
    if (sel < 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, selBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([nodeX(sel), nodeY(sel)]), gl.DYNAMIC_DRAW);
  }

  function fillHLBuffers(pts, lines) {
    let lw = 0, pw = 0;
    for (const i of hl.centers) { pts[pw++] = nodeX(i); pts[pw++] = nodeY(i); }
    for (const L of hl.layers) {
      for (let k = 0; k < L.pairs.length; k += 2) {
        const a = L.pairs[k], b = L.pairs[k + 1];
        lines[lw++] = nodeX(a); lines[lw++] = nodeY(a);
        lines[lw++] = nodeX(b); lines[lw++] = nodeY(b);
      }
      for (const i of L.pts) { pts[pw++] = nodeX(i); pts[pw++] = nodeY(i); }
    }
  }

  function uploadHL() {
    if (!hl) { hlRanges = null; return; }
    let nPairs = 0, nPts = hl.centers.length;
    for (const L of hl.layers) { nPairs += L.pairs.length / 2; nPts += L.pts.length; }
    const lines = new Float32Array(nPairs * 4), pts = new Float32Array(nPts * 2), scales = new Float32Array(nPts);
    let lw = 0, pw = 0, sw = 0;
    for (let k = 0; k < hl.centers.length; k++) scales[sw++] = 1.35;
    hlRanges = hl.layers.map(L => {
      const R = { lineStart: lw / 2, lineCount: L.pairs.length, ptStart: pw / 2, ptCount: L.pts.length };
      lw += L.pairs.length * 2;
      pw += L.pts.length * 2;
      for (const i of L.pts) scales[sw++] = 1.0 + 0.70 * Math.min(1, Math.log(1 + deg[i]) / 8.5);
      return R;
    });
    hl._pts = pts;
    hl._lines = lines;
    fillHLBuffers(pts, lines);
    gl.bindBuffer(gl.ARRAY_BUFFER, hlPtBuf);
    gl.bufferData(gl.ARRAY_BUFFER, pts, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, hlPtScaleBuf);
    gl.bufferData(gl.ARRAY_BUFFER, scales, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, hlLnBuf);
    gl.bufferData(gl.ARRAY_BUFFER, lines, gl.DYNAMIC_DRAW);
  }

  function updateHLPositions() {
    if (!hl || !hl._pts || !hl._lines) return;
    fillHLBuffers(hl._pts, hl._lines);
    gl.bindBuffer(gl.ARRAY_BUFFER, hlPtBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, hl._pts);
    gl.bindBuffer(gl.ARRAY_BUFFER, hlLnBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, hl._lines);
    if (sel >= 0) updateSelBuf();
    if (hov >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, hovBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([nodeX(hov), nodeY(hov)]), gl.DYNAMIC_DRAW);
    }
  }

  function refreshHL() {
    hl = pathHL || (netMode ? netHL : hoodHL);
    if (hl) hovEdgeCount = 0;
    uploadHL();
    setStatus();
    dirty = labelsDirty = true;
  }

  const SH = 2 ** Math.ceil(Math.log2(N + 1));
  // ordena nós por grau decrescente (chave numérica = grau * SH + índice; sort nativo de Float64Array)
  function byDegree(list) {
    const keys = new Float64Array(list.length);
    for (let k = 0; k < list.length; k++) keys[k] = deg[list[k]] * SH + list[k];
    keys.sort();
    const outList = new Int32Array(list.length);
    for (let k = 0; k < keys.length; k++) outList[k] = keys[keys.length - 1 - k] % SH;
    return outList;
  }

  function fitNodes(list) {
    const c = Math.cos(cam.angle), sn = Math.sin(cam.angle);
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (const i of list) {
      const x = nodeX(i), y = nodeY(i);
      const rx = x * c - y * sn, ry = x * sn + y * c;
      x0 = Math.min(x0, rx); x1 = Math.max(x1, rx);
      y0 = Math.min(y0, ry); y1 = Math.max(y1, ry);
    }
    const rcx = (x0 + x1) / 2, rcy = (y0 + y1) / 2;
    flyTo(c * rcx + sn * rcy, -sn * rcx + c * rcy, Math.min(40, Math.max(0.1, 1.35 / Math.max(x1 - x0, y1 - y0, 0.04))));
  }

  function fillNeighborsList(level1) {
    const shown = level1.slice(0, 24);
    $('infoNeighbors').textContent = `${shown.length} / ${level1.length.toLocaleString()}`;
    const nl = $('neighborsList');
    nl.innerHTML = '';
    for (const ni of shown) {
      const t = titleOf(ni);
      const chip = document.createElement('span');
      chip.className = 'neighborChip';
      chip.title = t;
      const lbl = document.createElement('span');
      lbl.className = 'chipLabel';
      lbl.textContent = t;
      chip.appendChild(lbl);
      chip.style.setProperty('--c', rgb(comm[ni]));
      chip.onclick = () => {
        if (netMode) {
          if (!netNodeSet.has(ni)) { netSources.set(ni, 1); computeNet(); }
          selectNodeInNet(ni);
          flyTo(nodeX(ni), nodeY(ni), Math.max(cam.zoom, 4));
        } else if (focusPath()) {
          selectNodeInPath(ni);
          flyTo(pos[ni * 2], pos[ni * 2 + 1]);
        } else {
          selectNode(ni);
          flyTo(pos[ni * 2], pos[ni * 2 + 1]);
        }
      };
      nl.appendChild(chip);
    }
  }

  function populateInfoPanel(i, keepPath = false) {
    sel = i;
    selTitle = titleOf(i);
    if (!keepPath) pathHL = null;
    updateSelBuf();
    $('infoTitle').textContent = selTitle;
    $('infoDeg').textContent = `${deg[i].toLocaleString()} (${GraphAlgos.inDegree(g, i).toLocaleString()} cit. · ${GraphAlgos.outDegree(g, i).toLocaleString()} refs)`;
    $('infoDeg').title = 'Total de conexões (citado por · referências)';
    const cName = commTitle(comm[i]);
    $('infoComm').textContent = cName;
    $('infoComm').title = cName;
    $('infoCommDot').style.background = rgb(comm[i]);
    $('articleLink').href = /^W\d+$/.test(selTitle)
      ? 'https://openalex.org/' + selTitle
      : 'https://openalex.org/works?page=1&filter=title.search:' + encodeURIComponent(selTitle.replace(/[,:|]/g, ' '));
    const doi = doiOf(i);
    if (doi) {
      $('doiLink').textContent = doi;
      $('doiLink').href = 'https://doi.org/' + encodeURI(doi);
      $('infoDoiRow').classList.remove('hidden');
    } else {
      $('infoDoiRow').classList.add('hidden');
    }
    renderInfoExtra(i);
    infoPanel.classList.remove('hidden');
  }

  function renderInfoExtra(i) {
    const el = $('infoExtraRow');
    if (!metaHeader) { el.classList.add('hidden'); return; }
    const parts = [];
    if (metaYear[i] > 0) parts.push(`<span class="metaBadge">${metaYear[i]}</span>`);
    if (metaFlags[i] & 1) parts.push('<span class="metaBadge oa">Open Access</span>');
    const tId = metaTopic[i];
    if (tId > 0 && metaHeader.topics[tId]) {
      const tName = metaHeader.topics[tId];
      parts.push(`<span title="${esc(tName)}">${esc(shortLabel(tName, 42))}</span>`);
    }
    if (parts.length) {
      el.innerHTML = parts.join('');
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  }

  const hoodTreeMark = new Uint32Array(N);
  let hoodTreeStamp = 0;

  // --- Vizinhança: BFS até `hoodDepth` a partir do nó selecionado ---
  // Contagens por nível são exatas; o desenho mostra só os nós de maior grau
  // (até `maxShown`, dividido entre os níveis), ligados por arestas da árvore da BFS.
  function computeHood() {
    if (sel < 0) { hoodHL = null; return refreshHL(); }
    const r = GraphAlgos.bfsFast(g, sel, hoodDepth, hoodDir);
    const reached = r.levelStart.length - 2;
    if (hoodTreeStamp >= 0x7ffffffe) { hoodTreeMark.fill(0); hoodTreeStamp = 0; }
    const stamp = ++hoodTreeStamp;
    hoodTreeMark[sel] = stamp;
    const layers = [], labels = [], fit = [sel], rows = [];
    let remaining = maxShown, nLabels = 0, level1 = [];

    for (let d = 1; d <= reached; d++) {
      const cand = [];
      for (let k = r.levelStart[d]; k < r.levelStart[d + 1]; k++) {
        const v = r.order[k];
        if (hoodTreeMark[r.parent[v]] === stamp) cand.push(v);
      }
      const sorted = byDegree(cand);
      if (d === 1) level1 = sorted;
      const take = Math.min(sorted.length, Math.ceil(remaining / (reached - d + 1)));
      remaining -= take;
      const col = LEVEL_COLORS[d - 1];
      const la = Math.max(0.18, 0.55 - 0.08 * (d - 1));
      const L = { color: [...col, la], lineAlpha: la, ptAlpha: 1.0, size: 1 - 0.10 * (d - 1), thick: false, pairs: [], pts: [] };
      for (let k = 0; k < take; k++) {
        const v = sorted[k];
        hoodTreeMark[v] = stamp;
        L.pairs.push(r.parent[v], v);
        L.pts.push(v);
        fit.push(v);
        if (nLabels < 14 && k < (d === 1 ? 8 : 3)) { labels.push([v, titleOf(v)]); nLabels++; }
      }
      layers.push(L);
      rows.push({ d, total: r.levelStart[d + 1] - r.levelStart[d], shown: take });
    }
    hoodHL = { layers, centers: [sel], centerTitles: [selTitle], labels, fit };

    // painel: níveis
    const list = $('levelList');
    list.innerHTML = '';
    for (const row of rows) {
      const el = document.createElement('div');
      el.className = 'levelRow';
      el.innerHTML = `<span class="dot" style="background:${cssColor(LEVEL_COLORS[row.d - 1])}"></span><span>Nível ${row.d}</span>` +
        `<span class="cnt">${row.total.toLocaleString()}${row.shown < row.total ? ` (${row.shown.toLocaleString()})` : ''}</span>`;
      list.appendChild(el);
    }
    if (!rows.length) list.innerHTML = '<div class="monoMeta">Sem conexões nessa direção.</div>';
    const total = r.order.length - 1;
    $('fitHood').textContent = `Enquadrar (${total.toLocaleString()})`;

    fillNeighborsList(level1);
    refreshHL();
  }

  function clearSelection() {
    sel = -1;
    hoodHL = null;
    infoPanel.classList.add('hidden');
    $('expandFromInfo').classList.add('hidden');
    refreshHL();
  }

  function selectNode(i) {
    populateInfoPanel(i);
    $('hoodControls').classList.remove('hidden');
    $('startNet').classList.remove('hidden');
    $('expandFromInfo').classList.add('hidden');
    computeHood();
  }

  function selectNodeInNet(i) {
    populateInfoPanel(i);
    $('hoodControls').classList.add('hidden');
    $('startNet').classList.add('hidden');
    $('expandFromInfo').classList.remove('hidden');
    const seen = new Set([i]), nb = [];
    GraphAlgos.forEachNeighbor(g, i, netDir, v => { if (!seen.has(v)) { seen.add(v); nb.push(v); } });
    fillNeighborsList(byDegree(nb));
    setStatus();
    dirty = labelsDirty = true;
  }

  function selectNodeInPath(i) {
    populateInfoPanel(i, true);
    $('hoodControls').classList.add('hidden');
    $('startNet').classList.remove('hidden');
    $('expandFromInfo').classList.add('hidden');
    const seen = new Set([i]), nb = [];
    GraphAlgos.forEachNeighbor(g, i, 'both', v => { if (!seen.has(v)) { seen.add(v); nb.push(v); } });
    fillNeighborsList(byDegree(nb));
    dirty = labelsDirty = true;
  }

  // --- Modo Rede: múltiplas fontes com expansão incremental por duplo clique ---
  function applyNetEdgeAlpha() {
    if (!netHL) return;
    let totalEdges = 0;
    for (const L of netHL.layers) totalEdges += L.pairs.length / 2;
    const effAlpha = netEdgeAlpha / (1 + 0.38 * Math.log10(1 + totalEdges / 50));
    netHL.layers.forEach(L => {
      if (L.isCross) L.lineAlpha = Math.max(0.015, effAlpha * 0.35);
      else L.lineAlpha = Math.max(0.03, effAlpha * Math.pow(0.82, (L.hop || 1) - 1));
    });
  }

  function computeNet(reheat = true) {
    if (!netMode || netSources.size === 0) {
      GraphAlgos.syncNetLayout(netSim, null);
      netHL = null;
      netNodeSet = new Set();
      $('netSummary').textContent = 'Selecione um artigo ou busque pelo título.';
      $('netSourcesList').innerHTML = '';
      return refreshHL();
    }
    const r = GraphAlgos.buildNetwork(g, Array.from(netSources.entries()), netDir, {
      maxPerLevel: netCap, deg, includeCrossEdges: true
    });
    netNodeSet = new Set(r.nodes);
    const centers = Array.from(netSources.keys());
    GraphAlgos.syncNetLayout(netSim, r, { comm, sources: centers, reheat });
    if (reheat) GraphAlgos.stepNetLayout(netSim, r.nodes.length > 1500 ? 12 : 22);

    let maxHop = 1;
    for (let k = 0; k < r.minHop.length; k++) if (r.minHop[k] > maxHop) maxHop = r.minHop[k];
    for (let k = 0; k < r.treePairs.length; k++) if (r.treePairs[k][2] > maxHop) maxHop = r.treePairs[k][2];

    const totalEdges = r.treePairs.length + (netCross ? r.crossPairs.length : 0);
    const layers = [];
    if (netCross && r.crossPairs.length > 0) {
      const flat = [];
      for (let k = 0; k < r.crossPairs.length; k++) flat.push(r.crossPairs[k][0], r.crossPairs[k][1]);
      layers.push({ isCross: true, color: [0.45, 0.65, 0.90, 0.1], lineAlpha: 0.1, ptAlpha: 1.0, size: 0.7, thick: false, pairs: flat, pts: [] });
    }
    const ptsByHop = Array.from({ length: maxHop + 1 }, () => []);
    const pairsByHop = Array.from({ length: maxHop + 1 }, () => []);
    for (let k = 0; k < r.nodes.length; k++) {
      const h = r.minHop[k];
      if (h >= 1) ptsByHop[h].push(r.nodes[k]);
    }
    for (let k = 0; k < r.treePairs.length; k++) {
      const [u, v, h] = r.treePairs[k];
      pairsByHop[h].push(u, v);
    }
    for (let h = 1; h <= maxHop; h++) {
      if (!ptsByHop[h].length && !pairsByHop[h].length) continue;
      const col = LEVEL_COLORS[(h - 1) % LEVEL_COLORS.length];
      layers.push({
        hop: h,
        color: [...col, 0.16],
        lineAlpha: 0.16,
        ptAlpha: 1.0,
        size: Math.max(0.65, 1.0 - 0.08 * (h - 1)),
        thick: false,
        pairs: pairsByHop[h],
        pts: ptsByHop[h]
      });
    }

    const centerTitles = centers.map(titleOf);
    const centerSet = new Set(centers);
    const nonCenters = byDegree(r.nodes.filter(v => !centerSet.has(v)));
    const labels = [];
    for (let k = 0; k < nonCenters.length && labels.length < 1500; k++) labels.push([nonCenters[k], titleOf(nonCenters[k])]);

    netHL = {
      layers,
      centers,
      centerTitles,
      labels,
      fit: r.nodes,
      status: `Rede: ${r.nodes.length.toLocaleString()} artigos · ${centers.length} raiz${centers.length > 1 ? 'es' : ''}`
    };
    applyNetEdgeAlpha();

    $('netSummary').textContent = `${r.nodes.length.toLocaleString()} artigos · ${totalEdges.toLocaleString()} citações` +
      (r.truncated ? ' (truncado)' : '');

    const listEl = $('netSourcesList');
    listEl.innerHTML = '';
    for (const [src, depth] of netSources.entries()) {
      const row = document.createElement('div');
      row.className = 'netSrcRow';
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = rgb(comm[src]);
      const name = document.createElement('span');
      name.className = 'netSrcTitle';
      name.textContent = titleOf(src);
      name.title = name.textContent;
      name.onclick = () => { selectNodeInNet(src); flyTo(nodeX(src), nodeY(src), Math.max(cam.zoom, 4)); };
      const badge = document.createElement('span');
      badge.className = 'netBadge';
      badge.textContent = `p${depth}`;
      const btnPlus = document.createElement('button');
      btnPlus.textContent = '+1';
      btnPlus.title = 'Expandir +1 nível';
      btnPlus.onclick = () => { expandNetNode(src, false); selectNodeInNet(src); };
      const btnDel = document.createElement('button');
      btnDel.textContent = '×';
      btnDel.title = 'Remover da rede';
      btnDel.onclick = () => {
        netSources.delete(src);
        computeNet();
        if (sel === src && netSources.size === 0) { sel = -1; infoPanel.classList.add('hidden'); }
      };
      row.append(dot, name, badge, btnPlus, btnDel);
      listEl.appendChild(row);
    }
    refreshHL();
    if (sel >= 0) updateSelBuf();
  }

  function expandNetNode(i, fitAfter = false) {
    if (netSources.size === 0 && !savedGlobalCam) {
      savedGlobalCam = { zoom: cam.zoom, panX: cam.panX, panY: cam.panY, angle: cam.angle };
    }
    const cur = netSources.get(i) || 0;
    const res = GraphAlgos.expandSourceDepth(g, netNodeSet, i, cur, netDir, 8);
    if (res.added === 0 && cur > 0) {
      $('netSummary').textContent = `Sem novos vizinhos para "${titleOf(i)}" nessa direção (rede: ${netNodeSet.size.toLocaleString()} artigos).`;
      return;
    }
    if (res.depth === cur) {
      if (!netSources.has(i)) netSources.set(i, 1);
      else return;
    } else {
      netSources.set(i, res.depth);
    }
    computeNet();
    if (fitAfter && netHL) fitNodes(netHL.fit);
  }

  function setNetMode(on, seedNode = -1) {
    const wasOn = netMode;
    netMode = on;
    $('btnNet').classList.toggle('active', on);
    $('netPanel').classList.toggle('hidden', !on);
    if (on) {
      if (!wasOn && !savedGlobalCam) savedGlobalCam = { zoom: cam.zoom, panX: cam.panX, panY: cam.panY, angle: cam.angle };
      clearPath();
      pathPanel.classList.add('hidden');
      $('btnPath').classList.remove('active');
      hoodHL = null;
      if (seedNode >= 0) {
        netSources.clear();
        netSources.set(seedNode, 1);
        computeNet();
        if (netHL) fitNodes(netHL.fit);
        selectNodeInNet(seedNode);
      } else if (netSources.size > 0) {
        computeNet(false);
        if (netHL) fitNodes(netHL.fit);
        if (sel >= 0) selectNodeInNet(sel);
      } else if (sel >= 0) {
        netSources.set(sel, 1);
        computeNet();
        if (netHL) fitNodes(netHL.fit);
        selectNodeInNet(sel);
      } else {
        computeNet();
      }
    } else {
      $('hoodControls').classList.remove('hidden');
      $('startNet').classList.remove('hidden');
      $('expandFromInfo').classList.add('hidden');
      if (sel >= 0) {
        selectNode(sel);
        flyTo(pos[sel * 2], pos[sel * 2 + 1], Math.max(savedGlobalCam ? savedGlobalCam.zoom : 1, 4));
      } else {
        if (savedGlobalCam) target = savedGlobalCam;
        refreshHL();
      }
      savedGlobalCam = null;
    }
  }

  const goto = i => {
    if (netMode) {
      if (netSources.size === 0 && !savedGlobalCam) savedGlobalCam = { zoom: cam.zoom, panX: cam.panX, panY: cam.panY, angle: cam.angle };
      if (!netNodeSet.has(i)) { netSources.set(i, 1); computeNet(); }
      selectNodeInNet(i);
      flyTo(nodeX(i), nodeY(i), Math.max(cam.zoom, 4));
      return;
    }
    selectNode(i);
    flyTo(pos[i * 2], pos[i * 2 + 1], 12);
  };
  $('clearSel').onclick = clearSelection;

  $('btnNet').onclick = () => setNetMode(!netMode);
  $('closeNet').onclick = () => setNetMode(false);
  $('startNet').onclick = () => setNetMode(true, sel);
  $('expandFromInfo').onclick = () => { if (sel >= 0) { expandNetNode(sel, false); selectNodeInNet(sel); } };
  $('netDir').onchange = e => { netDir = e.target.value; computeNet(); };
  $('sliderNetCap').oninput = e => {
    const v = +e.target.value;
    $('valNetCap').textContent = v >= 10000 ? 'Todos' : v.toLocaleString();
  };
  $('sliderNetCap').onchange = e => {
    const v = +e.target.value;
    netCap = v >= 10000 ? 0 : v;
    computeNet();
  };
  $('chkNetCross').onchange = e => { netCross = e.target.checked; computeNet(false); };
  $('sliderNetEdge').oninput = e => {
    netEdgeAlpha = +e.target.value;
    $('valNetEdge').textContent = netEdgeAlpha.toFixed(2);
    applyNetEdgeAlpha();
    dirty = true;
  };
  $('sliderNetSpread').oninput = e => {
    netSim.spread = +e.target.value;
    $('valNetSpread').textContent = netSim.spread.toFixed(1) + 'x';
    netSim.alpha = Math.max(netSim.alpha, 0.55);
    dirty = true;
  };
  $('netRelax').onclick = () => {
    if (inLocalNet()) { netSim.alpha = 0.9; dirty = true; }
  };
  $('netFit').onclick = () => { if (netHL) fitNodes(netHL.fit); };
  $('netClear').onclick = () => {
    netSources.clear();
    computeNet();
    if (savedGlobalCam) { target = savedGlobalCam; savedGlobalCam = null; }
  };

  $('sliderDepth').oninput = e => { $('valDepth').textContent = e.target.value; };
  $('sliderDepth').onchange = e => { hoodDepth = +e.target.value; computeHood(); if (hoodHL) fitNodes(hoodHL.fit); };
  $('sliderMaxShown').oninput = e => { $('valMaxShown').textContent = (+e.target.value).toLocaleString(); };
  $('sliderMaxShown').onchange = e => { maxShown = +e.target.value; computeHood(); };
  $('hoodDir').onchange = e => { hoodDir = e.target.value; computeHood(); };
  $('fitHood').onclick = () => { if (hoodHL) fitNodes(hoodHL.fit); };

  // --- Busca: títulos e DOIs ---
  // O índice rápido só tem artigos de grau >= 60; buscas por DOI ou "Buscar em todos" varrem todo o grafo.
  const pool = [];
  for (let i = 0; i < N; i++) if (deg[i] >= 60) { const t = titleOf(i); pool.push({ i, t, l: t.toLowerCase(), d: deg[i] }); }
  pool.sort((a, b) => b.d - a.d);
  const rank = (arr, q) => arr.sort((a, b) => (b.l.startsWith(q) - a.l.startsWith(q)) || (b.d - a.d)).slice(0, 8);

  const encoder = new TextEncoder();
  const normalizeDoiQuery = raw => raw.trim().toLowerCase().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)+/i, '').trim();
  const looksLikeDoi = raw => {
    const s = raw.trim().toLowerCase();
    return s.startsWith('10.') || s.includes('doi.org/') || s.startsWith('doi:');
  };

  function searchByDoi(qNorm, maxRes = 8) {
    if (!doiBytes || !qNorm) return [];
    const q = encoder.encode(qNorm);
    const qLen = q.length;
    if (qLen === 0) return [];
    const isPrefix10 = qNorm.startsWith('10.') && qLen >= 4;
    const matches = [];
    const qFirst = q[0], qLast = q[qLen - 1], q3 = isPrefix10 ? q[3] : 0;
    for (let i = 0; i < N; i++) {
      const a = doiOff[i];
      let b = doiOff[i + 1];
      if (b > a && doiBytes[b - 1] === 10) b--;
      if (b > a && doiBytes[b - 1] === 13) b--;
      const len = b - a;
      if (len < qLen) continue;
      let matchPos = -1;
      if (isPrefix10) {
        if (doiBytes[a + 3] !== q3 || doiBytes[a + qLen - 1] !== qLast) continue;
        let ok = true;
        for (let k = 0; k < qLen; k++) {
          if (doiBytes[a + k] !== q[k]) { ok = false; break; }
        }
        if (ok) matchPos = a;
      } else {
        const lim = b - qLen;
        for (let p = a; p <= lim; p++) {
          if (doiBytes[p] !== qFirst || doiBytes[p + qLen - 1] !== qLast) continue;
          let ok = true;
          for (let k = 1; k < qLen - 1; k++) {
            if (doiBytes[p + k] !== q[k]) { ok = false; break; }
          }
          if (ok) { matchPos = p; break; }
        }
      }
      if (matchPos >= 0) {
        const exact = len === qLen ? 2 : matchPos === a ? 1 : 0;
        matches.push({ i, t: titleOf(i), l: '', d: deg[i], doi: doiOf(i), exact });
        if (exact === 2 && matches.length >= maxRes) break;
        if (matches.length >= 200) break;
      }
    }
    matches.sort((x, y) => (y.exact - x.exact) || (y.d - x.d));
    return matches.slice(0, maxRes);
  }

  function fullSearch(q) {
    const out = [], seen = new Set();
    if (doiBytes && q.length >= 4) {
      for (const hit of searchByDoi(normalizeDoiQuery(q), 8)) {
        seen.add(hit.i);
        out.push(hit);
      }
    }
    const m = [];
    for (let i = 0; i < N && m.length < 3000; i++) {
      if (seen.has(i)) continue;
      const t = titleOf(i), l = t.toLowerCase();
      if (l.includes(q)) m.push({ i, t, l, d: deg[i] });
    }
    for (const hit of rank(m, q)) {
      if (out.length >= 8) break;
      out.push(hit);
    }
    return out;
  }

  function makeSearch(input, results, onPick, onEdit) {
    let first = null, focusIdx = -1;
    const hide = () => { results.classList.add('hidden'); focusIdx = -1; };
    const setFocus = idx => {
      const items = results.querySelectorAll('.searchItem[data-pick]');
      if (!items.length) { focusIdx = -1; return; }
      focusIdx = ((idx % items.length) + items.length) % items.length;
      items.forEach((el, k) => el.classList.toggle('focused', k === focusIdx));
      items[focusIdx].scrollIntoView({ block: 'nearest' });
    };
    const render = (m, q, full) => {
      first = m.length ? m[0] : null;
      focusIdx = -1;
      results.innerHTML = m.length ? '' : '<div class="searchItem" style="cursor:default">Nenhum artigo encontrado</div>';
      for (const p of m) {
        const item = document.createElement('div');
        item.className = 'searchItem';
        item.dataset.pick = '1';
        item.title = p.doi ? `${p.t}\nDOI: ${p.doi}` : p.t;
        item.innerHTML = p.doi
          ? `<div class="searchItemMain"><span>${esc(p.t)}</span><span class="searchDoi">${esc(p.doi)}</span></div><span class="searchDeg">${p.d}</span>`
          : `<span>${esc(p.t)}</span><span class="searchDeg">${p.d}</span>`;
        item._pick = p;
        item.onclick = () => { hide(); onPick(p); };
        results.appendChild(item);
      }
      if (!full) {
        const more = document.createElement('div');
        more.className = 'searchItem';
        more.style.color = 'var(--accent)';
        more.textContent = 'Buscar em todos os artigos';
        more.onclick = e => {
          e.stopPropagation();
          more.textContent = 'Buscando...';
          setTimeout(() => render(fullSearch(q), q, true));
        };
        results.appendChild(more);
      }
      results.classList.remove('hidden');
    };
    input.oninput = () => {
      if (onEdit) onEdit();
      const q = input.value.trim().toLowerCase();
      first = null;
      if (q.length < 2) return hide();
      if (looksLikeDoi(q)) {
        const qNorm = normalizeDoiQuery(q);
        if (qNorm.length < 5) return hide();
        if (doisLoading && !doiBytes) {
          first = null;
          focusIdx = -1;
          results.innerHTML = '<div class="searchItem" style="cursor:default">Carregando índice de DOIs...</div>';
          results.classList.remove('hidden');
          return;
        }
        if (doiBytes) return render(searchByDoi(qNorm), q, true);
      }
      render(rank(pool.filter(p => p.l.includes(q)).slice(0, 200), q), q, false);
    };
    input.onkeydown = e => {
      if (e.key === 'ArrowDown' && !results.classList.contains('hidden')) {
        e.preventDefault();
        setFocus(focusIdx < 0 ? 0 : focusIdx + 1);
      } else if (e.key === 'ArrowUp' && !results.classList.contains('hidden')) {
        e.preventDefault();
        setFocus(focusIdx < 0 ? -1 : focusIdx - 1);
      } else if (e.key === 'Escape' && !results.classList.contains('hidden')) {
        e.preventDefault();
        e.stopPropagation();
        hide();
        input.blur();
      } else if (e.key === 'Enter') {
        const items = results.querySelectorAll('.searchItem[data-pick]');
        const chosen = focusIdx >= 0 && items[focusIdx] ? items[focusIdx]._pick : first;
        if (chosen) { hide(); onPick(chosen); input.blur(); }
      }
    };
    document.addEventListener('click', e => {
      if (!input.contains(e.target) && !results.contains(e.target)) hide();
    });
  }

  makeSearch(searchInput, searchResults, p => { searchInput.value = p.t; goto(p.i); });
  makeSearch($('netSearch'), $('netSearchResults'), p => {
    $('netSearch').value = p.t;
    expandNetNode(p.i, true);
    selectNodeInNet(p.i);
  });

  // --- Menor caminho ---
  const pathPanel = $('pathPanel'), pathResult = $('pathResult');
  let pathFrom = -1, pathTo = -1;
  const pickInto = (inputId, set) => p => { $(inputId).value = p.t; set(p.i); };
  makeSearch($('pathFrom'), $('pathFromResults'), pickInto('pathFrom', i => pathFrom = i), () => { pathFrom = -1; });
  makeSearch($('pathTo'), $('pathToResults'), pickInto('pathTo', i => pathTo = i), () => { pathTo = -1; });

  const openPath = () => {
    if (netMode) setNetMode(false);
    pathPanel.classList.remove('hidden');
    $('btnPath').classList.add('active');
  };
  $('btnPath').onclick = () => {
    const opening = pathPanel.classList.contains('hidden');
    if (opening) {
      openPath();
    } else {
      pathPanel.classList.add('hidden');
      $('btnPath').classList.remove('active');
      clearPath();
    }
  };
  $('closePath').onclick = () => {
    pathPanel.classList.add('hidden');
    $('btnPath').classList.remove('active');
    clearPath();
  };
  $('setFrom').onclick = () => { if (sel < 0) return; pathFrom = sel; $('pathFrom').value = selTitle; openPath(); };
  $('setTo').onclick = () => { if (sel < 0) return; pathTo = sel; $('pathTo').value = selTitle; openPath(); };
  $('pathSwap').onclick = () => {
    [pathFrom, pathTo] = [pathTo, pathFrom];
    [$('pathFrom').value, $('pathTo').value] = [$('pathTo').value, $('pathFrom').value];
  };

  function clearPath() {
    pathHL = null;
    pathResult.innerHTML = '';
    refreshHL();
  }
  $('pathClear').onclick = clearPath;
  $('chkPathOnly').onchange = e => { pathOnly = e.target.checked; hov = -1; dirty = labelsDirty = true; };

  $('pathGo').onclick = () => {
    if (pathFrom < 0 || pathTo < 0) {
      pathResult.innerHTML = '<div class="warn">Selecione origem e destino.</div>';
      return;
    }
    pathResult.textContent = 'Calculando...';
    setTimeout(() => {
      const directed = $('pathDir').value === 'dir';
      const t0 = performance.now();
      const r = GraphAlgos.shortestPath(g, pathFrom, pathTo, directed);
      const ms = Math.round(performance.now() - t0);
      const info = `${r.visited.toLocaleString()} artigos · ${ms} ms`;
      if (!r.path) {
        pathHL = null;
        pathResult.innerHTML = `<div class="summary warn">Sem rota ${directed ? 'direcionada de citações' : 'entre os artigos'}.` +
          `${directed ? ' Tente Não direcionado.' : ''}</div><div class="monoMeta">${info}</div>`;
        return refreshHL();
      }
      const p = r.path;
      sel = -1; hoodHL = null;
      infoPanel.classList.add('hidden');
      const inner = p.slice(1, -1);
      pathHL = {
        layers: [{ color: PATH_COLOR, lineAlpha: 0.90, ptAlpha: 1.0, size: 1.1, thick: true, pairs: p.flatMap((v, k) => k ? [p[k - 1], v] : []), pts: inner }],
        centers: [p[0], p[p.length - 1]],
        centerTitles: [titleOf(p[0]), titleOf(p[p.length - 1])],
        labels: inner.map(v => [v, titleOf(v)]),
        fit: p,
        status: `Rota: ${r.length} salto${r.length === 1 ? '' : 's'}`,
      };
      pathResult.innerHTML = `<div class="summary">${r.length === 0 ? 'Origem e destino idênticos.' :
        `<b>${r.length}</b> salto${r.length === 1 ? '' : 's'}`}<div class="monoMeta">${info}</div></div>`;
      p.forEach((v, k) => {
        if (k) {
          const f = GraphAlgos.hasEdge(g, p[k - 1], v), b = GraphAlgos.hasEdge(g, v, p[k - 1]);
          const a = document.createElement('div');
          a.className = 'pathArrow';
          a.textContent = f && b ? '↕ citação mútua' : f ? '↓ cita' : '↑ citado por';
          pathResult.appendChild(a);
        }
        const step = document.createElement('div');
        step.className = 'pathStep';
        const chip = document.createElement('span');
        chip.className = 'neighborChip';
        chip.textContent = titleOf(v);
        chip.style.setProperty('--c', rgb(comm[v]));
        chip.onclick = () => { selectNodeInPath(v); flyTo(pos[v * 2], pos[v * 2 + 1], Math.max(cam.zoom, 10)); };
        step.appendChild(chip);
        pathResult.appendChild(step);
      });
      refreshHL();
      fitNodes(p);
    });
  };

  addEventListener('keydown', e => {
    if (bridge && bridge.isOpen()) return;
    const inInput = /INPUT|SELECT/.test(document.activeElement.tagName);
    if (e.key === 'Escape') {
      closePopovers();
      if (netMode) { netSources.clear(); setNetMode(false); }
      pathPanel.classList.add('hidden');
      $('btnPath').classList.remove('active');
      clearSelection(); clearPath(); document.activeElement.blur();
    } else if (!inInput && e.key === '/') {
      e.preventDefault();
      searchInput.focus();
    } else if (!inInput && (e.key === 'q' || e.key === 'Q')) {
      rotateBySmooth(-Math.PI / 12);
    } else if (!inInput && (e.key === 'e' || e.key === 'E')) {
      rotateBySmooth(Math.PI / 12);
    } else if (!inInput && e.key === '0') {
      setAngleSmooth(0);
    }
  });

  // Popovers de Vista, Grupos e Filtros
  const togglePopover = (btn, panel) => {
    const opening = panel.classList.contains('hidden');
    closePopovers();
    panel.classList.toggle('hidden', !opening);
    btn.classList.toggle('active', opening);
  };
  $('btnToggleControls').onclick = e => {
    e.stopPropagation();
    togglePopover($('btnToggleControls'), $('controlsPanel'));
  };
  $('btnToggleComms').onclick = e => {
    e.stopPropagation();
    togglePopover($('btnToggleComms'), $('commPanel'));
  };
  $('btnToggleFilters').onclick = e => {
    e.stopPropagation();
    togglePopover($('btnToggleFilters'), $('filtersPanel'));
  };
  document.addEventListener('click', e => {
    if (!$('topLeftHud').contains(e.target)) closePopovers();
  });

  // --- Filtros do Grafo + carga em segundo plano de meta.bin ---
  const LANG_NAMES = {
    en: 'Inglês', pt: 'Português', es: 'Espanhol', de: 'Alemão', fr: 'Francês',
    zh: 'Chinês', id: 'Indonésio', it: 'Italiano', ja: 'Japonês', ru: 'Russo',
    ko: 'Coreano', nl: 'Holandês', pl: 'Polonês', tr: 'Turco', ar: 'Árabe',
    ms: 'Malaio', ca: 'Catalão', uk: 'Ucraniano', cs: 'Tcheco', sv: 'Sueco',
  };
  const citFromSlider = v => v <= 20 ? v : Math.round(20 + Math.pow((v - 20) / 80, 2) * 980);
  let filterRaf = 0;

  function syncYearControls() {
    if (!metaYear) return;
    $('filterYearFrom').value = fYearFrom;
    $('filterYearTo').value = fYearTo;
    $('sliderYearFrom').value = fYearFrom;
    $('sliderYearTo').value = fYearTo;
    $('valYearRange').textContent = (fYearFrom <= metaMinYear && fYearTo >= metaMaxYear)
      ? `${metaMinYear}–${metaMaxYear}`
      : `${fYearFrom}–${fYearTo}`;
    const ranges = {
      all: [metaMinYear, metaMaxYear],
      le2000: [metaMinYear, Math.min(2000, metaMaxYear)],
      '2001-2015': [Math.max(metaMinYear, 2001), Math.min(2015, metaMaxYear)],
      ge2016: [Math.max(metaMinYear, 2016), metaMaxYear],
      last5: [Math.max(metaMinYear, metaMaxYear - 4), metaMaxYear],
    };
    document.querySelectorAll('#filtersPanel .presetBtn').forEach(btn => {
      const r = ranges[btn.dataset.range];
      btn.classList.toggle('active', Boolean(r && r[0] === fYearFrom && r[1] === fYearTo));
    });
  }

  function updateFilteredStats(isDragging = false) {
    const noAttrFilter = !hasFilter && filterComm < 0 && minDeg <= 0;
    if (edgeCountTimer) { clearTimeout(edgeCountTimer); edgeCountTimer = 0; }
    if (noAttrFilter) {
      visNodes = N;
      visEdges = E;
      visComms = C;
      visBgEdges = M;
      $('nodeCount').innerText = N.toLocaleString();
      $('edgeCount').innerText = E.toLocaleString();
      $('commCount').innerText = C.toLocaleString();
      if (commRows) {
        for (const [c, row] of commRows) {
          const cntEl = row.querySelector('.cnt');
          if (cntEl) cntEl.textContent = counts[c].toLocaleString();
        }
      }
      setStatus();
      return;
    }

    visCommCounts.fill(0);
    let matched = 0;
    const fc = filterComm, md = minDeg, hf = hasFilter;
    for (let i = 0; i < N; i++) {
      const baseOk = (hf ? passByNode[i] : 1) & (md <= 0 || deg[i] >= md ? 1 : 0);
      if (baseOk) visCommCounts[comm[i]]++;
      const ok = baseOk & (fc < 0 || comm[i] === fc ? 1 : 0);
      visMask[i] = ok;
      matched += ok;
    }

    let activeComms = 0;
    if (fc >= 0) {
      activeComms = matched > 0 ? 1 : 0;
    } else {
      for (let c = 0; c < C; c++) if (visCommCounts[c] > 0) activeComms++;
    }

    let bgMatched = 0;
    for (let k = 0; k < M; k++) {
      bgMatched += visMask[es[k]] & visMask[et[k]];
    }

    visNodes = matched;
    visComms = activeComms;
    visBgEdges = bgMatched;
    $('nodeCount').innerText = visNodes.toLocaleString();
    $('commCount').innerText = visComms.toLocaleString();
    if (commRows) {
      for (const [c, row] of commRows) {
        const cntEl = row.querySelector('.cnt');
        if (cntEl) cntEl.textContent = visCommCounts[c].toLocaleString();
      }
    }
    setStatus();

    const computeExactEdges = () => {
      edgeCountTimer = 0;
      let ecnt = 0;
      const outOff = g.outOff, outAdj = g.outAdj;
      for (let u = 0; u < N; u++) {
        if (!visMask[u]) continue;
        const end = outOff[u + 1];
        for (let k = outOff[u]; k < end; k++) {
          if (visMask[outAdj[k]]) ecnt++;
        }
      }
      visEdges = ecnt;
      $('edgeCount').innerText = visEdges.toLocaleString();
    };

    if (isDragging) {
      $('edgeCount').innerText = '...';
      edgeCountTimer = setTimeout(computeExactEdges, 110);
    } else {
      computeExactEdges();
    }
  }

  function applyFilters(isDragging = false) {
    const dateActive = Boolean(metaYear && (fYearFrom > metaMinYear || fYearTo < metaMaxYear));
    hasFilter = Boolean(
      dateActive || fMinCit > 0 || (metaTopic && fTopic > 0) ||
      (metaFlags && fOA !== 'all') || (metaLang && fLang > 0) || fHideIso || fNetCited
    );
    $('btnToggleFilters').classList.toggle('has-filter', hasFilter);
    $('filterSummary').classList.toggle('is-active', hasFilter);
    if (!hasFilter) {
      $('filterSummary').textContent = 'Todos os artigos visíveis';
      updateFilteredStats(isDragging);
      dirty = labelsDirty = true;
      return;
    }

    commVisCount.fill(0);
    let matched = 0;
    for (let r = 0; r < N; r++) {
      const i = byDeg[r];
      let ok = 1;
      if (fHideIso && deg[i] === 0) ok = 0;
      if (ok && fMinCit > 0 && (g.inOff[i + 1] - g.inOff[i]) < fMinCit) ok = 0;
      if (ok && fNetCited && (g.inOff[i + 1] - g.inOff[i]) <= (g.outOff[i + 1] - g.outOff[i])) ok = 0;
      if (ok && dateActive) {
        const y = metaYear[i];
        if (y < fYearFrom || y > fYearTo) ok = 0;
      }
      if (ok && fTopic > 0 && metaTopic[i] !== fTopic) ok = 0;
      if (ok && fOA !== 'all') {
        const oa = metaFlags[i] & 1;
        if ((fOA === 'oa' && !oa) || (fOA === 'closed' && oa)) ok = 0;
      }
      if (ok && fLang > 0 && metaLang[i] !== fLang) ok = 0;
      passByNode[i] = ok;
      passNodeRank[r] = ok;
      if (ok) {
        commVisCount[comm[i]]++;
        matched++;
      }
    }
    for (let k = 0; k < M; k++) {
      const ok = passByNode[es[k]] & passByNode[et[k]];
      passEdge[k * 2] = ok;
      passEdge[k * 2 + 1] = ok;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, nodePassBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, passNodeRank);
    gl.bindBuffer(gl.ARRAY_BUFFER, edgePassBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, passEdge);

    $('filterSummary').textContent = `${matched.toLocaleString()} / ${N.toLocaleString()} artigos`;
    if (hov >= 0 && !passByNode[hov]) {
      hov = -1;
      hovEdgeCount = 0;
      tooltip.classList.add('hidden');
    }
    updateFilteredStats(isDragging);
    dirty = labelsDirty = true;
  }

  const scheduleFilters = () => {
    if (filterRaf) return;
    filterRaf = requestAnimationFrame(() => { filterRaf = 0; applyFilters(true); });
  };

  function resetFilters() {
    fYearFrom = metaMinYear;
    fYearTo = metaMaxYear;
    fMinCit = 0;
    fTopic = 0;
    fOA = 'all';
    fLang = 0;
    fHideIso = false;
    fNetCited = false;
    $('sliderMinCit').value = 0;
    $('valMinCit').textContent = '0';
    $('filterTopic').value = '0';
    $('filterOA').value = 'all';
    $('filterLang').value = '0';
    $('chkHideIso').checked = false;
    $('chkNetCited').checked = false;
    syncYearControls();
    applyFilters();
  }

  $('clearFilters').onclick = resetFilters;
  $('sliderMinCit').oninput = e => {
    fMinCit = citFromSlider(+e.target.value);
    $('valMinCit').textContent = fMinCit.toLocaleString();
    scheduleFilters();
  };
  $('sliderMinCit').onchange = () => updateFilteredStats(false);
  $('filterTopic').onchange = e => { fTopic = +e.target.value; applyFilters(); };
  $('filterOA').onchange = e => { fOA = e.target.value; applyFilters(); };
  $('filterLang').onchange = e => { fLang = +e.target.value; applyFilters(); };
  $('chkHideIso').onchange = e => { fHideIso = e.target.checked; applyFilters(); };
  $('chkNetCited').onchange = e => { fNetCited = e.target.checked; applyFilters(); };

  const setYearRange = (from, to, immediate = false) => {
    if (!metaYear) return;
    fYearFrom = Math.max(metaMinYear, Math.min(from, metaMaxYear));
    fYearTo = Math.max(fYearFrom, Math.min(to, metaMaxYear));
    syncYearControls();
    immediate ? applyFilters() : scheduleFilters();
  };
  $('sliderYearFrom').oninput = e => setYearRange(+e.target.value, Math.max(+e.target.value, fYearTo));
  $('sliderYearTo').oninput = e => setYearRange(Math.min(fYearFrom, +e.target.value), +e.target.value);
  $('sliderYearFrom').onchange = () => updateFilteredStats(false);
  $('sliderYearTo').onchange = () => updateFilteredStats(false);
  $('filterYearFrom').onchange = e => {
    const v = parseInt(e.target.value, 10);
    setYearRange(Number.isFinite(v) ? v : metaMinYear, Math.max(Number.isFinite(v) ? v : metaMinYear, fYearTo), true);
  };
  $('filterYearTo').onchange = e => {
    const v = parseInt(e.target.value, 10);
    setYearRange(Math.min(fYearFrom, Number.isFinite(v) ? v : metaMaxYear), Number.isFinite(v) ? v : metaMaxYear, true);
  };
  document.querySelectorAll('#filtersPanel .presetBtn').forEach(btn => {
    btn.onclick = () => {
      if (!metaYear) return;
      const r = btn.dataset.range;
      if (r === 'all') setYearRange(metaMinYear, metaMaxYear, true);
      else if (r === 'le2000') setYearRange(metaMinYear, Math.min(2000, metaMaxYear), true);
      else if (r === '2001-2015') setYearRange(Math.max(metaMinYear, 2001), Math.min(2015, metaMaxYear), true);
      else if (r === 'ge2016') setYearRange(Math.max(metaMinYear, 2016), metaMaxYear, true);
      else if (r === 'last5') setYearRange(Math.max(metaMinYear, metaMaxYear - 4), metaMaxYear, true);
    };
  });

  const metaReady = fetchBuffer('meta.bin').catch(() => null).then(metaBuf => {
    if (!metaBuf || metaBuf.byteLength < 4) return;
    const hdrLen = new DataView(metaBuf).getUint32(0, true);
    const off = 4 + hdrLen;
    if (metaBuf.byteLength < off + N * 6) return;
    const hdr = JSON.parse(decoder.decode(new Uint8Array(metaBuf, 4, hdrLen)));
    metaYear = new Uint16Array(metaBuf, off, N);
    metaTopic = new Uint16Array(metaBuf, off + N * 2, N);
    metaFlags = new Uint8Array(metaBuf, off + N * 4, N);
    metaLang = new Uint8Array(metaBuf, off + N * 5, N);
    metaHeader = hdr;
    metaMinYear = hdr.minYear || 1847;
    metaMaxYear = hdr.maxYear || new Date().getFullYear();
    fYearFrom = metaMinYear;
    fYearTo = metaMaxYear;

    for (const id of ['filterYearFrom', 'filterYearTo', 'sliderYearFrom', 'sliderYearTo']) {
      $(id).min = metaMinYear;
      $(id).max = metaMaxYear;
      $(id).disabled = false;
    }
    const tSel = $('filterTopic');
    for (let k = 1; k < hdr.topics.length; k++) {
      const opt = document.createElement('option');
      opt.value = String(k);
      opt.textContent = `${hdr.topics[k]} (${hdr.topicCounts[k].toLocaleString()})`;
      tSel.appendChild(opt);
    }
    const lSel = $('filterLang');
    for (let k = 1; k < hdr.langs.length; k++) {
      if (hdr.langCounts[k] < 50) continue;
      const code = hdr.langs[k];
      const opt = document.createElement('option');
      opt.value = String(k);
      opt.textContent = `${LANG_NAMES[code] || code.toUpperCase()} (${hdr.langCounts[k].toLocaleString()})`;
      lSel.appendChild(opt);
    }
    for (const el of document.querySelectorAll('#filtersPanel .metaFilterBlock')) el.classList.remove('is-loading');
    for (const el of document.querySelectorAll('#filtersPanel .presetBtn, #filterTopic, #filterOA, #filterLang')) el.disabled = false;
    syncYearControls();
    if (sel >= 0) renderInfoExtra(sel);
  });

  $('btnZoomIn').onclick = () => { target = null; zoomAt(canvas.width / 2, canvas.height / 2, 1.45); };
  $('btnZoomOut').onclick = () => { target = null; zoomAt(canvas.width / 2, canvas.height / 2, 1 / 1.45); };
  $('btnRotLeft').onclick = () => rotateBySmooth(-Math.PI / 12);
  $('btnRotRight').onclick = () => rotateBySmooth(Math.PI / 12);
  $('rotReadout').onclick = () => setAngleSmooth(0);
  $('sliderRot').oninput = e => { target = null; rotateTo((+e.target.value) * Math.PI / 180); };

  // --- Espalhamento / gravidade ao vivo na GPU (oninput) + sync CPU ao soltar (onchange) ---
  function updateLiveLayout() {
    for (let c = 0; c < C; c++) {
      cxs[c] = c0[c * 2] * counts[c] * spread;
      cys[c] = c0[c * 2 + 1] * counts[c] * spread;
    }
    dirty = labelsDirty = true;
  }
  function relayout() {
    const G = 1 - grav;
    for (let i = 0; i < N; i++) {
      const c = comm[i] * 2;
      pos[i * 2] = c0[c] * spread + (pos0[i * 2] - c0[c]) * G;
      pos[i * 2 + 1] = c0[c + 1] * spread + (pos0[i * 2 + 1] - c0[c + 1]) * G;
    }
    updateLiveLayout();
    buildGrid();
    hov = -1;
    hovEdgeCount = 0;
    updateSelBuf();
    uploadHL();
  }
  const bindLayout = (id, fn) => {
    $(id).oninput = e => { gridSynced = false; fn(+e.target.value); updateLiveLayout(); };
    $(id).onchange = relayout;
  };
  bindLayout('sliderSpread', v => { spread = v; $('valSpread').textContent = v.toFixed(1) + 'x'; });
  bindLayout('sliderGrav', v => { grav = v; $('valGrav').textContent = Math.round(v * 100) + '%'; });

  // --- Controles ---
  const degFromSlider = v => v <= 20 ? v : Math.round(20 + Math.pow((v - 20) / 80, 2) * 480);
  $('sliderDeg').oninput = e => {
    minDeg = degFromSlider(+e.target.value);
    $('valDeg').textContent = minDeg.toLocaleString();
    dirty = labelsDirty = true;
    updateFilteredStats(true);
  };
  $('sliderDeg').onchange = () => updateFilteredStats(false);
  $('sliderSize').oninput = e => { nodeSize = +e.target.value; $('valSize').textContent = nodeSize.toFixed(1) + 'x'; dirty = true; };
  $('sliderEdge').oninput = e => { edgeAlpha = +e.target.value; $('valEdge').textContent = edgeAlpha.toFixed(3); dirty = true; };
  // escala logarítmica: 0 -> 1.000 nós, 1000 -> todos
  const topNFromSlider = v => v >= 1000 ? N : Math.round(1000 * Math.pow(N / 1000, v / 1000));
  const showTopN = () => $('valTopN').textContent = topN >= N ? 'todos' : topN.toLocaleString();
  $('sliderTopN').value = Math.round(1000 * Math.log(topN / 1000) / Math.log(N / 1000));
  showTopN();
  $('sliderTopN').oninput = e => { topN = topNFromSlider(+e.target.value); showTopN(); hov = -1; hovEdgeCount = 0; dirty = labelsDirty = true; };
  $('chkEdges').onchange = e => { showEdges = e.target.checked; dirty = true; };
  $('chkLabels').onchange = e => { showLabels = e.target.checked; labelsDirty = true; };

  $('btnRandom').onclick = () => {
    for (let t = 0; t < 200; t++) {
      const i = (Math.random() * N) | 0;
      if (deg[i] >= 15) return goto(i);
    }
  };
  $('btnReset').onclick = () => {
    savedGlobalCam = null;
    if (netMode) { netSources.clear(); setNetMode(false); }
    pathPanel.classList.add('hidden');
    $('btnPath').classList.remove('active');
    target = { zoom: 1, panX: 0, panY: 0, angle: 0 }; clearSelection(); clearPath(); setFilter(-1); resetFilters();
  };

  // --- Comunidades ---
  const rows = new Map();
  commRows = rows;
  for (const c of top) {
    const row = document.createElement('div');
    row.className = 'commRow';
    row.title = commTitle(c);
    row.innerHTML = `<span class="dot" style="background:${rgb(c)}"></span><span>${esc(commTitle(c))}</span>` +
      `<span class="cnt">${counts[c].toLocaleString()}</span>`;
    row.onclick = () => setFilter(filterComm === c ? -1 : c);
    rows.set(c, row);
    $('commList').appendChild(row);
  }

  function focusCommunity(c) {
    const cs = Math.cos(cam.angle), sn = Math.sin(cam.angle);
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (let i = 0; i < N; i++) {
      if (comm[i] !== c) continue;
      const x = pos[i * 2], y = pos[i * 2 + 1];
      const rx = x * cs - y * sn, ry = x * sn + y * cs;
      x0 = Math.min(x0, rx); x1 = Math.max(x1, rx);
      y0 = Math.min(y0, ry); y1 = Math.max(y1, ry);
    }
    const rcx = (x0 + x1) / 2, rcy = (y0 + y1) / 2;
    flyTo(cs * rcx + sn * rcy, -sn * rcx + cs * rcy, Math.min(30, Math.max(1.8, 1.8 / Math.max(x1 - x0, y1 - y0, 0.08))));
  }

  function setFilter(c) {
    if (c >= 0) {
      if (pathHL) { clearPath(); pathPanel.classList.add('hidden'); $('btnPath').classList.remove('active'); }
      if (netMode) setNetMode(false);
    }
    filterComm = c;
    clearSelection();
    for (const [k, row] of rows) row.classList.toggle('active', k === c);
    $('clearFilter').classList.toggle('active', c === -1);
    $('btnToggleComms').classList.toggle('has-filter', c >= 0);
    if (c >= 0) focusCommunity(c);
    updateFilteredStats(false);
    dirty = labelsDirty = true;
  }
  $('clearFilter').classList.add('active');
  $('clearFilter').onclick = () => setFilter(-1);

  async function applyPreset(preset) {
    if (!preset) return;
    closePopovers();
    if (netMode) { netSources.clear(); setNetMode(false); }
    clearPath();
    pathPanel.classList.add('hidden');
    $('btnPath').classList.remove('active');
    clearSelection();

    const t = preset.type;
    if (t === 'overview') {
      resetFilters();
      setFilter(-1);
      target = { zoom: 1, panX: 0, panY: 0, angle: 0 };
      return;
    }
    if (t === 'yearRange') {
      await metaReady;
      resetFilters();
      setFilter(-1);
      if (metaYear) setYearRange(preset.from ?? metaMinYear, preset.to ?? metaMaxYear, true);
      if (preset.minCit) {
        fMinCit = preset.minCit;
        $('valMinCit').textContent = fMinCit.toLocaleString();
        applyFilters();
      }
      target = { zoom: 1.05, panX: 0, panY: 0, angle: 0 };
      return;
    }
    if (t === 'oa') {
      await metaReady;
      resetFilters();
      setFilter(-1);
      if (metaFlags) {
        fOA = preset.oa || 'oa';
        $('filterOA').value = fOA;
        applyFilters();
      }
      target = { zoom: 1.05, panX: 0, panY: 0, angle: 0 };
      return;
    }
    if (t === 'topic') {
      await metaReady;
      resetFilters();
      setFilter(-1);
      if (metaTopic && preset.topicId > 0) {
        fTopic = preset.topicId;
        $('filterTopic').value = String(fTopic);
      }
      if (metaFlags && preset.oa) {
        fOA = preset.oa;
        $('filterOA').value = fOA;
      }
      applyFilters();
      target = { zoom: 1.05, panX: 0, panY: 0, angle: 0 };
      return;
    }
    if (t === 'comm') {
      resetFilters();
      setFilter(preset.commId);
      return;
    }
    if (t === 'node') {
      resetFilters();
      setFilter(-1);
      goto(preset.nodeId);
      return;
    }
    if (t === 'hood2') {
      resetFilters();
      setFilter(-1);
      hoodDir = preset.dir || 'in';
      hoodDepth = preset.depth || 2;
      $('hoodDir').value = hoodDir;
      $('sliderDepth').value = String(hoodDepth);
      $('valDepth').textContent = String(hoodDepth);
      selectNode(preset.nodeId);
      if (hoodHL) fitNodes(hoodHL.fit);
      return;
    }
    if (t === 'net') {
      resetFilters();
      setFilter(-1);
      setNetMode(true, preset.nodeId);
      return;
    }
    if (t === 'path') {
      resetFilters();
      setFilter(-1);
      pathFrom = preset.fromId;
      pathTo = preset.toId;
      $('pathFrom').value = titleOf(pathFrom);
      $('pathTo').value = titleOf(pathTo);
      $('pathDir').value = preset.directed ? 'dir' : 'und';
      openPath();
      $('pathGo').onclick();
    }
  }

  notifyProg(100, 'Grafo pronto');
  if (bridge && bridge.onGraphReady) {
    bridge.onGraphReady({
      onEnter: () => {
        const cw = innerWidth * dpr, ch = innerHeight * dpr;
        if (canvas.width !== cw || canvas.height !== ch) resize();
        else dirty = labelsDirty = true;
      },
      onLeave: () => closePopovers(),
      applyPreset,
    });
  }
});
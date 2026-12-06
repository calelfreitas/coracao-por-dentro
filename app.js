/* Coração por Dentro: lógica principal (A-Frame 1.7.1 + three.js embutido). Licença MIT. */
(function () {
  'use strict';

  const THREE = AFRAME.THREE;
  const C = window.CONTENT || window.CONTEXT;
  const GROUP = Object.fromEntries(C.GROUPS.map((g) => [g.id, g]));
  const REDUCED = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const IS_MOBILE = AFRAME.utils.device.isMobile();
  const $ = (s) => document.querySelector(s);

  const VR_DIST = { 1: 0.45, 8: 1.2, 20: 2.0 };
  const ENTER_SCALE = 25;
  const GAZE_MS = 1500;
  const GAZE_INTRO_DELAY_MS = 2500;
  const HILITE = new THREE.Color('#ffcf6b');
  const HINT = new THREE.Color('#7ee2a0');
  const BLUE = new THREE.Color('#4f9bff');
  const RED = new THREE.Color('#ff4a3a');
  const LAYER_TITLES = {
    paredes: 'Paredes do coração', cavidades: 'Cavidades', valvas: 'Valvas', vasos: 'Vasos da base',
    coronarias: 'Circulação coronária', contexto: 'Contexto do tórax',
  };
  const VALVE_TARGETS = new Set(['valva_mitral', 'valva_tricuspide', 'valva_pulmonar', 'valva_aortica']);

  const S = {
    ready: false, started: false, inVR: false,
    meshes: {}, centers: {},
    selected: null, hint: null,
    walls: false, wallsBefore: false,
    layers: Object.fromEntries(C.LAYERS.map((l) => [l.id, l.inicial])),
    scale: 8, zoom: 1, rot: { x: 0, y: 0 }, baseYaw: 0,
    autoRotate: false,
    mode: 'explore',
    path: { i: 0, anim: null }, enter: null, quiz: null, paused: false,
    audio: loadPref('coracao_audio', true), voice: null,
    controllers: new Set(), gaze: { key: null, t0: 0, lock: null, last: 0, introUntil: 0 },
    fade: null, hover: null,
  };

  function loadPref(k, def) { try { const v = localStorage.getItem(k); return v === null ? def : JSON.parse(v); } catch (e) { return def; } }
  function savePref(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  let scene, camEl, pivot, modelo, threeCam;
  const R = { ray: new THREE.Raycaster(), v: new THREE.Vector3(), v2: new THREE.Vector3(), q: new THREE.Quaternion(), box: new THREE.Box3(), sphere: new THREE.Sphere() };
  R.ray.far = 50;

  function camWorldPos(out = new THREE.Vector3()) { threeCam.updateMatrixWorld(true); return threeCam.getWorldPosition(out); }
  function camForward(out = new THREE.Vector3()) { threeCam.updateMatrixWorld(true); return threeCam.getWorldDirection(out); }
  function camYaw() { const f = camForward(); return Math.atan2(-f.x, -f.z); }
  function platform() { return S.inVR ? 'vr' : (IS_MOBILE ? 'celular' : 'desktop'); }
  function isImmersiveSession() { return !!(scene && scene.is('vr-mode')); }

  function rotateHeart(deltaY, deltaX = 0) {
    S.rot.y = (S.rot.y + deltaY) % (Math.PI * 2);
    S.rot.x = THREE.MathUtils.clamp(S.rot.x + deltaX, -1.4, 1.4);
    if (modelo && S.mode !== 'enter') {
      modelo.object3D.rotation.set(S.rot.x, S.rot.y, 0);
    }
  }

  function prepareVRSessionState() {
    S.selected = null;
    S.hint = null;
    S.autoRotate = false;
    S.gaze.key = null;
    S.gaze.t0 = 0;
    S.gaze.lock = null;
    S.gaze.last = 0;
    S.gaze.introUntil = performance.now() + GAZE_INTRO_DELAY_MS;
    if ($('#info')) $('#info').hidden = true;
  }

  async function requestDeviceOrientationPermission() {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        await DeviceOrientationEvent.requestPermission();
      }
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        await DeviceMotionEvent.requestPermission();
      }
    } catch (e) {}
  }

  function syncLookControls() {
    if (!camEl) return;
    if (S.inVR) {
      camEl.setAttribute('look-controls', {
        mouseEnabled: true,
        touchEnabled: true,
        magicWindowTrackingEnabled: true,
      });
      const lc = camEl.components['look-controls'];
      if (lc) {
        lc.magicWindowTrackingEnabled = true;
        if (lc.enableMagicWindow) lc.enableMagicWindow();
      }
      return;
    }
    if (S.mode === 'enter') {
      camEl.setAttribute('look-controls', {
        mouseEnabled: true,
        touchEnabled: true,
        magicWindowTrackingEnabled: IS_MOBILE,
      });
    } else {
      camEl.setAttribute('look-controls', {
        mouseEnabled: false,
        touchEnabled: false,
        magicWindowTrackingEnabled: false,
      });
      const lc = camEl.components['look-controls'];
      if (lc && lc.disableMagicWindow) lc.disableMagicWindow();
    }
  }

  function syncRecenterVisibility() {
    const rec = $('#btnRecenter');
    if (!rec) return;
    const isMobileView = IS_MOBILE || window.innerWidth <= 820;
    const menuOpen = isMobileView && $('#sidebar') && $('#sidebar').classList.contains('open');
    const splashOpen = $('#splash') && !$('#splash').hidden;
    const hideInMobile = isMobileView && (menuOpen || splashOpen || !S.started || S.inVR || S.mode === 'enter');
    rec.classList.toggle('mobile-hidden', hideInMobile);
  }

  function applyVRModeUI(active) {
    document.body.classList.toggle('vr-active', !!active);
    syncLookControls();
    if (active) {
      UI.closeMenu();
      if ($('#info')) $('#info').hidden = true;
      if ($('#modal') && !$('#modal').hidden) UI.closeModal();
    } else {
      UI.setMode();
    }
    syncRecenterVisibility();
  }

  function restoreExploreAfterVR() {
    Speech.stop();
    S.inVR = false;
    S.selected = null;
    S.hint = null;
    S.autoRotate = false;
    S.gaze.key = null;
    S.gaze.t0 = 0;
    S.gaze.lock = null;
    S.gaze.last = 0;
    S.gaze.introUntil = 0;
    S.fade = null;

    if (fader) {
      fader.visible = false;
      fader.material.opacity = 0;
    }
    if (VRUI.el) VRUI.el.object3D.visible = false;
    if (Gaze.group) Gaze.group.visible = false;
    Gaze.setProgress(0);

    if (S.mode === 'path') Path.exit();
    if (S.mode === 'enter') Enter.exit(true);
    S.mode = 'explore';

    const floor = document.querySelector('#chao');
    if (floor && floor.object3D) floor.object3D.visible = true;
    if (headlamp) headlamp.intensity = 0;

    S.rot = { x: 0, y: 0 };
    S.zoom = 1;
    if ($('#info')) $('#info').hidden = true;
    resetLook();
    applyVRModeUI(false);
    applyVisuals();
    placeModel();

    if (scene && scene.resize) scene.resize();
    setTimeout(() => {
      if (scene && scene.resize) scene.resize();
      if ($('#info')) $('#info').hidden = true;
      placeModel();
    }, 80);
  }

  async function requestVRFullscreen() {
    const target = document.documentElement;
    if (document.fullscreenElement || !target || !target.requestFullscreen) return;
    try {
      await target.requestFullscreen();
    } catch (e) {}
  }

  async function exitVRFullscreen() {
    if (!document.fullscreenElement || !document.exitFullscreen) return;
    try {
      await document.exitFullscreen();
    } catch (e) {}
  }

  async function exitVRMode() {
    restoreExploreAfterVR();
    if (scene && scene.is('vr-mode') && scene.exitVR) {
      try { scene.exitVR(); } catch (e) {}
    }
    await exitVRFullscreen();
    restoreExploreAfterVR();
    UI.toast('Modo VR encerrado.');
  }

  function centerOfIndexed(geo) {
    const pos = geo.attributes.position, idx = geo.index ? geo.index.array : null;
    const min = new THREE.Vector3(Infinity, Infinity, Infinity), max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    const n = idx ? idx.length : pos.count;
    for (let i = 0; i < n; i++) {
      const k = idx ? idx[i] : i;
      const x = pos.getX(k), y = pos.getY(k), z = pos.getZ(k);
      if (x < min.x) min.x = x; if (y < min.y) min.y = y; if (z < min.z) min.z = z;
      if (x > max.x) max.x = x; if (y > max.y) max.y = y; if (z > max.z) max.z = z;
    }
    return min.add(max).multiplyScalar(0.5);
  }

  function trimBelow(geo, yMin) {
    const pos = geo.attributes.position, idx = geo.index.array, out = [];
    for (let i = 0; i < idx.length; i += 3) {
      if (pos.getY(idx[i]) >= yMin && pos.getY(idx[i + 1]) >= yMin && pos.getY(idx[i + 2]) >= yMin) out.push(idx[i], idx[i + 1], idx[i + 2]);
    }
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(out), 1));
    geo.computeBoundingSphere();
  }

  const Speech = {
    ok: 'speechSynthesis' in window,
    init() {
      if (!this.ok) return;
      const pick = () => {
        const vs = speechSynthesis.getVoices();
        S.voice = vs.find((v) => /pt[-_]BR/i.test(v.lang)) || vs.find((v) => /^pt/i.test(v.lang)) || null;
        return vs.length;
      };
      pick();
      speechSynthesis.addEventListener && speechSynthesis.addEventListener('voiceschanged', pick);
    },
    speak(text, force) {
      if (!this.ok || !text || (!S.audio && !force)) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'pt-BR'; u.rate = 0.95;
      if (S.voice) u.voice = S.voice;
      speechSynthesis.speak(u);
    },
    stop() { if (this.ok) speechSynthesis.cancel(); },
  };

  function setupModel(root) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      const id = GROUP[o.name] ? o.name : (o.parent && GROUP[o.parent.name] ? o.parent.name : null);
      if (!id) return;
      const g = GROUP[id];
      if (id === 'veia_cava_inferior') trimBelow(o.geometry, -0.075);
      o.geometry.computeBoundingBox();
      o.geometry.computeBoundingSphere();
      S.centers[id] = centerOfIndexed(o.geometry);
      o.material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(g.cor), roughness: 0.55, metalness: 0, side: THREE.DoubleSide,
        emissive: new THREE.Color(0, 0, 0),
      });
      o.userData.group = id;
      S.meshes[id] = o;
    });
    const missing = C.GROUPS.filter((g) => !S.meshes[g.id]).map((g) => g.id);
    if (missing.length) console.warn('Grupos ausentes no GLB:', missing);
    Path.build();
    applyVisuals();
  }

  function baseOpacity(g) { return g.opacidade != null ? g.opacidade : 1; }

  function applyVisuals() {
    const step = S.mode === 'path' ? C.PATH_STEPS[S.path.i] : null;
    for (const id in S.meshes) {
      const g = GROUP[id], m = S.meshes[id], mat = m.material;
      let vis = g.layer === 'paredes' || g.layer === 'cavidades' ? true : !!S.layers[g.layer];
      let op = baseOpacity(g);
      let emis = 0, emisColor = HILITE;
      if (g.layer === 'paredes' && S.walls) op = 0.15;

      if (step) {
        const hl = step.grupos.includes(id);
        if (g.layer === 'contexto') vis = (step.mostrar || []).includes(id);
        if (hl) {
          vis = true; emis = 0.2;
          op = g.layer === 'cavidades' ? 0.55 : g.layer === 'paredes' ? 0.25 : g.layer === 'contexto' ? 0.3 : 1;
        } else {
          op = g.layer === 'paredes' ? 0.07 : Math.min(op, 0.14);
        }
      }
      if (S.mode === 'enter' && S.enter) {
        if (g.layer === 'cavidades' || g.layer === 'contexto') vis = false;
        if (g.layer === 'paredes') op = 1;
        if (S.enter.cfg.realce.includes(id)) emis = 0.15;
      }
      if (S.selected === id) {
        vis = true; emis = Math.max(emis, 0.22);
        if (op < 0.5) op = 0.55;
      }
      if (S.hint === id) { vis = true; emisColor = HINT; if (op < 0.6) op = 0.8; }

      m.visible = vis;
      const transparent = op < 0.999;
      if (mat.transparent !== transparent) { mat.transparent = transparent; mat.needsUpdate = true; }
      mat.opacity = op;
      mat.depthWrite = !transparent;
      mat.emissive.copy(emisColor);
      mat.emissiveIntensity = emis;
      m.renderOrder = transparent ? (g.layer === 'cavidades' ? 1 : 2) : 0;
    }
    UI.syncList();
  }

  function viewportAspect() {
    if (!scene || !scene.canvas) return window.innerWidth / Math.max(1, window.innerHeight);
    return scene.canvas.clientWidth / Math.max(1, scene.canvas.clientHeight);
  }

  function hasActiveBottomPanel() {
    const ids = ['#info', '#pathBar', '#enterBar', '#quizBar'];
    return ids.some((sel) => {
      const el = $(sel);
      return el && !el.hidden;
    });
  }

  function fitDistance(scale) {
    const vfov = THREE.MathUtils.degToRad(threeCam.fov) / 2;
    const aspect = viewportAspect();
    const hfov = Math.atan(Math.tan(vfov) * aspect);
    const half = Math.min(vfov, hfov);
    const isPortrait = aspect < 1;
    const isMobileViewport = window.innerWidth <= 820 || window.innerHeight <= 540;
    const pad = isPortrait
      ? (isMobileViewport ? 1.72 : 1.55)
      : (isMobileViewport ? 1.32 : 1.08);
    const r = (s) => ((0.09 * s * 1.2) / Math.tan(half)) * pad;
    if (scale <= 8) return r(8);
    return r(scale) * 0.75;
  }

  function placeModel() {
    if (S.mode === 'enter' || !pivot || !modelo || !threeCam) return;
    const o = modelo.object3D, p = pivot.object3D;
    o.position.set(0, 0, 0);
    o.scale.setScalar(S.scale);
    o.rotation.set(S.rot.x, S.rot.y, 0);
    if (S.inVR) {
      const c = camWorldPos(), yaw = camYaw(), d = VR_DIST[S.scale] * S.zoom;
      S.baseYaw = yaw;
      p.position.set(
        c.x - Math.sin(yaw) * d,
        c.y - 0.12,
        c.z - Math.cos(yaw) * d
      );
      p.rotation.set(0, yaw, 0);
      VRUI.place();
    } else {
      const aspect = viewportAspect();
      const isPortrait = aspect < 1;
      const isLandscapeMobile = !isPortrait && window.innerHeight <= 540;
      const isMobileAny = window.innerWidth <= 820 || isLandscapeMobile;
      const hasBottomSheet = isMobileAny && hasActiveBottomPanel();

      const baseY = isPortrait ? 1.36 : (isLandscapeMobile ? 1.44 : 1.55);
      let offsetY = 0;
      let offsetX = 0;

      if (isPortrait && hasBottomSheet) {
        offsetY = -0.14;
      } else if (isLandscapeMobile && hasBottomSheet) {
        offsetY = 0.05;
        offsetX = -0.12;
      }

      p.rotation.set(0, 0, 0);
      p.position.set(offsetX, baseY + offsetY, -fitDistance(S.scale) * S.zoom);
    }
  }

  function resetLook() {
    if (!camEl) return;
    const lc = camEl.components['look-controls'];
    if (lc && lc.pitchObject && lc.yawObject) { lc.pitchObject.rotation.x = 0; lc.yawObject.rotation.y = 0; }
    camEl.object3D.rotation.set(0, 0, 0);
    camEl.object3D.position.set(0, 1.6, 0);
  }

  function nearTricuspidValve(ray) {
    const mesh = S.meshes.valva_tricuspide;
    if (!mesh || !mesh.visible || !S.layers.valvas) return false;
    mesh.updateWorldMatrix(true, false);
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    R.sphere.copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld);
    R.sphere.radius *= 1.35;
    if (!ray.intersectsSphere(R.sphere)) return false;

    const pos = mesh.geometry.attributes.position;
    if (!pos) return false;
    const step = Math.max(1, Math.floor(pos.count / 120));
    const maxDist = R.sphere.radius * 0.42;
    const maxDistSq = maxDist * maxDist;
    for (let i = 0; i < pos.count; i += step) {
      R.v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      if (ray.distanceSqToPoint(R.v) <= maxDistSq) return true;
    }
    return false;
  }

  function pickWithRay(ray) {
    if (S.inVR && VRUI.group && VRUI.el && VRUI.el.object3D.visible) {
      const hb = ray.intersectObjects(VRUI.buttons, false)[0];
      if (hb) return { type: 'button', id: hb.object.userData.btn };
      if (ray.intersectObject(VRUI.panel, false)[0]) return { type: 'panel' };
    }
    const list = Object.values(S.meshes).filter((m) => m.visible);
    const hits = ray.intersectObjects(list, false);

    if (S.mode === 'quiz' && S.quiz) {
      const quizAlvo = Quiz.current().alvo;
      if (quizAlvo && quizAlvo !== 'atrio_direito' && S.meshes[quizAlvo] && S.meshes[quizAlvo].visible && hits.some((h) => h.object.userData.group === quizAlvo)) {
        return { type: 'group', id: quizAlvo };
      }
      if (quizAlvo === 'valva_tricuspide' && nearTricuspidValve(ray)) {
        return { type: 'group', id: 'valva_tricuspide' };
      }
      if (hits.length) {
        const validHit = hits.find((h) => h.object.material.opacity >= 0.3) || hits[0];
        return { type: 'group', id: validHit.object.userData.group };
      }
    }

    const tricuspidHit = hits.find((h) => h.object.userData.group === 'valva_tricuspide');
    if (tricuspidHit && S.walls) {
      return { type: 'group', id: 'valva_tricuspide' };
    }

    let fallback = null;
    for (const h of hits) {
      const id = h.object.userData.group, op = h.object.material.opacity;
      if (op < 0.3) continue;
      if (GROUP[id].layer === 'cavidades' || op < 0.5) { if (!fallback) fallback = id; continue; }
      return { type: 'group', id };
    }

    if ((S.walls || S.mode === 'enter') && (!fallback || fallback === 'ventriculos') && nearTricuspidValve(ray)) {
      return { type: 'group', id: 'valva_tricuspide' };
    }

    return fallback ? { type: 'group', id: fallback } : null;
  }

  function pickScreen(clientX, clientY) {
    if (S.inVR) return;
    const r = scene.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    threeCam.updateMatrixWorld(true);
    R.ray.setFromCamera(ndc, threeCam);
    handlePick(pickWithRay(R.ray));
  }

  function rayFromController(el) {
    const rc = el.components.raycaster;
    if (rc && rc.updateOriginDirection && rc.raycaster) {
      rc.updateOriginDirection();
      R.ray.set(rc.raycaster.ray.origin, rc.raycaster.ray.direction);
    } else {
      el.object3D.updateMatrixWorld(true);
      el.object3D.getWorldPosition(R.v);
      el.object3D.getWorldQuaternion(R.q);
      R.ray.set(R.v, R.v2.set(0, 0, -1).applyQuaternion(R.q));
    }
    return R.ray;
  }

  function handlePick(res) {
    if (!res) return;
    if (res.type === 'button') return action(res.id);
    if (res.type === 'group') select(res.id, { from3D: true });
  }

  function select(id, opts = {}) {
    if (!GROUP[id]) return;
    if (S.mode === 'quiz') return Quiz.pick(id);
    S.selected = id;
    applyVisuals();
    UI.showInfo(id);
    if (opts.speak !== false) Speech.speak(GROUP[id].nome + '. ' + GROUP[id].texto);
    VRUI.refresh();
  }

  function clearSelection() {
    S.selected = null;
    S.gaze.lock = null;
    S.gaze.key = null;
    S.gaze.t0 = 0;
    applyVisuals();
    UI.hideInfo();
    VRUI.refresh();
  }

  const Path = {
    curve: null, sphere: null, glow: null, line: null, ts: [],
    build() {
      const pts = C.PATH_POINTS.map((p) => (Array.isArray(p) ? new THREE.Vector3(p[0], p[1], p[2]) : S.centers[p].clone()));
      this.curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
      const n = pts.length - 1;
      this.ts = pts.map((_, i) => i / n);

      const mat = new THREE.MeshBasicMaterial({ color: BLUE, depthTest: false, transparent: true });
      this.sphere = new THREE.Mesh(new THREE.SphereGeometry(0.0042, 24, 16), mat);
      this.sphere.renderOrder = 10;
      this.glow = new THREE.Mesh(new THREE.SphereGeometry(0.008, 24, 16),
        new THREE.MeshBasicMaterial({ color: BLUE, transparent: true, opacity: 0.35, depthTest: false, blending: THREE.AdditiveBlending }));
      this.glow.renderOrder = 9;
      this.sphere.add(this.glow);

      const N = 240, positions = new Float32Array(N * 3), colors = new Float32Array(N * 3);
      const tRed = this.ts[C.PATH_STEPS[C.PATH_RED_FROM].seg[0]];
      for (let i = 0; i < N; i++) {
        const t = i / (N - 1), p = this.curve.getPoint(t), c = t <= tRed ? BLUE : RED;
        positions.set([p.x, p.y, p.z], i * 3); colors.set([c.r, c.g, c.b], i * 3);
      }
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      lg.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      this.line = new THREE.Line(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthTest: false }));
      this.line.renderOrder = 8;

      this.sphere.visible = this.line.visible = false;
      modelo.object3D.add(this.sphere, this.line);
    },
    start() {
      if (S.mode === 'quiz') return UI.toast('Encerre o desafio antes de iniciar o trajeto.');
      if (S.mode === 'enter') Enter.exit(true);
      S.mode = 'path'; S.selected = null; S.wallsBefore = S.walls; S.walls = true;
      this.sphere.visible = this.line.visible = true;
      UI.setMode(); this.go(0);
    },
    go(i) {
      if (i >= C.PATH_STEPS.length) return this.exit();
      i = Math.max(0, i);
      S.path.i = i;
      const st = C.PATH_STEPS[i];
      const red = i >= C.PATH_RED_FROM;
      this.sphere.material.color.copy(red ? RED : BLUE);
      this.glow.material.color.copy(red ? RED : BLUE);
      const a = this.ts[st.seg[0]], b = this.ts[st.seg[1]];
      const span = Math.max(1, st.seg[1] - st.seg[0]);
      S.path.anim = { t0: performance.now(), dur: REDUCED ? 0 : 1400 * span, a, b };
      if (REDUCED) this.sphere.position.copy(this.curve.getPoint(b));
      applyVisuals(); UI.showPathStep(); VRUI.refresh();
      this.speakStep();
    },
    speakStep() { const st = C.PATH_STEPS[S.path.i]; Speech.speak(`Passo ${S.path.i + 1}. ${st.titulo}. ${st.texto}${st.nota ? ' ' + st.nota : ''}`, true && S.audio); },
    tick(now) {
      const an = S.path.anim;
      if (S.mode !== 'path' || !an) return;
      if (an.pausedAt != null) {
        this.glow.scale.setScalar(1);
        return;
      }
      const k = an.dur ? Math.min(1, (now - an.t0) / an.dur) : 1;
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.sphere.position.copy(this.curve.getPoint(an.a + (an.b - an.a) * e));
      const pulse = REDUCED ? 1 : 1 + 0.25 * Math.sin(now * 0.006);
      this.glow.scale.setScalar(pulse);
    },
    finishAnim() { const an = S.path.anim; if (an) an.dur = 0; },
    pauseAnim() {
      const an = S.path.anim;
      if (!an || an.pausedAt != null) return;
      const now = performance.now();
      const k = an.dur ? Math.min(1, (now - an.t0) / an.dur) : 1;
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.sphere.position.copy(this.curve.getPoint(an.a + (an.b - an.a) * e));
      an.pausedAt = now;
    },
    resumeAnim() {
      const an = S.path.anim;
      if (!an || an.pausedAt == null) return;
      an.t0 += performance.now() - an.pausedAt;
      delete an.pausedAt;
    },
    exit() {
      if (S.mode !== 'path') return;
      S.mode = 'explore'; S.walls = S.wallsBefore; S.path.anim = null;
      this.sphere.visible = this.line.visible = false;
      Speech.stop(); applyVisuals(); UI.setMode(); VRUI.refresh();
    },
  };

  const Enter = {
    start(key) {
      const cfg = C.ENTER[key];
      if (!cfg || !S.ready) return;
      if (S.mode === 'quiz') return UI.toast('Encerre o desafio antes de entrar no coração.');
      if (S.mode === 'path') Path.exit();
      fade(() => {
        if (!S.inVR) resetLook();
        S.mode = 'enter'; S.selected = null; S.enter = { cfg, key };
        syncLookControls();
        this.position();
        applyVisuals(); UI.setMode(); VRUI.refresh();
        Speech.speak(this.speechText(), true && S.audio);
      });
    },
    note() {
      const cfg = S.enter.cfg;
      if (S.inVR && cfg.nota_vr) return cfg.nota_vr;
      if (IS_MOBILE && cfg.nota_celular) return cfg.nota_celular;
      return cfg.nota || '';
    },
    speechText() {
      const cfg = S.enter.cfg;
      const n = this.note();
      return cfg.texto + (n ? ' ' + n : '');
    },
    position() {
      const { cfg } = S.enter;
      const c = S.centers[cfg.cavidade].clone();
      const target = S.centers[cfg.olhar];
      c.y += 0.4 * (target.y - c.y);
      const back = new THREE.Vector3(c.x - target.x, 0, c.z - target.z);
      if (back.lengthSq() > 1e-10) c.add(back.normalize().multiplyScalar(0.007));
      const o = modelo.object3D, p = pivot.object3D;
      document.querySelector('#chao').object3D.visible = false;
      o.rotation.set(0, 0, 0);
      o.scale.setScalar(ENTER_SCALE);
      o.position.copy(c).multiplyScalar(-ENTER_SCALE);
      const eye = camWorldPos();
      const f = camForward(); f.y = 0; if (f.lengthSq() < 1e-6) f.set(0, 0, -1); f.normalize();
      const t = target.clone().sub(c);
      const yaw = Math.atan2(f.x, f.z) - Math.atan2(t.x, t.z);
      p.position.copy(eye);
      p.rotation.set(0, yaw, 0);
      headlamp.intensity = 0.6;
    },
    exit(noFade) {
      if (S.mode !== 'enter') return;
      const done = () => {
        S.mode = 'explore'; S.enter = null; headlamp.intensity = 0;
        document.querySelector('#chao').object3D.visible = true;
        syncLookControls();
        if (!S.inVR) resetLook();
        placeModel(); applyVisuals(); UI.setMode(); VRUI.refresh(); Speech.stop();
      };
      noFade ? done() : fade(done);
    },
  };

  let fader, headlamp;
  function fade(mid) {
    if (REDUCED || !fader) { mid(); return; }
    S.fade = { t0: performance.now(), phase: 'out', mid };
  }
  function tickFade(now) {
    const f = S.fade;
    if (!f) { if (fader) fader.visible = false; return; }
    const k = Math.min(1, (now - f.t0) / 300);
    fader.visible = true;
    camWorldPos(fader.position);
    fader.material.opacity = f.phase === 'out' ? k : 1 - k;
    if (k >= 1) {
      if (f.phase === 'out') { try { f.mid(); } finally { f.phase = 'in'; f.t0 = performance.now(); } }
      else S.fade = null;
    }
  }

  const Quiz = {
    isValveTarget(alvo) { return VALVE_TARGETS.has(alvo); },
    start(code) {
      if (S.mode === 'path') Path.exit();
      if (S.mode === 'enter') Enter.exit(true);
      S.selected = null; S.walls = false;
      ['vasos', 'coronarias', 'valvas'].forEach((l) => (S.layers[l] = true)); S.layers.contexto = false;
      const order = C.QUIZ.slice();
      if (GROUP.coronaria_direita && !order.some((q) => q.alvo === 'coronaria_direita')) {
        order.push({ alvo: 'coronaria_direita', pergunta: 'Encontre a Artéria Coronária Direita' });
      }
      if (GROUP.ventriculos && !order.some((q) => q.alvo === 'ventriculos')) {
        order.push({ alvo: 'ventriculos', pergunta: 'Encontre os Ventrículos' });
      }
      if (GROUP.aorta_descendente && !order.some((q) => q.alvo === 'aorta_descendente')) {
        order.push({ alvo: 'aorta_descendente', pergunta: 'Encontre a Aorta Descendente Torácica' });
      }
      if (GROUP.aorta_ascendente && !order.some((q) => q.alvo === 'aorta_ascendente')) {
        order.push({ alvo: 'aorta_ascendente', pergunta: 'Encontre a Aorta Ascendente' });
      }
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      S.quiz = { code, order, i: 0, items: [], inicio: new Date(), plataforma_inicio: platform(), locked: false };
      S.mode = 'quiz';
      UI.hideInfo(); UI.setMode();
      this.show();
    },
    current() { return S.quiz.order[S.quiz.i]; },
    show() {
      const q = S.quiz;
      const alvo = this.current().alvo;
      Object.assign(q, { t0: performance.now(), erros: 0, dica: false, locked: false });
      S.hint = null;
      S.walls = this.isValveTarget(alvo);
      UI.syncControls(); applyVisuals();
      UI.showQuestion(`Pergunta ${q.i + 1} de ${q.order.length}`, this.current().pergunta, '', '');
      VRUI.refresh();
      Speech.speak(this.current().pergunta);
    },
    pick(id) {
      const q = S.quiz;
      if (!q || q.locked) return;
      const alvo = this.current().alvo;
      if (id === alvo) {
        this.record(false);
        q.locked = true; S.selected = id; S.hint = null; applyVisuals();
        this.feedback('Correto! ' + GROUP[id].nome + '.', 'ok');
        Speech.speak('Correto!');
        setTimeout(() => { S.selected = null; this.next(); }, 1400);
      } else {
        q.erros++;
        let msg = `Não é essa: você selecionou ${GROUP[id].nome}. Tente de novo.`;
        if (q.erros >= 2) {
          S.hint = alvo;
          const lay = GROUP[alvo].layer;
          if (this.isValveTarget(alvo) || lay === 'cavidades') S.walls = true;
          if (S.layers[lay] === false) S.layers[lay] = true;
          q.dica = true;
          UI.syncControls(); applyVisuals();
          msg += this.isValveTarget(alvo)
            ? ' Dica: as paredes estão transparentes e a estrutura certa está piscando em verde.'
            : ' Dica: a estrutura certa está piscando em verde.';
        }
        this.feedback(msg, 'err');
        Speech.speak('Não é essa. Tente de novo.');
      }
    },
    feedback(msg, cls) { UI.quizFeedback(msg, cls); VRUI.refresh(msg); },
    record(pulou) {
      const q = S.quiz, cur = this.current();
      q.items.push({
        ordem: q.i + 1, alvo: cur.alvo, estrutura: GROUP[cur.alvo].nome,
        tempo_ms: Math.round(performance.now() - q.t0), erros: q.erros, dica: q.dica, pulou, plataforma: platform(),
      });
    },
    skip() { if (!S.quiz || S.quiz.locked) return; this.record(true); this.next(); },
    next() {
      const q = S.quiz;
      q.i++;
      if (q.i >= q.order.length) return this.finish();
      this.show();
    },
    abort() {
      if (S.mode !== 'quiz') return;
      if (!S.quiz.items.length) return this.finish();

      UI.confirm(
        'Encerrar desafio',
        'Deseja encerrar o desafio agora?',
        'Encerrar',
        'Continuar',
        () => this.finish(),
        null,
        true
      );
    },
    finish() {
      const q = S.quiz;
      S.mode = 'explore'; S.hint = null; S.selected = null; S.walls = false;
      const fim = new Date();
      const result = {
        participante: q.code, plataforma_inicio: q.plataforma_inicio,
        inicio: q.inicio.toISOString(), fim: fim.toISOString(),
        tempo_total_s: +((fim - q.inicio) / 1000).toFixed(1),
        total: q.order.length, respondidas: q.items.length,
        acertos: q.items.filter((it) => !it.pulou).length,
        acertos_primeira: q.items.filter((it) => !it.pulou && it.erros === 0).length,
        itens: q.items,
      };
      S.quiz = null;
      saveResult(result);
      applyVisuals(); UI.setMode(); VRUI.refresh();
      UI.showResults(result);
      Speech.speak(`Desafio concluído. ${result.acertos} de ${result.total} estruturas encontradas.`);
    },
  };

  const CSV_HEAD = 'participante,plataforma_inicio,inicio,ordem,alvo,estrutura,tempo_s,erros,dica,pulou,plataforma_resposta';
  function toCSVRows(r) {
    return r.itens.map((it) => [r.participante, r.plataforma_inicio, r.inicio, it.ordem, it.alvo, `"${it.estrutura}"`,
      (it.tempo_ms / 1000).toFixed(1), it.erros, it.dica ? 1 : 0, it.pulou ? 1 : 0, it.plataforma].join(','));
  }
  function toCSV(results) { return [CSV_HEAD].concat(...results.map(toCSVRows)).join('\n'); }
  function savedResults() { return loadPref('coracao_resultados', []); }
  function saveResult(r) { const all = savedResults(); all.push(r); savePref('coracao_resultados', all); }

  function action(id) {
    switch (id) {
      case 'path': return Path.start();
      case 'enter-ad': return Enter.start('atrio_direito');
      case 'enter-ve': return Enter.start('ventriculo_esquerdo');
      case 'quiz': return S.inVR ? UI.toast('Inicie o desafio fora do VR para digitar o código.') : UI.openQuizStart();
      case 'walls': S.walls = !S.walls; S.gaze.lock = null; if (S.mode === 'path') S.wallsBefore = S.walls; UI.syncControls(); applyVisuals(); return VRUI.refresh();
      case 'next': return Path.go(S.path.i + 1);
      case 'prev': return Path.go(S.path.i - 1);
      case 'repeat': return Speech.speak(pathSpeech());
      case 'exit': return exitMode();
      case 'speak': return speakCurrent();
      case 'rot-left':
        S.autoRotate = false;
        S.gaze.lock = null;
        rotateHeart(-Math.PI / 4);
        return VRUI.refresh();
      case 'rot-right':
        S.autoRotate = false;
        S.gaze.lock = null;
        rotateHeart(Math.PI / 4);
        return VRUI.refresh();
      case 'rot-auto':
        S.autoRotate = !S.autoRotate;
        S.gaze.lock = null;
        return VRUI.refresh();
      case 'scale': return setScale(S.scale === 1 ? 8 : S.scale === 8 ? 20 : 1);
      case 'pause': return pausePlayback();
      case 'recenter': return recenter();
      case 'skip': return Quiz.skip();
      case 'quiz-exit': return Quiz.abort();
    }
  }
  function pathSpeech() { const st = C.PATH_STEPS[S.path.i]; return `Passo ${S.path.i + 1}. ${st.titulo}. ${st.texto}${st.nota ? ' ' + st.nota : ''}`; }
  function exitMode() {
    if (S.mode === 'path') Path.exit();
    else if (S.mode === 'enter') Enter.exit();
    else if (S.mode === 'quiz') Quiz.abort();
    else clearSelection();
  }
  function speakCurrent() {
    if (S.mode === 'path') return Speech.speak(pathSpeech(), true);
    if (S.mode === 'enter') return Speech.speak(Enter.speechText(), true);
    if (S.mode === 'quiz') return Speech.speak(Quiz.current().pergunta, true);
    if (S.selected) return Speech.speak(GROUP[S.selected].nome + '. ' + GROUP[S.selected].texto, true);
    Speech.speak('Olhe fixamente para uma parte do coração para ouvir a explicação dela.', true);
  }
  function setScale(s) {
    S.scale = s; S.zoom = 1; UI.syncControls();
    if (S.mode !== 'enter') placeModel();
    VRUI.refresh();
  }
  function pausePlayback() {
    S.paused = !S.paused;
    if (S.paused) {
      Speech.stop();
      Path.pauseAnim();
      UI.syncControls();
      UI.toast('Pausado.');
    } else {
      Path.resumeAnim();
      UI.syncControls();
      UI.toast('Retomado.');
      if (S.audio) {
        if (S.mode === 'path') Path.speakStep();
        else if (S.mode === 'enter') Speech.speak(Enter.speechText(), true);
        else if (S.mode === 'quiz') Speech.speak(Quiz.current().pergunta, true);
        else if (S.selected) Speech.speak(GROUP[S.selected].nome + '. ' + GROUP[S.selected].texto, true);
      }
    }
  }
  function recenter() {
    S.rot = { x: 0, y: 0 }; S.zoom = 1; S.autoRotate = false;
    if (S.mode === 'enter') { Enter.position(); VRUI.place(); }
    else { if (!isImmersiveSession()) resetLook(); placeModel(); }
    VRUI.refresh();
    UI.toast('Recentralizado.');
  }

  function enterExitLabel() {
    if (!S.enter) return 'Sair do Coração';
    return S.enter.cfg.botaoSair || (
      S.enter.key === 'atrio_direito' ? 'Sair do Átrio Direito' : 'Sair do Ventrículo'
    );
  }

  const VRUI = {
    el: null, group: null, panel: null, buttons: [], sig: '', canvas: null, ctx: null, tex: null, hovered: null,
    init(el) {
      this.el = el;
      this.group = new THREE.Group();
      el.setObject3D('ui', this.group);
      this.canvas = document.createElement('canvas'); this.canvas.width = 1024; this.canvas.height = 512;
      this.ctx = this.canvas.getContext('2d');
      this.tex = new THREE.CanvasTexture(this.canvas); this.tex.colorSpace = THREE.SRGBColorSpace;
      this.panel = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.4),
        new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthTest: false }));
      this.panel.renderOrder = 1000;
      this.group.add(this.panel);
    },
    place() {
      if (!this.el || !S.inVR) return;
      const c = camWorldPos(), yaw = camYaw();
      const immersive = isImmersiveSession();
      const off = immersive ? 0.52 : 0.34;
      const d = immersive ? 0.92 : 1.05;
      const a = yaw + off;
      this.el.object3D.position.set(c.x - Math.sin(a) * d, c.y - 0.12, c.z - Math.cos(a) * d);
      this.el.object3D.lookAt(c.x, c.y - 0.12, c.z);
      this.el.object3D.scale.setScalar(immersive ? 0.95 : 0.8);
    },
    drawPanel(title, body, foot) {
      const ctx = this.ctx, W = 1024, H = 512;
      ctx.clearRect(0, 0, W, H);
      roundRect(ctx, 4, 4, W - 8, H - 8, 36); ctx.fillStyle = 'rgba(16,20,26,0.95)'; ctx.fill();
      ctx.lineWidth = 4; ctx.strokeStyle = '#ffcf6b'; ctx.stroke();
      ctx.fillStyle = '#ffcf6b'; ctx.font = 'bold 58px system-ui, sans-serif'; ctx.textBaseline = 'top';
      let y = 36;
      for (const line of wrap(ctx, title, W - 96).slice(0, 2)) { ctx.fillText(line, 48, y); y += 66; }
      ctx.fillStyle = '#f4f6f8'; ctx.font = '40px system-ui, sans-serif'; y += 10;
      for (const line of wrap(ctx, body, W - 96).slice(0, 7)) { ctx.fillText(line, 48, y); y += 50; }
      if (foot) { ctx.fillStyle = '#c3cad3'; ctx.font = 'italic 32px system-ui, sans-serif'; ctx.fillText(wrap(ctx, foot, W - 96)[0], 48, H - 64); }
      this.tex.needsUpdate = true;
    },
    setButtons(list) {
      const sig = list.map((b) => b.id + ':' + b.label + ':' + (b.primary ? 1 : 0)).join('|');
      if (sig === this.sig) return;
      this.sig = sig;
      this.buttons.forEach((b) => { this.group.remove(b); b.material.map.dispose(); b.material.dispose(); b.geometry.dispose(); });
      this.buttons = [];
      const perRow = 4, w = 0.185, h = 0.062, gap = 0.015;
      list.forEach((b, i) => {
        const row = Math.floor(i / perRow), col = i % perRow;
        const nRow = Math.min(perRow, list.length - row * perRow);
        const cv = document.createElement('canvas'); cv.width = 384; cv.height = 144;
        const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false }));
        mesh.renderOrder = 1001;
        mesh.position.set((col - (nRow - 1) / 2) * (w + gap), -0.2 - gap * 2 - h / 2 - row * (h + gap), 0.001);
        mesh.userData = { btn: b.id, label: b.label, primary: b.primary, cv };
        this.drawButton(mesh, false);
        this.group.add(mesh); this.buttons.push(mesh);
      });
    },
    drawButton(mesh, hover) {
      const { cv, label, primary } = mesh.userData, ctx = cv.getContext('2d');
      ctx.clearRect(0, 0, cv.width, cv.height);
      roundRect(ctx, 6, 6, cv.width - 12, cv.height - 12, 26);
      ctx.fillStyle = primary ? '#ffcf6b' : hover ? '#36404c' : '#1f262f'; ctx.fill();
      ctx.lineWidth = hover ? 10 : 5; ctx.strokeStyle = hover ? '#ffffff' : primary ? '#ffcf6b' : '#5a6575'; ctx.stroke();
      ctx.fillStyle = primary ? '#1a1400' : '#f4f6f8'; ctx.font = 'bold 44px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      let fs = 44; while (ctx.measureText(label).width > cv.width - 36 && fs > 26) { fs -= 2; ctx.font = `bold ${fs}px system-ui, sans-serif`; }
      ctx.fillText(label, cv.width / 2, cv.height / 2 + 2);
      mesh.material.map.needsUpdate = true;
    },
    setHover(id) {
      if (id === this.hovered) return;
      this.hovered = id;
      this.buttons.forEach((b) => this.drawButton(b, b.userData.btn === id));
    },
    refresh() {
      if (!this.el || !S.inVR) {
        if (this.el) this.el.object3D.visible = false;
        return;
      }
      this.el.object3D.visible = true;
      this.place();

      if (!S.selected || !GROUP[S.selected]) {
        const dica = S.controllers.size
          ? 'Aponte o controle para uma parte do coração para ver a explicação ou use as setas para girar.'
          : 'Mova o mouse para olhar, fixe o olhar por 1,5 s em uma parte do coração ou use as setas para girar.';
        this.drawPanel('Como usar em RV', dica, 'Gire o coração apenas pelos botões de seta.');
        this.setButtons([
          { id: 'rot-left', label: '◀ 45°' },
          { id: 'rot-auto', label: S.autoRotate ? 'Parar giro' : 'Girar 360°', primary: S.autoRotate },
          { id: 'rot-right', label: '45° ▶' },
          { id: 'walls', label: 'Transparente', primary: S.walls },
        ]);
        return;
      }

      const g = GROUP[S.selected];
      const foot = S.controllers.size
        ? 'Aponte e aperte o gatilho nos botões abaixo.'
        : 'Fixe o olhar 1,5 s nos botões para ouvir, girar ou fechar.';
      this.drawPanel(g.nome, g.texto, foot);
      this.setButtons([
        { id: 'speak', label: 'Ouvir', primary: true },
        { id: 'rot-left', label: '◀ 45°' },
        { id: 'rot-right', label: '45° ▶' },
        { id: 'exit', label: 'Fechar' },
      ]);
    },
  };

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function wrap(ctx, text, maxW) {
    const out = [];
    String(text).split('\n').forEach((para) => {
      let line = '';
      para.split(/\s+/).forEach((w) => {
        const t = line ? line + ' ' + w : w;
        if (ctx.measureText(t).width > maxW && line) { out.push(line); line = w; } else line = t;
      });
      out.push(line);
    });
    return out;
  }

  const Gaze = {
    group: null, ring: null, prog: null,
    init(sceneObj) {
      this.group = new THREE.Group();
      const m = (c, o) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, depthTest: false });
      this.ring = new THREE.Mesh(new THREE.RingGeometry(0.009, 0.014, 32), m('#ffffff', 0.9));
      this.prog = new THREE.Mesh(new THREE.RingGeometry(0.016, 0.022, 32, 1, 0, 0.001), m('#ffcf6b', 1));
      this.ring.renderOrder = this.prog.renderOrder = 2000;
      this.group.add(this.ring, this.prog);
      this.group.visible = false;
      sceneObj.add(this.group);
    },
    setProgress(k) {
      this.prog.geometry.dispose();
      this.prog.geometry = new THREE.RingGeometry(0.016, 0.022, 32, 1, Math.PI / 2, -Math.max(0.001, k * Math.PI * 2));
    },
    tick(now) {
      const active = S.inVR && S.controllers.size === 0;
      this.group.visible = active;
      if (!active) return;
      const p = camWorldPos(), d = camForward();
      this.group.position.copy(p).addScaledVector(d, 0.8);
      threeCam.getWorldQuaternion(this.group.quaternion);
      if (now - S.gaze.last < 90) return;
      S.gaze.last = now;

      R.ray.set(p, d);
      const res = pickWithRay(R.ray);

      if (!S.selected && now < S.gaze.introUntil && (!res || res.type !== 'button')) {
        S.gaze.key = null;
        S.gaze.t0 = now;
        this.setProgress(0);
        return;
      }

      if (res && res.type === 'group' && res.id === S.selected) {
        S.gaze.key = 'g:' + res.id;
        S.gaze.t0 = now;
        this.setProgress(0);
        return;
      }

      const key = res ? (res.type === 'button' ? 'b:' + res.id : res.type === 'group' ? 'g:' + res.id : null) : null;
      VRUI.setHover(res && res.type === 'button' ? res.id : null);
      if (key !== S.gaze.key) { S.gaze.key = key; S.gaze.t0 = now; if (key !== S.gaze.lock) S.gaze.lock = null; }
      if (!key || key === S.gaze.lock) { this.setProgress(0); return; }
      const k = (now - S.gaze.t0) / GAZE_MS;
      this.setProgress(Math.min(1, k));
      if (k >= 1) { S.gaze.lock = key; this.setProgress(0); handlePick(res); }
    },
  };

  const UI = {
    audioOnSvg: `<span class="icon-badge icon-badge--top icon-badge--audio-on" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg></span>`,
    audioOffSvg: `<span class="icon-badge icon-badge--top icon-badge--audio-off" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg></span>`,
    pauseSvg: `<span class="icon-badge icon-badge--top icon-badge--pause" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg></span>`,
    playSvg: `<span class="icon-badge icon-badge--top icon-badge--play" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg></span>`,
    copySvg: `<span class="icon-badge icon-badge--copy" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></span>`,
    downloadSvg: `<span class="icon-badge icon-badge--dl" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v13"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg></span>`,
    eraserSvg: `<span class="icon-badge icon-badge--clr" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/></svg></span>`,
    enterAudioSvg: `<span class="icon-badge icon-badge--repeat" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg></span>`,
    prevSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>`,
    nextSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`,
    finishSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`,

    init() {
      const lt = $('#layerToggles');
      C.LAYERS.forEach((l) => {
        const lab = document.createElement('label'); lab.className = 'switch';
        lab.innerHTML = `<input type="checkbox" data-layer="${l.id}"> <span>${l.nome}</span>`;
        lt.appendChild(lab);
      });
      lt.addEventListener('change', (e) => { const l = e.target.dataset.layer; if (l) { S.layers[l] = e.target.checked; applyVisuals(); } });
      $('#tglWalls').addEventListener('change', (e) => { S.walls = e.target.checked; if (S.mode === 'path') S.wallsBefore = S.walls; applyVisuals(); VRUI.refresh(); });

      document.querySelectorAll('[data-scale]').forEach((b) => b.addEventListener('click', () => setScale(+b.dataset.scale)));

      const ul = $('#structList');
      let lastLayer = null;
      C.GROUPS.forEach((g) => {
        if (g.layer !== lastLayer) {
          lastLayer = g.layer;
          const h = document.createElement('li'); h.className = 'group-label'; h.textContent = LAYER_TITLES[g.layer]; h.setAttribute('aria-hidden', 'true');
          ul.appendChild(h);
        }
        const li = document.createElement('li');
        li.innerHTML = `<button data-id="${g.id}"><span class="swatch" style="background:${g.cor}"></span>${g.nome}</button>`;
        ul.appendChild(li);
      });
      ul.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-id]'); if (!b) return;
        select(b.dataset.id);
        if (IS_MOBILE || innerWidth <= 820) this.closeMenu();
      });

      document.querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => {
        if (IS_MOBILE || innerWidth <= 820) this.closeMenu();
        action(b.dataset.action);
      }));

      $('#btnMenu').addEventListener('click', (e) => { e.stopPropagation(); this.toggleMenu(); });
      $('#btnMenuClose').addEventListener('click', (e) => { e.stopPropagation(); this.closeMenu(); $('#btnMenu').focus(); });
      document.addEventListener('pointerdown', (e) => {
        const sb = $('#sidebar');
        if (innerWidth <= 820 && sb.classList.contains('open') && !sb.contains(e.target) && !$('#btnMenu').contains(e.target)) {
          this.closeMenu();
        }
      });
      $('#btnAudio').addEventListener('click', () => {
        S.audio = !S.audio;
        savePref('coracao_audio', S.audio);
        if (!S.audio) Speech.stop();
        this.syncControls();
        this.toast(S.audio ? 'Áudio ligado.' : 'Áudio desligado.');
      });
      $('#btnPause').addEventListener('click', () => action('pause'));
      $('#btnRecenter').addEventListener('click', () => action('recenter'));
      $('#btnAbout').addEventListener('click', () => {
        $('#modal').dataset.modalKind = 'about';
        this.modal('Sobre e créditos', $('#tplAbout').content.cloneNode(true));
      });
      $('#btnVR').addEventListener('click', () => {
        if (S.inVR) {
          exitVRMode();
          return;
        }
        UI.confirm(
          'Entrar em Realidade Virtual',
          'Deseja entrar no modo de Realidade Virtual agora?',
          'Sim',
          'Não',
          async () => {
            if (S.mode === 'path') Path.exit();
            if (S.mode === 'enter') Enter.exit(true);
            prepareVRSessionState();
            await requestDeviceOrientationPermission();
            await requestVRFullscreen();
            if (navigator.xr && navigator.xr.isSessionSupported) {
              try {
                const ok = await navigator.xr.isSessionSupported('immersive-vr');
                if (ok) {
                  prepareVRSessionState();
                  S.inVR = true;
                  applyVRModeUI(true);
                  applyVisuals();
                  scene.enterVR();
                  return;
                }
              } catch (e) {}
            }
            prepareVRSessionState();
            S.inVR = true;
            applyVRModeUI(true);
            applyVisuals();
            if (IS_MOBILE && screen.orientation && screen.orientation.lock) {
              try { await screen.orientation.lock('landscape'); } catch (e) {}
            }
            placeModel();
            VRUI.refresh();
            UI.toast('Fixe o olhar em uma parte do coração para ver sua descrição. Esc para sair.');
          }
        );
      });

      document.addEventListener('fullscreenchange', () => {
        if (!document.fullscreenElement && S.inVR && !(scene && scene.is('vr-mode'))) {
          restoreExploreAfterVR();
          UI.toast('Modo VR encerrado.');
        }
      });

      $('#infoClose').addEventListener('click', clearSelection);
      $('#btnSpeak').addEventListener('click', () => S.selected && Speech.speak(GROUP[S.selected].nome + '. ' + GROUP[S.selected].texto, true));
      $('#btnLibras').addEventListener('click', () => this.libras(S.selected ? GROUP[S.selected].nome : ''));

      $('#pathPrev').addEventListener('click', () => action('prev'));
      $('#pathNext').addEventListener('click', () => action('next'));
      $('#pathRepeat').addEventListener('click', () => action('repeat'));
      $('#pathExit').addEventListener('click', () => Path.exit());
      $('#enterSpeak').addEventListener('click', () => action('speak'));
      $('#enterExit').addEventListener('click', () => Enter.exit());
      $('#quizSkip').addEventListener('click', () => Quiz.skip());
      $('#quizExit').addEventListener('click', () => Quiz.abort());

      $('#modalClose').addEventListener('click', () => this.closeModal());
      $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') this.closeModal(); });

      $('#btnStart').addEventListener('click', () => {
        $('#splash').hidden = true; S.started = true;
        syncRecenterVisibility();
        placeModel();
        Speech.speak('Bem-vindo ao Coração por Dentro. Toque ou clique em uma estrutura para ouvir o nome dela.');
        setTimeout(() => this.checkVoice(), 800);
      });

      document.addEventListener('keydown', (e) => this.onKey(e));
      this.syncControls();
      syncRecenterVisibility();
    },

    checkVoice() {
      if (!Speech.ok) return this.toast('Áudio indisponível neste navegador. Use o texto na tela.', 5000);
      if (!S.voice && speechSynthesis.getVoices().length) this.toast('Não há voz em português neste aparelho; o áudio usará a voz padrão.', 5000);
    },

    toggleMenu(force) {
      const sb = $('#sidebar');
      const isMobile = innerWidth <= 820;
      const isOpen = isMobile ? sb.classList.contains('open') : !sb.classList.contains('closed');
      const open = force != null ? force : !isOpen;
      sb.classList.toggle('open', isMobile && open);
      sb.classList.toggle('closed', !isMobile && !open);
      $('#btnMenu').setAttribute('aria-expanded', String(open));
      syncRecenterVisibility();
    },
    closeMenu() { this.toggleMenu(false); },

    syncControls() {
      $('#tglWalls').checked = S.walls;
      document.querySelectorAll('[data-layer]').forEach((i) => (i.checked = !!S.layers[i.dataset.layer]));
      document.querySelectorAll('[data-scale]').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.scale === S.scale)));
      const a = $('#btnAudio');
      a.setAttribute('aria-pressed', String(S.audio));
      a.setAttribute('aria-label', S.audio ? 'Áudio ligado' : 'Áudio desligado');
      a.title = 'Áudio';
      a.innerHTML = S.audio ? this.audioOnSvg : this.audioOffSvg;
      const p = $('#btnPause');
      if (p) {
        p.setAttribute('aria-pressed', String(S.paused));
        p.setAttribute('aria-label', S.paused ? 'Retomar' : 'Pausar');
        p.title = 'Pause';
        p.innerHTML = S.paused ? this.playSvg : this.pauseSvg;
      }
      const menu = $('#btnMenu');
      if (menu && !menu.title) menu.title = 'Menu';
      const about = $('#btnAbout');
      if (about && !about.title) about.title = 'Sobre';
      const rec = $('#btnRecenter');
      if (rec && !rec.title) rec.title = 'Recentralizar';
    },

    syncList() {
      document.querySelectorAll('#structList button[data-id]').forEach((b) => {
        const id = b.dataset.id, m = S.meshes[id];
        b.setAttribute('aria-current', String(S.selected === id));
        b.classList.toggle('off', !!m && !m.visible);
      });
      $('#tglWalls').checked = S.walls;
    },

    showInfo(id) {
      if (S.mode !== 'explore' || S.inVR) {
        $('#info').hidden = true;
        return;
      }
      const g = GROUP[id];
      $('#infoTitle').textContent = g.nome; $('#infoText').textContent = g.texto;
      $('#info').hidden = false;
      placeModel();
    },
    hideInfo() {
      $('#info').hidden = true;
      placeModel();
    },

    setMode() {
      const m = S.mode;
      $('#pathBar').hidden = m !== 'path' || S.inVR;
      $('#enterBar').hidden = m !== 'enter' || S.inVR;
      $('#quizBar').hidden = m !== 'quiz' || S.inVR;
      $('#listSection').hidden = m === 'quiz';
      if (m !== 'explore' || S.inVR) this.hideInfo(); else if (S.selected) this.showInfo(S.selected);
      if (m === 'enter') {
        const cfg = S.enter.cfg, n = Enter.note();
        $('#enterTitle').textContent = cfg.titulo;
        $('#enterText').innerHTML = cfg.texto + (n ? `<span class="path-note">${n}</span>` : '');
        $('#enterSpeak').innerHTML = `${this.enterAudioSvg}<span>Ouvir</span>`;
        $('#enterExit').textContent = enterExitLabel();
      }
      this.syncControls();
      syncRecenterVisibility();
      placeModel();
    },

    showPathStep() {
      const i = S.path.i, st = C.PATH_STEPS[i];
      const isLast = i === C.PATH_STEPS.length - 1;
      $('#pathStep').textContent = `Passo ${i + 1} de ${C.PATH_STEPS.length}: ${st.titulo}`;
      $('#pathText').innerHTML = st.texto + (st.nota ? `<span class="path-note">${st.nota}</span>` : '');
      $('#pathPrev').disabled = i === 0;
      $('#pathPrev').innerHTML = `${this.prevSvg}<span>Anterior</span>`;
      $('#pathNext').innerHTML = isLast
        ? `<span>Concluir</span>${this.finishSvg}`
        : `<span>Próximo</span>${this.nextSvg}`;
      $('#pathExit').hidden = isLast;
    },

    showQuestion(count, q) {
      $('#quizCount').textContent = count; $('#quizQuestion').textContent = q;
      this.quizFeedback('', '');
    },
    quizFeedback(msg, cls) { const f = $('#quizFeedback'); f.textContent = msg; f.className = 'feedback ' + (cls || ''); },

    toast(msg, ms = 2600) {
      if (S.inVR) return;
      const t = $('#toast'); t.textContent = msg; t.hidden = false;
      clearTimeout(this._tt); this._tt = setTimeout(() => (t.hidden = true), ms);
    },

    modal(title, content) {
      const titleEl = $('#modalTitle');
      if (title && typeof title === 'object' && title.html) {
        titleEl.innerHTML = title.html;
      } else {
        titleEl.textContent = title;
      }
      const body = $('#modalBody'); body.innerHTML = '';
      if (typeof content === 'string') body.innerHTML = content; else body.appendChild(content);
      const modalEl = $('#modal');
      modalEl.hidden = false;
      this._lastFocus = document.activeElement;

      modalEl.scrollTop = 0;
      body.scrollTop = 0;
      if (modalEl.firstElementChild) modalEl.firstElementChild.scrollTop = 0;

      setTimeout(() => {
        const f = body.querySelector('input') || $('#modalClose');
        if (f) f.focus({ preventScroll: true });
        modalEl.scrollTop = 0;
        body.scrollTop = 0;
        if (modalEl.firstElementChild) modalEl.firstElementChild.scrollTop = 0;
      }, 30);
    },
    closeModal() {
      const m = $('#modal');
      delete m.dataset.modalKind;
      m.hidden = true;
      if (this._lastFocus && this._lastFocus.focus) this._lastFocus.focus();
    },

    confirm(title, message, okLabel, cancelLabel, onConfirm, onCancel, swap = false) {
      const box = document.createElement('div');
      const okBtn = `<button type="button" class="btn primary" id="confirmOk">${okLabel}</button>`;
      const cancelBtn = `<button type="button" class="btn" id="confirmCancel">${cancelLabel}</button>`;
      box.innerHTML = `
        <p>${message}</p>
        <div class="row" style="margin-top:14px">
          ${swap ? `${okBtn}${cancelBtn}` : `${cancelBtn}${okBtn}`}
        </div>
      `;
      this.modal(title, box);
      $('#confirmCancel').addEventListener('click', () => {
        this.closeModal();
        if (onCancel) onCancel();
      });
      $('#confirmOk').addEventListener('click', () => {
        this.closeModal();
        if (onConfirm) onConfirm();
      });
    },

    libras(nome) {
      this.modal('Libras', `<div class="libras-box"><div>
        <p><strong>Vídeo em Libras</strong>${nome ? ': ' + nome : ''}</p>
        <p>Conteúdo será gravado com intérprete.<br><em>(Simulado neste MVP.)</em></p></div></div>`);
    },

    openQuizStart() {
      const n = savedResults().length;
      const q = C.QUIZ_INTRO || {};
      const baseTitle = q.titulo || 'DESAFIO: Encontre as estruturas!';
      const iconSvg = `<span class="icon-badge icon-badge--title icon-badge--heart" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></span>`;
      const title = { html: `<span class="title-flex">${iconSvg}<span>${baseTitle}</span></span>` };
      const desc = q.descricao || '12 perguntas em ordem aleatória, selecione a estrutura do Coração no modelo 3D. Depois de 2 erros a dica aparece para você.';
      const label = q.rotuloCodigo || 'Código do participante [ex: P07].';
      const note = q.observacaoCodigo || 'Obs: Não use seu nome.';
      const placeholder = q.placeholderCodigo || 'P07';
      const btnStart = q.botaoComecar || 'Iniciar';
      const savedTitle = q.tituloSalvos || 'Resultados salvos neste aparelho:';
      const btnDl = q.botaoBaixarTodos || 'Baixar todos (CSV)';
      const btnClr = q.botaoApagarTodos || 'Apagar resultados salvos';

      this.modal(title, `
        <p>${desc}</p>
        <form id="quizForm">
          <div class="field">
            <label for="pcode"><strong>${label}</strong><br><span style="font-size:0.85em; color:#a0a8b0;">${note}</span></label>
            <input id="pcode" required maxlength="12" pattern="[A-Za-z0-9_\\-]{1,12}" autocomplete="off" placeholder="${placeholder}">
          </div>
          <div class="row row-end"><button class="btn primary big" type="submit">${btnStart}</button></div>
        </form>
        <h3>${savedTitle} ${n}</h3>
        <div class="row">
          <button class="btn" id="dlAll" ${n ? '' : 'disabled'}>${this.downloadSvg}${btnDl}</button>
          <button class="btn" id="clrAll" ${n ? '' : 'disabled'}>${this.eraserSvg}${btnClr}</button>
        </div>`);
      $('#quizForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const code = $('#pcode').value.trim().toUpperCase();
        if (!code) return;
        this.closeModal(); Quiz.start(code);
      });
      $('#dlAll').addEventListener('click', () => download(`desafio_todos_${today()}.csv`, toCSV(savedResults())));
      $('#clrAll').addEventListener('click', () => {
        const msgCount = n === 1
          ? 'Apagar 1 resultado salvo neste aparelho? Isso não pode ser desfeito.'
          : `Apagar os ${n} resultados salvos neste aparelho? Isso não pode ser desfeito.`;
        this.confirm(
          'Apagar resultados',
          msgCount,
          `${this.eraserSvg}Apagar resultados`,
          'Cancelar',
          () => {
            savePref('coracao_resultados', []);
            this.openQuizStart();
          },
          () => this.openQuizStart()
        );
      });
    },

    showResults(r) {
      const json = JSON.stringify(r, null, 2), csv = toCSV([r]);
      const rows = r.itens.map((it) => `<tr><td>${it.ordem}</td><td>${it.estrutura}</td><td style="white-space:nowrap">${(it.tempo_ms / 1000).toFixed(1)}&nbsp;s</td>
        <td>${it.erros}</td><td>${it.dica ? 'sim' : 'não'}</td><td>${it.pulou ? 'pulou' : 'ok'}</td></tr>`).join('');
      const checkSvg = `<span class="done-tick" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></span>`;
      const title = { html: `<span class="title-flex"><span>Desafio concluído</span>${checkSvg}</span>` };
      this.modal(title, `
        <p><strong>Participante:</strong> ${r.participante} · <strong>Plataforma:</strong> ${r.plataforma_inicio}</p>
        <p style="font-size:1.25rem; margin-bottom:4px"><strong>${r.acertos} de ${r.total}</strong> encontradas (${r.acertos_primeira} de primeira)</p>
        <p style="font-size:1.15rem; margin-top:0">Tempo total: <strong style="white-space:nowrap">${r.tempo_total_s}&nbsp;s</strong></p>
        <table class="results"><thead><tr><th>#</th><th>Estrutura</th><th>Tempo</th><th>Erros</th><th>Dica</th><th></th></tr></thead><tbody>${rows}</tbody></table>
        <div class="row" style="margin:14px 0">
          <button class="btn primary" id="copyRes">${this.copySvg}Copiar resultados</button>
          <button class="btn" id="dlRes">${this.downloadSvg}Baixar CSV</button>
        </div>
        <label for="exportTxt" class="hint">JSON e CSV (se a cópia falhar, selecione o texto abaixo):</label>
        <textarea id="exportTxt" class="export" readonly></textarea>`);
      const ta = $('#exportTxt'); ta.value = json + '\n\n' + csv;
      $('#copyRes').addEventListener('click', () => copyText(ta));
      $('#dlRes').addEventListener('click', () => download(`desafio_${r.participante}_${today()}.csv`, csv));
    },

    onKey(e) {
      if (!$('#modal').hidden) { if (e.key === 'Escape') this.closeModal(); return; }
      if (!$('#splash').hidden) return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === 'Escape') {
        if (S.inVR) { e.preventDefault(); exitVRMode(); return; }
        if (S.mode !== 'explore') exitMode();
        else { clearSelection(); this.closeMenu(); }
        return;
      }
      if (S.mode === 'path' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault(); return action(e.key === 'ArrowRight' ? 'next' : 'prev');
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      const btns = Array.from(document.querySelectorAll('#structList button[data-id]'));
      const idx = btns.indexOf(document.activeElement);
      if (idx >= 0) { e.preventDefault(); btns[(idx + dir + btns.length) % btns.length].focus(); return; }
      if (S.mode !== 'explore') return;
      if (tag === 'button' || tag === 'a') return;
      e.preventDefault();
      const ids = C.GROUPS.map((g) => g.id);
      const cur = S.selected ? ids.indexOf(S.selected) : (dir > 0 ? -1 : 0);
      select(ids[(cur + dir + ids.length) % ids.length]);
    },
  };

  function today() { return new Date().toISOString().slice(0, 10); }
  function download(name, text) {
    const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  }
  function copyText(ta) {
    const fallback = () => {
      ta.focus(); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
      UI.toast(ok ? 'Resultados copiados.' : 'Selecione o texto e copie manualmente.');
    };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(ta.value).then(() => UI.toast('Resultados copiados.'), fallback);
    else fallback();
  }

  function setupPointer() {
    const cv = scene.canvas, ptrs = new Map();
    let pinch = null, multi = false;
    cv.addEventListener('pointerdown', (e) => {
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: S.zoom }; multi = true; }
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}
    });
    cv.addEventListener('pointermove', (e) => {
      const p = ptrs.get(e.pointerId);
      if (S.inVR && !isImmersiveSession() && e.pointerType === 'mouse') {
        const r = cv.getBoundingClientRect();
        const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
        threeCam.updateMatrixWorld(true);
        R.ray.setFromCamera(ndc, threeCam);
        const res = pickWithRay(R.ray);
        VRUI.setHover(res && res.type === 'button' ? res.id : null);
      }
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
      if (S.inVR || isImmersiveSession() || S.mode === 'enter') return;
      if (ptrs.size === 1 && !multi) {
        S.autoRotate = false;
        S.rot.y += dx * 0.008; S.rot.x = THREE.MathUtils.clamp(S.rot.x + dy * 0.008, -1.4, 1.4);
        modelo.object3D.rotation.set(S.rot.x, S.rot.y, 0);
      } else if (ptrs.size === 2 && pinch) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        S.zoom = THREE.MathUtils.clamp(pinch.z * (pinch.d / Math.max(1, d)), 0.35, 2.5); placeModel();
      }
    });
    const up = (e) => {
      const p = ptrs.get(e.pointerId); if (!p) return;
      ptrs.delete(e.pointerId);
      if (!multi && e.type === 'pointerup' && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 6 && S.started) pickScreen(e.clientX, e.clientY);
      if (ptrs.size === 0) { multi = false; pinch = null; }
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('wheel', (e) => {
      if (isImmersiveSession() || S.mode === 'enter') return;
      e.preventDefault();
      S.zoom = THREE.MathUtils.clamp(S.zoom * Math.exp(e.deltaY * 0.001), 0.35, 2.5); placeModel();
    }, { passive: false });
    window.addEventListener('resize', () => setTimeout(() => { placeModel(); syncRecenterVisibility(); }, 50));
  }

  AFRAME.registerComponent('app-root', {
    init() {
      const sc = this.el;
      const boot = () => {
        threeCam = camEl.getObject3D('camera');
        fader = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12),
          new THREE.MeshBasicMaterial({ color: '#000', side: THREE.BackSide, transparent: true, opacity: 0, depthTest: false }));
        fader.renderOrder = 3000; fader.visible = false; sc.object3D.add(fader);
        headlamp = new THREE.PointLight(0xfff1dd, 0, 0, 0); sc.object3D.add(headlamp);
        Gaze.init(sc.object3D);
        setupPointer();
        syncLookControls();
        placeModel();
        syncRecenterVisibility();
      };
      if (sc.hasLoaded) boot(); else sc.addEventListener('loaded', boot);

      sc.addEventListener('enter-vr', () => {
        if (!sc.is('vr-mode')) return;
        prepareVRSessionState();
        S.inVR = true;
        applyVRModeUI(true);
        setTimeout(() => { placeModel(); VRUI.refresh(); }, 400);
      });
      sc.addEventListener('exit-vr', () => {
        restoreExploreAfterVR();
      });
    },
    tick() {
      if (!threeCam) return;
      const now = performance.now();
      tickFade(now);
      if (!S.ready) return;
      Path.tick(now);
      if (S.autoRotate && !S.paused && S.mode !== 'enter' && modelo) {
        rotateHeart(0.012);
      }
      if (S.mode === 'enter' && headlamp) camWorldPos(headlamp.position);
      if (S.hint && S.meshes[S.hint]) S.meshes[S.hint].material.emissiveIntensity = REDUCED ? 0.8 : 0.25 + 0.65 * (0.5 + 0.5 * Math.sin(now * 0.008));
      if (S.inVR) {
        Gaze.tick(now);
        if (S.controllers.size && now - (this._hv || 0) > 60) {
          this._hv = now; let hov = null;
          S.controllers.forEach((id) => {
            const el = document.getElementById(id);
            const res = el && pickWithRay(rayFromController(el));
            if (res && res.type === 'button') hov = res.id;
          });
          VRUI.setHover(hov);
        }
      }
    },
  });

  AFRAME.registerComponent('controller-pick', {
    init() {
      const el = this.el;
      el.addEventListener('controllerconnected', () => { S.controllers.add(el.id); VRUI.refresh(); });
      el.addEventListener('controllerdisconnected', () => { S.controllers.delete(el.id); VRUI.refresh(); });
      el.addEventListener('triggerdown', () => { if (S.inVR && S.ready) handlePick(pickWithRay(rayFromController(el))); });
    },
  });

  AFRAME.registerComponent('vr-ui', { init() { VRUI.init(this.el); } });

  document.addEventListener('DOMContentLoaded', () => {
    scene = $('#scene'); camEl = $('#camera'); pivot = $('#pivot'); modelo = $('#modelo');
    window.__app = { S, action, select, Quiz, Path, Enter };

    Speech.init();
    UI.init();

    const asset = $('#coracao'), fill = $('#progressFill'), txt = $('#progressText'), bar = document.querySelector('.progress');
    asset.addEventListener('progress', (e) => {
      const d = e.detail || {};
      if (d.totalBytes) {
        const pct = Math.round((100 * d.loadedBytes) / d.totalBytes);
        fill.style.width = pct + '%'; bar.setAttribute('aria-valuenow', pct);
        txt.textContent = `Carregando o modelo… ${pct}% (${(d.loadedBytes / 1048576).toFixed(1)} de ${(d.totalBytes / 1048576).toFixed(1)} MB)`;
      }
    });
    asset.addEventListener('error', () => { txt.textContent = 'Não foi possível baixar o modelo. Verifique a conexão e recarregue a página.'; });

    modelo.addEventListener('model-loaded', (e) => {
      setupModel(e.detail.model);
      S.ready = true;
      fill.style.width = '100%'; bar.setAttribute('aria-valuenow', 100);
      txt.textContent = 'Modelo carregado.';
      const b = $('#btnStart'); b.disabled = false; b.focus();
      VRUI.refresh();
      scene.emit('app-ready');
    });
    modelo.addEventListener('model-error', () => { txt.textContent = 'Erro ao abrir o modelo 3D.'; });

    const btnVR = $('#btnVR');
    if (btnVR) btnVR.hidden = false;
    if (navigator.xr && navigator.xr.isSessionSupported) {
      navigator.xr.isSessionSupported('immersive-vr').catch(() => {});
    }
  });
})();
```[cite: 2]

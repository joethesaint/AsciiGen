/**
 * PointGen v5 – wires the source, the two renderers and the sidebar together.
 *
 * ASCII mode:     source scene -> AsciiPass (fixed character grid)
 * Particles mode: sampled points -> ParticleSystem
 * Switching modes cross-fades: the ASCII grid fades while particles spring
 * in from their scatter shell. Loading a new source morphs the live particles.
 */
(function () {
    const BG = new THREE.Color('#0a0b0c');
    const RAMP_LEVELS = { classic: 10, detailed: 32, blocks: 5 };

    // Safe starting quality for this machine (see engine/device.js).
    const device = Device.pickTier(Device.probe());
    let tier = device.tier;
    let particlesOK = device.particles;
    let lastDetails = null;    // detail points of the current picture, for the film tour
    let tour = null;           // film tour camera for gallery shows (engine/tour.js), set up with the gallery below
    let userSetQuality = false; // once the user picks a count or cell size, stop auto-adjusting

    const config = {
        render: 'ascii', glyphs: 'classic', color: 'mono', sprite: 'dots', motion: 'still',
        auto: true, cell: tier.cell, contrast: 130, bias: 0, edges: false, invert: false,
        heartbeat: false, bpm: 72,
        count: tier.count, size: 10, force: 35, radius: 35, spring: 14, trails: false, orbit: false,
    };

    // ---------- surviving a lost graphics context ----------
    // Phones reclaim GPU memory from background tabs (and under pressure), which kills
    // the WebGL context: the canvas turns white. We save the session, then reload.
    const SAVE_KEY = 'pointgen.session';
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(SAVE_KEY) || 'null'); sessionStorage.removeItem(SAVE_KEY); } catch (_) { /* storage blocked */ }
    if (saved && saved.config) Object.assign(config, saved.config);

    // Keeping the previous frame (needed only for trails) costs extra GPU memory, which
    // phones can't spare, so it's kept on desktop-class devices only.
    const keepFrames = tier.name === 'high' && !matchMedia('(pointer: coarse)').matches;
    if (!keepFrames) config.trails = false;

    // preserveDrawingBuffer keeps the last frame, which trails need.
    const renderer = new THREE.WebGLRenderer({ antialias: tier.antialias, preserveDrawingBuffer: keepFrames });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, tier.pixelRatio));
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.autoClear = false;
    document.getElementById('canvas-holder').appendChild(renderer.domElement);

    const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 100);
    camera.position.set(0, 0.2, 3.6);
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.minDistance = 1.2;
    controls.maxDistance = 12;
    controls.saveState();

    const sourceScene = new THREE.Scene();
    // PBR models (especially metallic ones) render near-black without an environment to reflect.
    sourceScene.environment = new THREE.PMREMGenerator(renderer).fromScene(new THREE.RoomEnvironment(), 0.04).texture;
    const particleScene = new THREE.Scene();
    const ascii = new AsciiPass(renderer);
    const particles = new ParticleSystem(renderer);
    particleScene.add(particles.points);

    const debug = { raw: false };
    let source = null;      // { url, isModel, live? }
    let sourceObject = null;
    let sourceTick = null;
    let sourceCleanup = null;
    const sourceScale = new THREE.Vector3(1, 1, 1);
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let heartbeatTime = 0;
    let asciiOpacity = 1;   // eased toward the target for the active mode
    let particleOpacity = 0;

    // Trails: instead of clearing, darken the last frame a little.
    const fadeScene = new THREE.Scene();
    fadeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2),
        // Material colours are encoded to sRGB on output, so convert BG back to linear first.
        new THREE.MeshBasicMaterial({ color: BG.clone().convertSRGBToLinear(), transparent: true, opacity: 0.16, depthTest: false })));
    const fadeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const statusEl = document.getElementById('status-msg');
    const statsEl = document.getElementById('stats');
    const setStatus = (msg) => { statusEl.textContent = msg; };

    // ---------- glyphs ----------
    function rebuildAtlas() {
        const atlas = Glyphs.createGlyphAtlas(config.glyphs, RAMP_LEVELS[config.glyphs]);
        ascii.setAtlas(atlas);
        particles.setAtlas(atlas);
    }

    // ---------- loader ----------
    // The orb engine is an ES module from a CDN, so it may arrive after the first
    // load starts; until then the label alone says "Loading…".
    const loaderEl = document.getElementById('loader');
    const loaderLabel = document.getElementById('loader-label');
    let orb = null;
    function startOrb() {
        if (orb || loaderEl.hidden || !window.ThinkingOrb) return;
        const state = window.ThinkingOrb.randomState();
        orb = window.ThinkingOrb.mount(document.getElementById('loader-orb'), { state, size: 64, dark: true });
        loaderLabel.textContent = `${state[0].toUpperCase()}${state.slice(1)}…`;
    }
    window.addEventListener('thinking-orb-ready', startOrb);
    function showLoader() { loaderEl.hidden = false; loaderLabel.textContent = 'Loading…'; startOrb(); }
    function hideLoader() { loaderEl.hidden = true; if (orb) { orb.stop(); orb = null; } }

    // ---------- source loading ----------
    // Frees what an old source put on the GPU. Without this every load leaves a
    // geometry, a material and a texture behind, and phones run out of memory.
    function disposeObject(obj) {
        obj.traverse((o) => {
            if (o.geometry) o.geometry.dispose();
            [].concat(o.material || []).forEach((m) => {
                for (const k in m) if (m[k] && m[k].isTexture) m[k].dispose();
                m.dispose();
            });
        });
    }

    function replaceSource(result) {
        if (sourceObject) { sourceScene.remove(sourceObject); disposeObject(sourceObject); }
        sourceObject = result.object;
        sourceTick = result.tick || null;
        sourceScale.copy(sourceObject.scale);
        sourceScene.add(sourceObject);
        lastDetails = result.details;
        tour?.setImage(result.details); // a new picture: the tour restarts on the wide shot
        limitOrbit(result.kind === 'image');
        const p = result.particles;
        if (particlesOK) {
            try { particles.setData(p.positions, p.colors, p.luma); }
            catch (e) { console.error(e); disableParticles(); }
        }
    }

    // Each load takes a ticket; a load that finishes after a newer one started is dropped,
    // so a slow image can't land on top of the one the user chose last.
    let loadSeq = 0;
    const isStale = (ticket) => ticket !== loadSeq;

    // ---------- auto calibration ----------
    // Keys the user moved by hand; Auto leaves those alone until Auto is switched off and on again.
    const manual = new Set();
    let lastStats = null;
    function autoCalibrate() {
        if (!config.auto || !lastStats) return;
        // minCell: the same floor as the show's sharp band, so weak devices stay a little coarser.
        const a = Calibrate.autoCalibrate(lastStats, { width: innerWidth, height: innerHeight, minCell: Math.max(4, tier.cell - 2) });
        // During the show, drift owns its keys (cell, contrast, glyphs, colour...); Auto sets only the rest.
        const skip = (k) => manual.has(k) || (drift.active && Drift.KEYS.includes(k));
        Object.keys(a).forEach((k) => { if (!skip(k)) config[k] = a[k]; });
        if (!skip('glyphs')) rebuildAtlas();
        syncInputs();
        applyConfig();
    }
    const userTouched = (k) => { if (config.auto) manual.add(k); };

    function clearLiveSource() {
        sourceCleanup?.();
        sourceCleanup = null;
        sourceTick = null;
    }

    // Uploaded files live at blob: URLs; release the previous one once the next is in.
    let blobUrl = null;
    function trackBlob(url) {
        if (blobUrl && blobUrl !== url) URL.revokeObjectURL(blobUrl);
        blobUrl = url.startsWith('blob:') ? url : null;
    }

    async function load(url, isModel) {
        const ticket = ++loadSeq;
        clearLiveSource();
        source = { url, isModel };
        const t0 = performance.now();
        setStatus('');
        showLoader();
        try {
            const side = ParticleSystem.sideFor(config.count * 1000);
            const count = side * side;
            const result = isModel ? await Sources.fromGLB(url, count) : await Sources.fromImage(url, count);
            if (isStale(ticket)) return;
            replaceSource(result);
            trackBlob(url);
            lastStats = result.stats || null;
            autoCalibrate();
            statsEl.textContent = `${particlesOK ? (result.particles.luma.length / 1000).toFixed(0) + 'k pts · ' : ''}${(performance.now() - t0).toFixed(0)} ms · ${tier.name} quality`;
            setStatus('');
            hideLoader();
            startFpsGuard();
            return true;
        } catch (e) {
            console.error(e);
            if (isStale(ticket)) return;
            hideLoader();
            setStatus(`${e.message} Try another file.`);
            return false;
        }
    }

    async function loadLiveOrb() {
        if (!window.ThinkingOrb) {
            setStatus('The live orb is still loading. Try again in a moment.');
            return;
        }
        const ticket = ++loadSeq;
        clearLiveSource();
        source = { url: 'live:orb', isModel: false, live: true };
        const t0 = performance.now();
        setStatus('');
        showLoader();
        try {
            const canvas = document.createElement('canvas');
            const liveOrb = window.ThinkingOrb.mount(canvas, {
                state: 'connecting', size: 360, dark: true, speed: 0.85,
            });
            const side = ParticleSystem.sideFor(config.count * 1000);
            replaceSource(Sources.fromCanvas(canvas, side * side));
            sourceCleanup = () => liveOrb.stop();
            statsEl.textContent = `${particlesOK ? (side * side / 1000).toFixed(0) + 'k pts · ' : ''}${(performance.now() - t0).toFixed(0)} ms · ${tier.name} quality`;
            hideLoader();
            startFpsGuard();
        } catch (e) {
            console.error(e);
            hideLoader();
            setStatus('The live orb could not start. Try reloading the page.');
        }
    }

    async function loadHairlineStudy(name) {
        if (!window.HairlineStudies) {
            setStatus('The isometric studies are still loading. Try again in a moment.');
            return;
        }
        const ticket = ++loadSeq;
        clearLiveSource();
        source = { url: `hairline:${name}`, isModel: false, hairline: name };
        const t0 = performance.now();
        setStatus('');
        showLoader();
        try {
            const side = ParticleSystem.sideFor(config.count * 1000);
            const image = await window.HairlineStudies.createSource(name);
            if (isStale(ticket)) return;
            replaceSource(Sources.fromImageElement(image, side * side));
            statsEl.textContent = `${particlesOK ? (side * side / 1000).toFixed(0) + 'k pts · ' : ''}${(performance.now() - t0).toFixed(0)} ms · ${tier.name} quality`;
            hideLoader();
            startFpsGuard();
        } catch (e) {
            console.error(e);
            if (isStale(ticket)) return;
            hideLoader();
            setStatus(e.message);
        }
    }

    function reloadSource() {
        if (!source) return;
        if (source.live) return loadLiveOrb();
        if (source.hairline) return loadHairlineStudy(source.hairline);
        return load(source.url, source.isModel);
    }

    // Without float render targets the physics can't run, so offer ASCII only.
    function disableParticles() {
        particlesOK = false;
        const btn = document.querySelector('[data-group=render] [data-value=particles]');
        btn.disabled = true;
        btn.title = 'This device cannot run particle physics.';
        if (config.render === 'particles') document.querySelector('[data-group=render] [data-value=ascii]').click();
        setStatus('Particles are unavailable on this device. ASCII mode works normally.');
    }

    // ---------- frame-rate guard ----------
    // Measures a few seconds after each load; if the scene can't hold ~28 FPS,
    // drop one quality tier and reload. Stops once the user sets quality themselves.
    let guard = null;
    function startFpsGuard() {
        if (!userSetQuality && !document.hidden) guard = { start: performance.now() + 1000, frames: 0 };
    }
    function checkFpsGuard(now) {
        if (!guard || now < guard.start) return;
        guard.frames++;
        if (now - guard.start < 3000) return;
        const fps = guard.frames / ((now - guard.start) / 1000);
        guard = null;
        const lower = fps < 28 && !userSetQuality && Device.stepDown(tier);
        if (!lower) return;
        tier = lower;
        config.count = tier.count;
        drift.pin('count'); // the show keeps the guard's lower count after it stops
        config.cell = tier.cell;
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, tier.pixelRatio));
        syncInputs();
        resize();
        applyConfig();
        if (source) reloadSource().then(() => {
            setStatus(`Lowered to ${tier.name} quality to keep things smooth. Raise Count if you want more.`);
        });
    }

    const isModelName = (name) => /\.(glb|gltf)$/i.test(name);

    document.getElementById('file-input').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) load(URL.createObjectURL(file), isModelName(file.name));
    });
    document.querySelectorAll('[data-sample]').forEach((btn) => {
        btn.addEventListener('click', () => {
            if (btn.dataset.heartbeat !== undefined) {
                config.heartbeat = true;
                syncInputs();
                applyConfig();
            }
            load(btn.dataset.sample, isModelName(btn.dataset.sample));
        });
    });
    document.querySelector('[data-orb]').addEventListener('click', loadLiveOrb);

    // ---------- sidebar ----------
    function applyConfig() {
        const u = ascii.material.uniforms;
        ascii.setCellSize(config.cell);
        u.uContrast.value = config.contrast / 100;
        u.uBias.value = config.bias / 100;
        u.uColorMode.value = config.color === 'source' ? 1 : 0;
        u.uEdges.value = config.edges ? 1 : 0;
        u.uInvert.value = config.invert ? 1 : 0;

        const p = particles.material.uniforms;
        p.uSize.value = config.size / 1000;
        p.uGlyphMode.value = config.sprite === 'glyphs' ? 1 : 0;
        const sim = particles.sim;
        sim.uForce = config.force / 100;
        sim.uRadius = config.radius / 100;
        sim.uStiffness = config.spring;
        sim.uMotion = { still: 0, drift: 1, vortex: 2 }[config.motion];
        controls.autoRotate = config.orbit && !isFlat; // flat images swing instead (see swing())

        document.querySelectorAll('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== config.render; });
        // The character set only matters when characters are on screen.
        document.getElementById('charset-section').hidden = config.render === 'particles' && config.sprite === 'dots';
        document.querySelectorAll('[data-out]').forEach((el) => {
            const k = el.dataset.out;
            el.textContent = k === 'contrast' ? (config[k] / 100).toFixed(1) : config[k];
        });
    }

    document.querySelectorAll('[data-group]').forEach((group) => {
        group.querySelectorAll('.mode-btn').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                group.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b === btn));
                config[group.dataset.group] = btn.dataset.value;
                if (e.isTrusted) drift.pin(group.dataset.group); // a real click during the show: keep it
                userTouched(group.dataset.group);
                if (group.dataset.group === 'glyphs') rebuildAtlas();
                applyConfig();
            });
        });
    });

    const SLIDERS = ['cell', 'contrast', 'size', 'force', 'radius', 'spring', 'count', 'bpm'];
    SLIDERS.forEach((id) => {
        const el = document.getElementById(id);
        el.addEventListener('input', () => {
            config[id] = Number(el.value);
            drift.pin(id);
            userTouched(id);
            if (id === 'contrast') config.bias = 0; // hand-set contrast: drop Auto's brightness shift
            paintFill(el);
            if (id === 'count' || id === 'cell') userSetQuality = true;
            applyConfig();
        });
    });
    // Sliders start at the device-chosen values, not the HTML defaults.
    function syncInputs() {
        SLIDERS.forEach((id) => { const el = document.getElementById(id); el.value = config[id]; paintFill(el); });
        // Option groups and switches too, so a restored session shows its real state.
        document.querySelectorAll('[data-group]').forEach((g) => {
            g.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.value === config[g.dataset.group]));
        });
        ['auto', 'edges', 'invert', 'orbit', 'trails', 'heartbeat'].forEach((id) => {
            const el = document.getElementById(id);
            if (el.checked !== config[id]) { el.checked = config[id]; el.dispatchEvent(new Event('change')); }
        });
    }
    // Lights the rail from the start up to the asterisk.
    function paintFill(el) {
        el.style.setProperty('--fill', `${((el.value - el.min) / (el.max - el.min)) * 100}%`);
    }
    // Resampling is the slow part, so only do it once the slider is released.
    document.getElementById('count').addEventListener('change', () => reloadSource());

    ['edges', 'invert', 'orbit', 'trails', 'heartbeat'].forEach((id) => {
        const el = document.getElementById(id);
        el.addEventListener('change', () => { config[id] = el.checked; applyConfig(); });
    });
    // Both the user's own toggles and programmatic syncs dispatch 'change'; only real clicks count as manual.
    ['edges', 'invert'].forEach((id) => document.getElementById(id).addEventListener('click', () => userTouched(id)));
    document.getElementById('auto').addEventListener('change', (e) => {
        config.auto = e.target.checked;
        manual.clear();
        autoCalibrate();
    });

    // A flat image only reads from the front, so its orbit is kept within ±65° of head-on.
    // Models can be orbited all the way round.
    // A flat image only reads from the front, so its orbit is locked to ±90°:
    // edge-on at the limit, never round the back. (The plane is double-sided,
    // so anything that does get past shows the image mirrored, never black.)
    // Models can be orbited all the way round.
    const FLAT_RANGE = THREE.MathUtils.degToRad(90);
    let isFlat = false;
    function limitOrbit(flat) {
        isFlat = flat;
        const range = flat ? FLAT_RANGE : Infinity;
        controls.minAzimuthAngle = -range;
        controls.maxAzimuthAngle = range;
        controls.minPolarAngle = flat ? Math.PI / 2 - FLAT_RANGE : 0;
        controls.maxPolarAngle = flat ? Math.PI / 2 + FLAT_RANGE : Math.PI;
        applyConfig();
    }

    // Auto-orbit on a flat image swings like a pendulum between the two limits
    // instead of stalling at one; a sine eases it at both ends. It picks up from
    // wherever the camera is, and pauses while the user is dragging.
    let swingPhase = null;
    let userOrbiting = false;
    controls.addEventListener('start', () => { userOrbiting = true; });
    controls.addEventListener('end', () => { userOrbiting = false; swingPhase = null; });
    const swingSpherical = new THREE.Spherical();
    const swingOffset = new THREE.Vector3();
    function swing(dt) {
        if (!(config.orbit && isFlat) || userOrbiting) { if (!config.orbit) swingPhase = null; return; }
        const amp = FLAT_RANGE * 0.96; // stop just short of perfectly edge-on, where the image vanishes
        swingOffset.copy(camera.position).sub(controls.target);
        swingSpherical.setFromVector3(swingOffset);
        if (swingPhase === null) swingPhase = Math.asin(THREE.MathUtils.clamp(swingSpherical.theta / amp, -1, 1));
        swingPhase += dt * 0.45; // about 14 s per full swing
        swingSpherical.theta = amp * Math.sin(swingPhase);
        swingOffset.setFromSpherical(swingSpherical);
        camera.position.copy(controls.target).add(swingOffset);
    }

    // Reset is always reachable: the floating button, the sidebar button,
    // double-click / double-tap on the scene, and the R key.
    const resetView = () => controls.reset();
    document.getElementById('reset-view').addEventListener('click', resetView);
    document.getElementById('reset-fab').addEventListener('click', resetView);
    renderer.domElement.addEventListener('dblclick', resetView);
    window.addEventListener('keydown', (e) => {
        if ((e.key === 'r' || e.key === 'R') && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) resetView();
    });
    const sidebar = document.getElementById('sidebar');
    const toggleBtn = document.getElementById('sidebar-toggle');
    toggleBtn.setAttribute('aria-expanded', 'true');
    function setCollapsed(collapsed) {
        sidebar.classList.toggle('collapsed', collapsed);
        // The button comes before the sidebar in the DOM, so CSS can't see the state; mark the body.
        document.body.classList.toggle('sidebar-collapsed', collapsed);
        toggleBtn.setAttribute('aria-expanded', String(!collapsed));
    }
    toggleBtn.addEventListener('click', () => setCollapsed(!sidebar.classList.contains('collapsed')));
    // Phones open on the artwork; the controls are one tap away.
    // Phones in either orientation: narrow (portrait) or short (landscape).
    const isPhone = () => matchMedia('(max-width: 600px), (max-height: 520px)').matches;
    if (isPhone()) setCollapsed(true);
    // On a phone, a tap on the artwork closes the controls. A drag (orbiting)
    // does not. Reopening shows the sheet exactly as it was left: same scroll
    // position, same settings, because closing only slides it away.
    let tapStart = null;
    renderer.domElement.addEventListener('pointerdown', (e) => { tapStart = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    renderer.domElement.addEventListener('pointerup', (e) => {
        if (!tapStart || !isPhone() || sidebar.classList.contains('collapsed')) return;
        const moved = Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y);
        if (moved < 8 && performance.now() - tapStart.t < 350) setCollapsed(true);
        tapStart = null;
    });

    // ---------- cursor ----------
    const pointer = new THREE.Vector2();
    let pointerActive = false;
    let lastMove = 0;
    const raycaster = new THREE.Raycaster();
    const cursorPlane = new THREE.Plane();
    const cursorHit = new THREE.Vector3();

    renderer.domElement.addEventListener('pointermove', (e) => {
        pointer.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
        pointerActive = true;
        lastMove = performance.now();
    });
    renderer.domElement.addEventListener('pointerleave', () => { pointerActive = false; });

    const prevCursor = new THREE.Vector3();
    function updateCursor(dt) {
        const u = particles.sim;
        // The cursor acts on a plane through the orbit target that faces the camera.
        const normal = camera.getWorldDirection(new THREE.Vector3()).negate();
        cursorPlane.setFromNormalAndCoplanarPoint(normal, controls.target);
        raycaster.setFromCamera(pointer, camera);
        if (raycaster.ray.intersectPlane(cursorPlane, cursorHit)) {
            // Physics positions stay unscaled; map the pointer back into that space.
            cursorHit.divideScalar(particles.points.scale.x);
            prevCursor.copy(u.uCursor);
            u.uCursor.lerp(cursorHit, 1 - Math.exp(-dt * 18));
            // Cursor velocity lets a quick swipe drag particles along with it.
            const vel = u.uCursor.clone().sub(prevCursor).divideScalar(Math.max(dt, 1e-3));
            u.uCursorVel.lerp(vel.clampLength(0, 8), 0.5);
        }
        // Force eases in while the cursor moves and settles back when it rests.
        const awake = pointerActive && performance.now() - lastMove < 900;
        u.uCursorPower += ((awake ? 1 : 0) - u.uCursorPower) * (1 - Math.exp(-dt * (awake ? 10 : 2.5)));
    }

    // ---------- living drift (engine/drift.js) ----------
    // While the show runs, the look eases between random settings; stopping restores the user's own.
    const driftMono = new URLSearchParams(location.search).get('colour') === 'mono';
    const drift = Drift.create({
        config,
        limits: () => ({ cellMin: tier.cell, particlesOK }),
        reduced: () => reducedMotion.matches,
        // Max particles the tier allows, once per show: the next image load (every change) picks it up, no extra rebuild.
        // Colour stays on (the artist's colours, see Drift.COLOUR); &colour=mono opts back into grey drift.
        startValues: () => ({ count: tier.count, ...(driftMono ? {} : Drift.COLOUR.start) }),
        choices: () => (driftMono ? {} : Drift.COLOUR.choices),
        apply: (keys) => {
            if (keys.includes('glyphs')) rebuildAtlas();
            if (keys.includes('render') && !particlesOK) config.render = 'ascii';
            const spring = particles.sim.uStiffness; // keep the gallery's soft re-form spring
            applyConfig();
            particles.sim.uStiffness = spring;
            if (keys.some((k) => k !== 'cell' && k !== 'contrast' && k !== 'size')) syncInputs();
        },
    });
    const driftOff = new URLSearchParams(location.search).get('drift') === '0';
    let driftCheck = 0;
    function driftTick(now) {
        if (now - driftCheck > 500) { // the show is the gallery link or the ▶ Show button (window.Show)
            driftCheck = now;
            const on = !driftOff && !!(window.Show && window.Show.active);
            if (on && !drift.active) drift.start(now);
            else if (!on && drift.active) drift.stop();
        }
        drift.tick(now);
    }

    // ---------- frame loop ----------
    function resize() {
        const w = window.innerWidth, h = window.innerHeight;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        ascii.setSize(w, h);
        ascii.setCellSize(config.cell);
        const dbH = h * renderer.getPixelRatio();
        particles.material.uniforms.uProjScale.value = dbH / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    }
    window.addEventListener('resize', resize);

    let last = performance.now(), frames = 0, fpsTime = last;
    const fpsEl = document.getElementById('fps-counter');

    function frame(now) {
        requestAnimationFrame(frame);
        const dt = Math.min(0.25, (now - last) / 1000);
        last = now;
        if (++frames, now - fpsTime > 1000) { fpsEl.textContent = `${frames} FPS`; frames = 0; fpsTime = now; }

        checkFpsGuard(now);
        driftTick(now);
        swing(dt);
        tourTick(dt, now);
        controls.update();
        if (!document.hidden) heartbeatTime += dt;
        const pulse = Heartbeat.scaleAt(heartbeatTime, config.bpm, config.heartbeat, reducedMotion.matches);
        if (sourceObject) sourceObject.scale.copy(sourceScale).multiplyScalar(pulse);
        sourceTick?.();
        particles.points.scale.setScalar(pulse);
        updateCursor(dt);

        const wantAscii = config.render === 'ascii';
        asciiOpacity += ((wantAscii ? 1 : 0) - asciiOpacity) * (1 - Math.exp(-dt * 5));
        particleOpacity += ((wantAscii ? 0 : 1) - particleOpacity) * (1 - Math.exp(-dt * (wantAscii ? 2.5 : 4)));
        const morphScatter = morphs.update(now); // gallery show: breathe + varied transitions (engine/morphs.js)
        particles.sim.uScatter = wantAscii ? 1 : morphScatter;
        // ponytail: physics pauses once particles are hidden; resumes from the scatter shell.
        if (particleOpacity > 0.01) particles.step(dt, now / 1000);
        particles.material.uniforms.uOpacity.value = particleOpacity * morphs.opacity;
        ascii.material.uniforms.uOpacity.value = asciiOpacity;

        renderer.setRenderTarget(null);
        const trails = config.trails && asciiOpacity < 0.01 && !debug.raw;
        if (trails) renderer.render(fadeScene, fadeCamera);
        else { renderer.setClearColor(BG, 1); renderer.clear(); }
        if (debug.raw) { renderer.render(sourceScene, camera); return; } // inspect the source before ASCII conversion
        if (asciiOpacity > 0.01) ascii.render(sourceScene, camera);
        if (particleOpacity > 0.01) renderer.render(particleScene, camera);
    }

    if (!particlesOK) disableParticles();
    console.info(`PointGen: ${tier.name} quality`, device.reasons.length ? `(${device.reasons.join(', ')})` : '');
    new MorphMenu(document.getElementById('source-menu'));
    document.querySelectorAll('[data-hairline]').forEach((button) => {
        button.addEventListener('click', () => {
            loadHairlineStudy(button.dataset.hairline);
        });
    });
    // The upload row is a <label for>; give it the keyboard activation a button would have.
    document.querySelector('label.morph-item[for="file-input"]').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); document.getElementById('file-input').click(); }
    });
    // Sidebar switches use the Liquid toggle; the checkboxes stay as the source of truth.
    ['edges', 'invert', 'trails', 'orbit', 'heartbeat'].forEach((id) => LiquidToggle.enhance(document.getElementById(id)));
    rebuildAtlas();
    syncInputs();
    applyConfig();
    resize();
    // Fonts change glyph shapes, so remeasure the ramp once the web font arrives.
    if (document.fonts) document.fonts.load('48px "JetBrains Mono"').then(rebuildAtlas, () => {});
    if (!keepFrames) document.getElementById('trails').closest('.toggle-section').hidden = true;

    const glLost = document.getElementById('gl-lost');
    let lost = false;
    function restart() {
        try {
            // Uploaded files live at blob: URLs that die with the page; samples can be reloaded.
            const keepSource = source && !source.url.startsWith('blob:') ? source : null;
            sessionStorage.setItem(SAVE_KEY, JSON.stringify({ config: drift.saved(), source: keepSource }));
        } catch (_) { /* reload anyway */ }
        location.reload();
    }
    renderer.domElement.addEventListener('webglcontextlost', (e) => {
        e.preventDefault(); // tells the browser we want the context back
        lost = true;
        glLost.hidden = false;
        // If the browser does not hand it back soon, reload ourselves.
        setTimeout(() => { if (lost && !document.hidden) restart(); }, 2500);
    });
    renderer.domElement.addEventListener('webglcontextrestored', restart);
    document.addEventListener('visibilitychange', () => { if (lost && !document.hidden) restart(); });

    // The bust GLB is 28.7 MB; phones and mid/low devices start on the 0.6 MB image instead.
    const firstSource = keepFrames ? { url: 'images/3d_outline.glb', isModel: true } : { url: 'images/roman_bust.png', isModel: false };
    // ?image=images/<file> opens straight on one of this site's own images (a shareable link, e.g. for an event).
    // Only paths inside images/ are accepted, so the link can't point the page at another site.
    const linked = new URLSearchParams(location.search).get('image');
    const linkedSource = linked && /^images\/[\w.\-]+\.(png|jpe?g|webp|glb|gltf)$/i.test(linked) ? { url: linked, isModel: isModelName(linked) } : null;
    const start = linkedSource || (saved && saved.source ? saved.source : firstSource);
    // Show morphs; idle (scatter 0) unless the gallery show starts them. window.Show.active === false pauses them.
    const morphs = Morphs.create({ sim: particles.sim, reducedMotion: () => reducedMotion.matches,
        isActive: () => config.render === 'particles' && !(window.Show && window.Show.active === false) });

    // ---------- film tour ----------
    // Gallery shows get a slow looping camera (engine/tour.js): wide, push in to a detail, pan, pull out,
    // with a soft orbit. &tour=0 turns it off. User input pauses it for 20 s.
    const tourBase = new THREE.Vector3(), tourTarget = new THREE.Vector3(), tourSph = new THREE.Spherical();
    const tourPos = new THREE.Vector3(), tourFromPos = new THREE.Vector3(), tourFromTarget = new THREE.Vector3();
    let tourLastInput = -1e9, tourBlend = 1, tourWasPaused = true;
    ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((ev) => {
        window.addEventListener(ev, () => { tourLastInput = performance.now(); }, { passive: true, capture: true });
    });
    // The user can orbit, zoom and pan while the film plays. The film keeps its own motion; what the user
    // does is kept as an offset on top of it (engine/tour.js captureUser), and that offset eases back to the
    // film 6 s after the last input (reclaim). Remote/arrow input ('remote-interact') counts as input too.
    const tourHandOver = () => { tourLastInput = performance.now(); };
    window.addEventListener('remote-interact', tourHandOver);
    document.addEventListener('remote-interact', tourHandOver);
    controls.addEventListener('start', tourHandOver);
    controls.addEventListener('end', tourHandOver);
    let tourUser = Tour.newOffset(), tourWrote = null; // tourWrote: the spherical pose the film wrote last frame
    const tourTmp = new THREE.Vector3(), tourSph3 = new THREE.Spherical();
    function tourPoseOf(pos, target) { // camera pose about its target, the form captureUser compares
        tourSph3.setFromVector3(tourTmp.copy(pos).sub(target));
        return { theta: tourSph3.theta, phi: tourSph3.phi, radius: tourSph3.radius, target: [target.x, target.y, target.z] };
    }
    // Start/stop from anywhere (a show button, the tour button, the T key, the Source menu):
    //   PointGen.tour.start() / .stop() / .toggle() / .active, and .showChanged(true|false) when a Show starts or stops.
    // The choice made with the button is remembered (localStorage). With a Show running, the tour joins it
    // unless it was switched off by hand.
    const TOUR_KEY = 'pointgen.tour';
    const tourPref = () => { try { return localStorage.getItem(TOUR_KEY); } catch (_) { return null; } }; // '1' | '0' | null
    const saveTourPref = (v) => { try { localStorage.setItem(TOUR_KEY, v); } catch (_) { /* storage blocked */ } };
    let tourLoop = 40, tourWithShow = false;
    const tourFab = document.getElementById('tour-fab'), tourMenu = document.querySelector('#tour-menu span');
    function syncTourUI() {
        const on = !!tour;
        tourFab.textContent = on ? '■ Stop tour' : '🎬 Tour';
        tourFab.setAttribute('aria-pressed', String(on));
        if (tourMenu) tourMenu.textContent = on ? 'Stop film tour' : 'Film tour';
    }
    // Full screen plus keep-awake, so a TV does not sleep or show the browser's chrome during a tour.
    const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
    function enterFullscreen() { // must run inside a click or key handler
        const el = document.documentElement, f = el.requestFullscreen || el.webkitRequestFullscreen;
        if (!f) return;
        try { const r = f.call(el); if (r && r.catch) r.catch(() => {}); } catch (_) { /* refused */ }
    }
    function exitFullscreen() {
        const f = document.exitFullscreen || document.webkitExitFullscreen;
        if (!fsElement() || !f) return;
        try { const r = f.call(document); if (r && r.catch) r.catch(() => {}); } catch (_) { /* ignore */ }
    }
    // Wake Lock where the browser has it; elsewhere (TVs, older browsers) a tiny muted looping video,
    // which keeps the screen on the way a playing video does. Runs while the tour or a Show runs.
    const awakeUsers = new Set();
    let awakeVideo = null;
    function updateAwake() {
        if (awakeUsers.size) {
            setTimeout(keepAwake, 0); // deferred: the wake-lock state is declared further down
            if (!awakeVideo) {
                awakeVideo = document.createElement('video');
                awakeVideo.muted = true; awakeVideo.loop = true; awakeVideo.playsInline = true; awakeVideo.setAttribute('playsinline', '');
                awakeVideo.setAttribute('aria-hidden', 'true');
                awakeVideo.style.cssText = 'position:fixed;width:2px;height:2px;left:0;top:0;opacity:0.01;pointer-events:none;';
                awakeVideo.innerHTML = '<source src="media/keepawake.webm" type="video/webm"><source src="media/keepawake.mp4" type="video/mp4">';
                document.body.appendChild(awakeVideo);
            }
            const r = awakeVideo.play(); if (r && r.catch) r.catch(() => {}); // blocked until a gesture; retried on the next start
        } else if (awakeVideo) awakeVideo.pause();
    }
    // In full screen the controls fade away and come back for 3 s on a mouse move, tap or key.
    let chromeTimer = 0;
    function revealChrome() {
        if (!fsElement()) return;
        document.body.classList.add('fs-show');
        clearTimeout(chromeTimer);
        chromeTimer = setTimeout(() => document.body.classList.remove('fs-show'), 3000);
    }
    function onFullscreenChange() {
        document.body.classList.toggle('fs', !!fsElement());
        document.getElementById('fs-exit').hidden = !fsElement();
        document.body.classList.remove('fs-show');
        if (fsElement()) { setTimeout(keepAwake, 0); revealChrome(); } // the lock is dropped on some mode changes: take it again
    }
    ['fullscreenchange', 'webkitfullscreenchange'].forEach((ev) => document.addEventListener(ev, onFullscreenChange));
    ['pointermove', 'pointerdown', 'touchstart', 'keydown'].forEach((ev) => window.addEventListener(ev, revealChrome, { passive: true }));
    document.getElementById('fs-exit').addEventListener('click', exitFullscreen);
    // Esc is handled by the browser. Backspace and TV remote Back keys (LG webOS 461, Samsung Tizen 10009,
    // 'GoBack'/'BrowserBack') also leave full screen; the show and tour keep running.
    window.addEventListener('keydown', (e) => {
        const back = e.key === 'Backspace' || e.key === 'GoBack' || e.key === 'BrowserBack' || e.keyCode === 461 || e.keyCode === 10009;
        if (back && fsElement() && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); exitFullscreen(); }
    });
    document.getElementById('fs-fab').addEventListener('click', () => (fsElement() ? exitFullscreen() : enterFullscreen()));

    const tourControl = {
        start(loop = tourLoop) { tour = Tour.create({ reduced: reducedMotion.matches, loop }); tourWasPaused = true; tourLastInput = -1e9; if (sourceObject) tour.setImage(lastDetails); awakeUsers.add('tour'); setTimeout(updateAwake, 0); syncTourUI(); },
        stop() { tour = null; controls.autoRotate = config.orbit && !isFlat; awakeUsers.delete('tour'); updateAwake(); syncTourUI(); },
        toggle() {
            if (tour) { tourControl.stop(); exitFullscreen(); } else { enterFullscreen(); tourControl.start(); } // the click/key is the gesture full screen needs
            saveTourPref(tour ? '1' : '0'); },
        showChanged(active) {
            if (active) awakeUsers.add('show'); else awakeUsers.delete('show');
            updateAwake();
            if (active && !tour && tourPref() !== '0') { tourWithShow = true; tourControl.start(); }
            else if (!active && tourWithShow) { tourWithShow = false; tourControl.stop(); }
        },
        get active() { return !!tour; },
    };
    tourFab.addEventListener('click', tourControl.toggle);
    document.getElementById('tour-menu').addEventListener('click', tourControl.toggle);
    window.addEventListener('keydown', (e) => {
        if ((e.key === 't' || e.key === 'T') && !e.ctrlKey && !e.metaKey && !e.altKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) tourControl.toggle();
    });

    function tourTick(dt, now) {
        if (!tour || !sourceObject) return;
        if (tourWasPaused) { // (re)start: ease from wherever the camera is now, with no offset yet
            tourWasPaused = false; tourBlend = 0;
            controls.autoRotate = false; // the film orbits by itself; OrbitControls' spin would read as the user's
            tourFromPos.copy(camera.position); tourFromTarget.copy(controls.target);
            tourBase.set(0, 0.2, 3.6);
            tourUser = Tour.newOffset(); tourWrote = null;
        }
        // 1. What the user did since the last frame (OrbitControls moved the camera) joins their offset.
        //    Not during the start-up blend: that motion is the film's, not the user's.
        if (tourWrote && tourBlend >= 1) Tour.captureUser(tourUser, tourWrote, tourPoseOf(camera.position, controls.target));
        // 2. The film's pose, plus the user's offset (which eases back to the film after 6 s idle).
        const pose = tour.update(dt);
        tourTarget.set(pose.pan[0], pose.pan[1], 0);
        tourSph.setFromVector3(tourBase);
        tourSph.theta += pose.azimuth;
        tourSph.phi = THREE.MathUtils.clamp(tourSph.phi - pose.elevation, 0.2, Math.PI - 0.2);
        tourSph.radius *= pose.dolly;
        Tour.reclaim(tourUser, dt, now - tourLastInput);
        tourSph.theta += tourUser.theta;
        tourSph.phi = THREE.MathUtils.clamp(tourSph.phi + tourUser.phi, 0.05, Math.PI - 0.05);
        tourSph.radius *= tourUser.radius;
        tourTarget.add(tourTmp.set(tourUser.target[0], tourUser.target[1], tourUser.target[2]));
        tourPos.setFromSpherical(tourSph).add(tourTarget);
        if (tourBlend < 1) {
            tourBlend = Math.min(1, tourBlend + dt / 2.5);
            const k = Tour.ease(tourBlend);
            tourPos.lerpVectors(tourFromPos, tourPos, k);
            tourTarget.lerpVectors(tourFromTarget, tourTarget, k);
        }
        camera.position.copy(tourPos);
        controls.target.copy(tourTarget);
        tourWrote = tourPoseOf(camera.position, controls.target); // what we wrote, so next frame sees only the user's change
    }
    const firstLoad = load(start.url, start.isModel);
    // The show (engine/gallery.js): cycles gallery/gallery.json with lots of morph. Started by the Show button, the
    // Source menu item, a saved "on" choice, or ?gallery=1[&every=SECONDS][&morph=0]; stopped by the same button.
    const qs = new URLSearchParams(location.search);
    const SHOW_KEY = 'asciigen-show';
    const everyS = qs.get('every') ? Gallery.parseEvery(qs.get('every')) : 40; // one full film-tour loop: each painting ends on the wide shot
    const showBtns = document.querySelectorAll('[data-show]');
    let showRun = null, showPrevRender = null, showSwitched = false;
    const saveShow = (on) => { try { localStorage.setItem(SHOW_KEY, on ? '1' : '0'); } catch (_) { /* private mode */ } };
    const pickRender = (v) => { const b = document.querySelector(`[data-group=render] [data-value=${v}]`); if (b && !b.disabled && config.render !== v) b.click(); };
    const caption = qs.get('captions') === '0' ? null : Caption.create({ el: document.getElementById('caption') }); // ?captions=0 turns the labels off
    function startShow() {
        if (showRun) return;
        const morphy = qs.get('morph') !== '0' && particlesOK;
        showPrevRender = config.render; showSwitched = false;
        const soften = () => { particles.sim.uStiffness = 6; }; // soft spring: slow, flowing re-form (applyConfig and every load reset it)
        if (morphy) {
            soften();
            firstLoad.then(() => { if (showRun && config.render !== 'particles') { pickRender('particles'); showSwitched = true; soften(); } });
            morphs.start();
            window.ShowMorphs = morphs;
        }
        showRun = Gallery.start({ every: everyS, first: qs.get('start'), holder: document.getElementById('canvas-holder'), dip: () => config.render === 'ascii', isHidden: () => document.hidden,
            onShow: (item) => caption && caption.show(item),
            load: async (src) => {
                await firstLoad;
                if (!showRun) return false; // stopped while waiting
                tour?.returnToWide(1.0); // back to the wide shot just before the burst
                drift.cut(); // the fade / morph of the image change hides the switch
                if (!(morphy && config.render === 'particles')) return load(src, false);
                await morphs.begin();
                try {
                    if (!showRun) return false;
                    const ok = await load(src, false);
                    if (showRun) soften();
                    return ok;
                } finally { morphs.release(); }
            } });
        syncShowUI();
        window.dispatchEvent(new CustomEvent('show-change', { detail: { active: true } }));
    }
    function stopShow() {
        if (!showRun) return;
        showRun.stop(); showRun = null;
        if (caption) caption.hide();
        morphs.stop();
        drift.stop(); // restores its own snapshot first, so the render mode below is the last word
        particles.sim.uStiffness = config.spring; // back to the user's spring (14 by default)
        if (showSwitched && showPrevRender) pickRender(showPrevRender); // and the user's render mode, if the show changed it
        showSwitched = false;
        document.getElementById('canvas-holder').style.opacity = '1';
        syncShowUI();
        window.dispatchEvent(new CustomEvent('show-change', { detail: { active: false } }));
    }
    function syncShowUI() {
        showBtns.forEach((b) => {
            b.setAttribute('aria-pressed', showRun ? 'true' : 'false');
            const t = b.querySelector('[data-show-label]') || b;
            t.textContent = showRun ? '■ Stop show' : '▶ Show';
        });
    }
    function toggleShow() { const on = !showRun; if (on) startShow(); else stopShow(); saveShow(on); }
    showBtns.forEach((b) => b.addEventListener('click', toggleShow)); // a <button>: Space and Enter click it
    Remote.init({ controls, camera, canvas: renderer.domElement }); // TV remote / arrow keys (engine/remote.js)
    window.Show = { start: () => { startShow(); saveShow(true); }, stop: () => { stopShow(); saveShow(false); }, get active() { return !!showRun; } };
    let wantShow = false;
    try { wantShow = localStorage.getItem(SHOW_KEY) === '1'; } catch (_) { /* no storage */ }
    if (!linkedSource && (qs.get('gallery') === '1' || wantShow)) startShow();
    // The tour joins the show (unless switched off by hand or &tour=0), and a saved 'on' choice restores it.
    function tourWithShowChange(active) {
        if (active) tourLoop = Math.min(40, Math.max(12, everyS - 3));
        if (new URLSearchParams(location.search).get('tour') === '0') return;
        tourControl.showChanged(active);
    }
    window.addEventListener('show-change', (e) => tourWithShowChange(!!(e.detail && e.detail.active)));
    if (showRun) tourWithShowChange(true); // the show may already have started above, before this listener existed
    if (!tour && tourPref() === '1') tourControl.start(); // remembered choice
    syncTourUI();

    // First tap: browsers allow full screen, the keep-awake video and (on some TVs) the wake lock only after
    // a tap or key. For ?gallery=1 shows (not &fs=0) one big prompt takes that gesture, then starts the show,
    // the tour and full screen together. Skipped if the page is already full screen.
    const firstTap = document.getElementById('first-tap');
    function dismissFirstTap() { firstTap.hidden = true; }
    if (qs.get('gallery') === '1' && !linkedSource && qs.get('fs') !== '0' && !fsElement()) {
        firstTap.hidden = false;
        firstTap.focus({ preventScroll: true });
        firstTap.addEventListener('click', () => {
            enterFullscreen(); // inside the click: this is the gesture
            dismissFirstTap();
            if (!showRun) startShow();
            if (!tour && qs.get('tour') !== '0' && tourPref() !== '0') tourControl.start();
            awakeUsers.add('show'); updateAwake();
        });
        ['fullscreenchange', 'webkitfullscreenchange'].forEach((ev) => document.addEventListener(ev, () => { if (fsElement()) dismissFirstTap(); }));
    }
    requestAnimationFrame(frame);

    // Keep the screen awake while the page is showing (a TV or phone on display, like a video does).
    // The browser drops the lock when the tab is hidden, so take it again when it comes back.
    let wakeLock = null;
    async function keepAwake() {
        if (!('wakeLock' in navigator) || document.hidden || wakeLock) return;
        try {
            wakeLock = await navigator.wakeLock.request('screen');
            wakeLock.addEventListener('release', () => { wakeLock = null; });
        } catch (e) { /* not allowed yet (needs a user gesture on some browsers); retried on the next tap */ }
    }
    keepAwake();
    document.addEventListener('visibilitychange', keepAwake);
    ['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, keepAwake, { passive: true }));

    window.PointGen = { tour: tourControl, config, load, renderer, camera, debug, particles, device, drift, show: window.Show, get source() { return source; }, get sourceObject() { return sourceObject; } }; // console access while developing
})();

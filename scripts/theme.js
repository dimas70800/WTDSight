(function () {
    'use strict';

    const CELL = 4;
    const BASE_FLAKES_720P = 650;
    const MAX_TOTAL_PARTICLES = 1600;
    const GRAVITY_SNOWBALL = 1100;
    const SHATTER_HARD_SPEED = 460;
    const SHATTER_SNOW_SPEED = 620;
    const SNOWBALL_PAIR_SHATTER = 420;
    const SNOWBALL_MIN_RADIUS = 7;
    const SNOWBALL_MAX_RADIUS = 21;
    const SNOWBALL_ROLL_MAX_RADIUS = 28;
    const SNOWBALL_MAX_THROW_SPEED = 1400;
    const SNOWBALL_MAX_COUNT = 28;
    const WIND_FORCE_PX = 235;

    const WIND_COLS = 13;
    const WIND_ROWS = 7;
    const ARROW_GLYPHS = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'];

    let backCanvas = null, backCtx = null;
    let frontCanvas = null, frontCtx = null;
    let frontHasContent = false;
    let viewW = window.innerWidth, viewH = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    let rafId = null, lastTime = 0, frameCount = 0;
    let initialized = false, snowEnabled = false, settingsPanelOpen = false;
    let gustTimer = 0, gustDirX = 1, clearPauseTimer = 0;
    let spawnAccumulator = 0;
    let nextSnowSurfaceUid = 1;

    let randomPhase = Math.random() * 100;
    let randomAngle = Math.random() * Math.PI * 2;
    let randomStrength = 0.4;
    let randomTargetAngle = randomAngle;
    let randomTargetStrength = 0.5;
    let randomSwitchTimer = 4.0;

    let state = {
        mode: 'standard',
        overrideWinterId: null,
        manualOutOfSeason: false,
        intensity: 50,
        opacity: 100,
        windX: 0,
        windY: 0,
        windRandom: false,
        melt: true,
        bottomDrift: true
    };

    let effWindX = 0, effWindY = 0;
    let spriteLightTheme = null, spriteDarkTheme = null;
    let currentLightSurface = false, lastThemeCheck = 0;

    const particles = [];
    const snowballs = [];
    let moldingBall = null, moldingSourceSurf = null, moldingIsRegrab = false;
    const pointerSamples = [];
    let prevPointerX = null, prevPointerY = null, prevPointerT = 0;
    let prevWinX = window.screenX || 0, prevWinY = window.screenY || 0;

    const surfaces = new Map();
    let surfaceOrder = [];
    let lastSurfaceSync = 0, surfacesDirty = true;
    let panelAnimatingUntil = 0;
    let isDraggingUI = false, modalOpen = false, sidePanelRect = null;

    let lastCamSig = '';
    const GRID_CELL = 96;
    let cachedObjSig = '';
    let cachedSegments = [], cachedQuads = [], cachedCircles = [];
    let segGrid = null, quadGrid = null, cirGrid = null;

    let windPadEl = null, windPadCanvas = null, windPadCtx = null;
    let windPadDragging = false, lastWindUiDraw = 0;

    function getWinterSeasonId(date) {
        const m = date.getMonth(), y = date.getFullYear();
        if (m === 11) return 'winter-' + y;
        if (m === 0 || m === 1) return 'winter-' + (y - 1);
        return null;
    }

    function resolveInitialMode(saved) {
        const winterId = getWinterSeasonId(new Date());
        if (winterId !== null) {
            return (saved && saved.overrideWinterId === winterId)
                ? (saved.mode === 'newyear' ? 'newyear' : 'standard')
                : 'newyear';
        }
        return (saved && saved.manualOutOfSeason && saved.mode === 'newyear') ? 'newyear' : 'standard';
    }

    function clamp(v, min, max) { return v < min ? min : (v > max ? max : v); }
    function getLangObj() { return (typeof lang !== 'undefined' && lang) ? lang : null; }

    function hashString(str) {
        let h = 2166136261;
        for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0) / 4294967295;
    }

    function getTargetAmbientFlakes() {
        const areaScale = clamp((viewW * viewH) / (1280 * 720), 0.75, 2.1);
        return Math.round(BASE_FLAKES_720P * areaScale * clamp(state.intensity / 100, 0.1, 1));
    }

    function getCameraSignature() {
        if (typeof screenPos === 'undefined' || typeof screenZoom === 'undefined') return '';
        const rot = (typeof globalVisualRotation === 'number') ? globalVisualRotation : 0;
        return `${screenPos.x}|${screenPos.y}|${screenZoom}|${rot}`;
    }

    function wakeAllSnowballsOnCanvas() {
        for (let i = 0; i < snowballs.length; i++) {
            const sb = snowballs[i];
            if (sb.asleep && !sb.restingOnId) {
                sb.asleep = false;
            }
        }
    }

    function isLightCanvasBackground() {
        const now = performance.now();
        if (now - lastThemeCheck < 350) return currentLightSurface;
        lastThemeCheck = now;
        let color = (typeof ctxBgColor === 'string' && ctxBgColor) ? ctxBgColor : '';
        if (!color) {
            const inp = document.getElementById('canvasBgColor');
            if (inp && inp.value) color = inp.value;
        }
        if (color && color[0] === '#' && (color.length === 7 || color.length === 4)) {
            const r = parseInt(color.length === 7 ? color.slice(1, 3) : color[1] + color[1], 16);
            const g = parseInt(color.length === 7 ? color.slice(3, 5) : color[2] + color[2], 16);
            const b = parseInt(color.length === 7 ? color.slice(5, 7) : color[3] + color[3], 16);
            currentLightSurface = (0.2126 * r + 0.7152 * g + 0.0722 * b) > 145;
        } else {
            currentLightSurface = document.body.getAttribute('data-theme') === 'light';
        }
        return currentLightSurface;
    }

    function createSprites() {
        const size = 24, half = size / 2;

        spriteDarkTheme = document.createElement('canvas');
        spriteDarkTheme.width = size; spriteDarkTheme.height = size;
        const c1 = spriteDarkTheme.getContext('2d');
        const g1 = c1.createRadialGradient(half, half, 0, half, half, half);
        g1.addColorStop(0, 'rgba(255,255,255,1)');
        g1.addColorStop(0.55, 'rgba(248,252,255,0.96)');
        g1.addColorStop(0.84, 'rgba(225,238,255,0.28)');
        g1.addColorStop(1, 'rgba(225,238,255,0)');
        c1.fillStyle = g1; c1.fillRect(0, 0, size, size);

        spriteLightTheme = document.createElement('canvas');
        spriteLightTheme.width = size; spriteLightTheme.height = size;
        const c2 = spriteLightTheme.getContext('2d');
        const g2 = c2.createRadialGradient(half, half, 0, half, half, half);
        g2.addColorStop(0, 'rgba(255,255,255,1)');
        g2.addColorStop(0.52, 'rgba(245,250,255,0.98)');
        g2.addColorStop(0.76, 'rgba(130,158,192,0.62)');
        g2.addColorStop(0.94, 'rgba(130,158,192,0.12)');
        g2.addColorStop(1, 'rgba(130,158,192,0)');
        c2.fillStyle = g2; c2.fillRect(0, 0, size, size);
    }

    function resizeSnowCanvases() {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        viewW = window.innerWidth;
        viewH = window.innerHeight;
        const wPx = Math.max(1, Math.round(viewW * dpr));
        const hPx = Math.max(1, Math.round(viewH * dpr));
        if (backCanvas) { backCanvas.width = wPx; backCanvas.height = hPx; }
        if (frontCanvas) { frontCanvas.width = wPx; frontCanvas.height = hPx; frontHasContent = true; }
        surfacesDirty = true;
        cachedObjSig = '';
        if (settingsPanelOpen) drawWindPad();
    }

    function getCapConfig(kind) {
        const melt = state.melt;
        switch (kind) {
            case 'bottom': return { maxCap: melt ? 54 : 92, meltTarget: 32, meltRate: 0.7 };
            case 'modal':  return { maxCap: melt ? 24 : 38, meltTarget: 16, meltRate: 0.6 };
            case 'island': return { maxCap: melt ? 22 : 34, meltTarget: 14, meltRate: 0.56 };
            case 'button': return { maxCap: melt ? 11 : 18, meltTarget: 7, meltRate: 0.45 };
            default:       return { maxCap: melt ? 10 : 16, meltTarget: 6, meltRate: 0.42 };
        }
    }

    function computeOrganicProfile(id, cols, widthPx) {
        const arr = new Float32Array(cols);
        const seed = hashString(id) * 100;
        const f1 = widthPx > 400 ? 0.011 : 0.025;
        const f2 = widthPx > 400 ? 0.029 : 0.062;
        const f3 = widthPx > 400 ? 0.071 : 0.13;
        for (let i = 0; i < cols; i++) {
            const x = i * CELL;
            arr[i] = clamp(
                0.70 +
                0.15 * Math.sin(x * f1 + seed) +
                0.09 * Math.sin(x * f2 + seed * 1.7 + 1.3) +
                0.06 * Math.cos(x * f3 + seed * 0.6 + 2.4),
                0.50, 1.0
            );
        }
        return arr;
    }

    function computeCornerDrops(w, rLeft, rRight, cols) {
        const drops = new Float32Array(cols);
        if (rLeft <= 0.5 && rRight <= 0.5) return drops;
        for (let i = 0; i < cols; i++) {

            const x = ((i + 0.5) / cols) * w;
            let d = 0;
            if (rLeft > 0.5 && x < rLeft) {
                const dx = rLeft - x;
                d = rLeft - Math.sqrt(Math.max(0, rLeft * rLeft - dx * dx));
            }
            if (rRight > 0.5 && x > w - rRight) {
                const dx = x - (w - rRight);
                const dr = rRight - Math.sqrt(Math.max(0, rRight * rRight - dx * dx));
                if (dr > d) d = dr;
            }
            drops[i] = d;
        }
        return drops;
    }

    function isElementActuallyVisible(elm) {
        if (!elm || !elm.isConnected) return false;
        const style = window.getComputedStyle(elm);
        return style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity) >= 0.15;
    }

    function parseTopRadii(elm, w, h) {
        if (!elm) return { rLeft: 0, rRight: 0 };
        const cs = window.getComputedStyle(elm);
        const maxR = Math.min(w * 0.48, h * 0.5);
        return {
            rLeft: clamp(parseFloat(cs.borderTopLeftRadius) || 0, 0, maxR),
            rRight: clamp(parseFloat(cs.borderTopRightRadius) || 0, 0, maxR)
        };
    }

    function makeSurface(id, kind, rect, clipRect, zOrder, rLeft, rRight) {
        const cols = Math.max(2, Math.ceil(rect.w / CELL));
        return {
            id, kind,
            x: rect.x, y: rect.y, w: rect.w, h: rect.h, boxH: rect.boxH || 0,
            clipRect: clipRect || null,
            zOrder, rLeft: rLeft || 0, rRight: rRight || 0,
            cols,
            heights: new Float32Array(cols),
            cornerDrops: computeCornerDrops(rect.w, rLeft || 0, rRight || 0, cols),
            capProfile: computeOrganicProfile(id, cols, rect.w),
            maxHeight: 0, vx: 0, vy: 0
        };
    }

    function recomputeSurfaceMax(surf) {
        let m = 0;
        for (let i = 0; i < surf.heights.length; i++) if (surf.heights[i] > m) m = surf.heights[i];
        surf.maxHeight = m;
    }

    function getSurfaceBaseYAtIndex(surf, idx) { return surf.y + surf.cornerDrops[idx]; }
    function getSurfaceHeightAt(surf, x) {
        if (!surf) return 0;
        return surf.heights[clamp(Math.floor((x - surf.x) / CELL), 0, surf.cols - 1)];
    }
    function getSurfaceTopYAt(surf, x) {
        if (!surf) return viewH;
        const idx = clamp(Math.floor((x - surf.x) / CELL), 0, surf.cols - 1);
        return surf.y + surf.cornerDrops[idx] - surf.heights[idx];
    }
    function getBottomSurface() { return surfaces.get('__bottom__') || null; }

    function shedSurfaceSnow(surf, ratio = 1, kickX = 0, kickY = 0) {
        if (!surf || surf.maxHeight < 0.4) return;
        const h = surf.heights, cols = surf.cols;
        const step = cols > 90 ? 2 : 1;
        for (let i = 0; i < cols; i += step) {
            const val = h[i];
            if (val < 0.45) continue;
            const taken = val * ratio;
            h[i] = val - taken;
            if (particles.length >= MAX_TOTAL_PARTICLES) continue;
            const x = surf.x + i * CELL + Math.random() * CELL * step;
            const y = getSurfaceBaseYAtIndex(surf, i) - taken * 0.5;
            const clumpCount = taken > 10 ? 2 : 1;
            for (let k = 0; k < clumpCount; k++) {
                if (particles.length >= MAX_TOTAL_PARTICLES) break;
                spawnParticle({
                    x: x + (Math.random() - 0.5) * 4,
                    y: y - Math.random() * Math.min(taken, 6),
                    vx: kickX + (Math.random() - 0.5) * 55 + effWindX * 40,
                    vy: kickY - 8 + Math.random() * 28,
                    r: clamp(1.0 + Math.min(taken, 18) * 0.08 + Math.random() * 0.85, 0.95, 2.7),
                    alpha: 0.78 + Math.random() * 0.22,
                    kind: 1
                });
            }
        }
        recomputeSurfaceMax(surf);
    }

    function collectTargetSurfaces() {
        const list = [];
        modalOpen = false;
        sidePanelRect = null;

        if (state.bottomDrift) {
            list.push({ id: '__bottom__', kind: 'bottom', rect: { x: 0, y: viewH, w: viewW, h: 0, boxH: 0 }, clipRect: null, zOrder: 30, rLeft: 0, rRight: 0 });
        }

        const shell = document.getElementById('shell');
        const shellCollapsed = !shell || shell.classList.contains('collapsed');

        if (!shellCollapsed) {
            const mp = shell.querySelector('.main-content-panel');
            if (mp) {
                const mr = mp.getBoundingClientRect();
                if (mr.width > 10 && mr.height > 10) sidePanelRect = { x: 0, y: mr.top, w: mr.right, h: mr.height };
            }
            const scrollArea = document.getElementById('panel-content');
            if (scrollArea) {
                const sr = scrollArea.getBoundingClientRect();
                if (sr.width > 20 && sr.height > 20) {
                    const clipRect = { x: sr.left + 2, y: sr.top, w: sr.width - 4, h: sr.height };
                    const plaques = scrollArea.querySelectorAll('.block-with-elem, .panel-with-elem, .vectorize-section');
                    for (let i = 0; i < plaques.length; i++) {
                        const elm = plaques[i];
                        if (!isElementActuallyVisible(elm)) continue;
                        const parentPanel = elm.closest('.panel-content, #shared-drawing-tools, .vectorize-section');
                        if (parentPanel && parentPanel !== elm && !isElementActuallyVisible(parentPanel)) continue;
                        const r = elm.getBoundingClientRect();
                        if (r.width < 32 || r.height < 18) continue;
                        if (r.top < sr.top + 1 || r.top > sr.bottom - 14) continue;
                        if (r.right <= sr.left || r.left >= sr.right) continue;
                        const bgCol = getComputedStyle(elm).backgroundColor;
                        if (bgCol === 'transparent' || bgCol === 'rgba(0, 0, 0, 0)') continue;

                        if (!elm.dataset.snowId) {
                            elm.dataset.snowId = elm.id ? ('plaque_' + elm.id) : ('plaque_u' + (nextSnowSurfaceUid++));
                        }
                        const rad = parseTopRadii(elm, r.width, r.height);
                        list.push({
                            id: elm.dataset.snowId, kind: 'plaque',
                            rect: { x: r.left, y: r.top, w: r.width, h: r.height, boxH: r.height },
                            clipRect, zOrder: 5, rLeft: rad.rLeft, rRight: rad.rRight
                        });
                    }
                }
            }
        } else if (shell) {
            const ib = shell.querySelector('.icon-bar');
            if (ib) {
                const ir = ib.getBoundingClientRect();
                if (ir.width > 10 && ir.height > 10) sidePanelRect = { x: 0, y: ir.top, w: ir.right, h: ir.height };
            }
        }

        const btnIds = ['arrow', 'sightPreviewBtn', 'fullscreenBtn', 'undoBtn', 'redoBtn', 'snapBtn', 'objectsToggleBtn', 'hints'];
        for (let i = 0; i < btnIds.length; i++) {
            const elm = document.getElementById(btnIds[i]);
            if (!isElementActuallyVisible(elm)) continue;
            const r = elm.getBoundingClientRect();
            if (r.width < 20 || r.height < 14 || r.bottom < 0 || r.top > viewH || r.right < 0 || r.left > viewW) continue;
            const rad = parseTopRadii(elm, r.width, r.height);
            list.push({ id: 'btn_' + btnIds[i], kind: 'button', rect: { x: r.left, y: r.top, w: r.width, h: r.height, boxH: r.height }, clipRect: null, zOrder: 12, rLeft: rad.rLeft, rRight: rad.rRight });
        }

        const objMenu = document.getElementById('objectsMenu');
        if (objMenu && !objMenu.classList.contains('collapsed')) {
            const island = document.getElementById('objectsMenuIsland');
            if (isElementActuallyVisible(island)) {
                const r = island.getBoundingClientRect();
                if (r.width > 40 && r.height > 40 && r.top > -4 && r.top < viewH && r.right > 0 && r.left < viewW) {
                    const rad = parseTopRadii(island, r.width, r.height);
                    list.push({ id: 'island_objects', kind: 'island', rect: { x: r.left, y: r.top, w: r.width, h: r.height, boxH: r.height }, clipRect: null, zOrder: 20, rLeft: rad.rLeft, rRight: rad.rRight });
                }
            }
        }

        const infoMenu = document.getElementById('infoMenu');
        if (isElementActuallyVisible(infoMenu)) {
            const r = infoMenu.getBoundingClientRect();
            if (r.width > 40 && r.height > 30 && r.top > -4 && r.top < viewH && r.right > 0 && r.left < viewW) {
                const rad = parseTopRadii(infoMenu, r.width, r.height);
                list.push({ id: 'island_info', kind: 'island', rect: { x: r.left, y: r.top, w: r.width, h: r.height, boxH: r.height }, clipRect: null, zOrder: 22, rLeft: rad.rLeft, rRight: rad.rRight });
            }
        }

        const modalSpecs = [
            { overlayId: 'settingsModalWindow', selector: '.settings-modal-content', id: 'modal_settings' },
            { overlayId: 'exportModal', selector: '.export-modal-content', id: 'modal_export' }
        ];
        for (let i = 0; i < modalSpecs.length; i++) {
            const ov = document.getElementById(modalSpecs[i].overlayId);
            if (!isElementActuallyVisible(ov)) continue;
            const content = ov.querySelector(modalSpecs[i].selector);
            if (!content) continue;
            const r = content.getBoundingClientRect();
            if (r.width > 50 && r.height > 50) {
                modalOpen = true;
                const rad = parseTopRadii(content, r.width, r.height);
                list.push({ id: modalSpecs[i].id, kind: 'modal', rect: { x: r.left, y: r.top, w: r.width, h: r.height, boxH: r.height }, clipRect: null, zOrder: 40, rLeft: rad.rLeft, rRight: rad.rRight });
            }
        }
        return list;
    }

    function syncSurfaces(dt) {
        const safeDt = Math.max(dt, 0.016);
        const targets = collectTargetSurfaces();
        const seen = new Set();
        const newOrder = [];

        for (let i = 0; i < targets.length; i++) {
            const t = targets[i];
            if (seen.has(t.id)) continue;
            seen.add(t.id);
            const existing = surfaces.get(t.id);
            if (!existing) {
                const surf = makeSurface(t.id, t.kind, t.rect, t.clipRect, t.zOrder, t.rLeft, t.rRight);
                surfaces.set(t.id, surf);
                newOrder.push(surf);
            } else {
                const dx = t.rect.x - existing.x;
                const dy = t.rect.y - existing.y;
                const vx = dx / safeDt, vy = dy / safeDt;
                existing.vx = vx; existing.vy = vy;
                existing.clipRect = t.clipRect;
                existing.zOrder = t.zOrder;
                existing.boxH = t.rect.boxH;
                existing.h = t.rect.h;

                if (existing.kind !== 'bottom' && existing.maxHeight > 1.2) {
                    const moveDist = Math.hypot(dx, dy);
                    if (moveDist > 5 && Math.hypot(vx, vy) > 260) {
                        const shedFrac = clamp((Math.hypot(vx, vy) - 220) / 1100, 0.06, 0.48);
                        shedSurfaceSnow(existing, shedFrac, clamp(-vx * 0.2, -140, 140), clamp(-vy * 0.14, -80, 50));
                    }
                    if (dy > 6 && vy > 380) {
                        shedSurfaceSnow(existing, clamp((vy - 340) / 800, 0.12, 0.55), -vx * 0.08, -15);
                    }
                }

                if ((dx !== 0 || dy !== 0) && snowballs.length > 0 && existing.kind !== 'bottom') {
                    const movedSet = new Set();
                    for (let b = 0; b < snowballs.length; b++) {
                        if (snowballs[b].restingOnId === existing.id) {
                            snowballs[b].x += dx;
                            snowballs[b].y += dy;
                            movedSet.add(snowballs[b]);
                        }
                    }
                    if (movedSet.size > 0) {
                        let changed = true;
                        while (changed) {
                            changed = false;
                            for (let b = 0; b < snowballs.length; b++) {
                                const sb = snowballs[b];
                                if (sb.stackParent && movedSet.has(sb.stackParent) && !movedSet.has(sb)) {
                                    sb.x += dx;
                                    sb.y += dy;
                                    movedSet.add(sb);
                                    changed = true;
                                }
                            }
                        }
                    }
                }

                const newCols = Math.max(2, Math.ceil(t.rect.w / CELL));
                if (newCols !== existing.cols) {
                    const nextH = new Float32Array(newCols);
                    for (let c = 0; c < newCols; c++) {
                        nextH[c] = existing.heights[Math.min(existing.cols - 1, Math.floor((c / newCols) * existing.cols))];
                    }
                    existing.heights = nextH;
                    existing.cols = newCols;
                    existing.rLeft = t.rLeft; existing.rRight = t.rRight;
                    existing.cornerDrops = computeCornerDrops(t.rect.w, t.rLeft, t.rRight, newCols);
                    existing.capProfile = computeOrganicProfile(t.id, newCols, t.rect.w);
                    recomputeSurfaceMax(existing);
                } else if (Math.abs(t.rLeft - existing.rLeft) > 0.5 || Math.abs(t.rRight - existing.rRight) > 0.5) {
                    existing.rLeft = t.rLeft; existing.rRight = t.rRight;
                    existing.cornerDrops = computeCornerDrops(t.rect.w, t.rLeft, t.rRight, newCols);
                }

                existing.x = t.rect.x; existing.y = t.rect.y; existing.w = t.rect.w;
                newOrder.push(existing);
            }
        }

        for (const [id, surf] of surfaces) {
            if (!seen.has(id)) {
                shedSurfaceSnow(surf, 1, surf.vx * 0.12, 0);
                for (let b = 0; b < snowballs.length; b++) {
                    if (snowballs[b].restingOnId === id) {
                        snowballs[b].restingOnId = null;
                        snowballs[b].asleep = false;
                    }
                    if (surf.kind === 'modal') {
                        snowballs[b].onModal = false;
                    }
                }
                surfaces.delete(id);
            }
        }

        newOrder.sort((a, b) => a.zOrder - b.zOrder);
        surfaceOrder = newOrder;
    }

    function depositSnow(surf, worldX, amount) {
        if (!surf || amount <= 0) return;
        const cfg = getCapConfig(surf.kind);
        const idx = Math.floor((worldX - surf.x) / CELL);
        if (idx < 0 || idx >= surf.cols) return;
        const h = surf.heights, prof = surf.capProfile;

        function addAt(i, amt) {
            if (i < 0 || i >= surf.cols) return;
            const dEdge = surf.kind === 'bottom' ? 99 : Math.min(i, surf.cols - 1 - i);
            const ef = dEdge < 3 ? (0.35 + dEdge * 0.22) : 1;
            const cap = cfg.maxCap * prof[i] * ef;
            const next = h[i] + amt;
            if (next <= cap * 0.85) h[i] = next;
            else h[i] += Math.min(amt * 0.35, Math.max(0, cap - h[i]) * 0.5);
            if (h[i] > surf.maxHeight) surf.maxHeight = h[i];
        }
        addAt(idx, amount * 0.54);
        addAt(idx - 1, amount * 0.23);
        addAt(idx + 1, amount * 0.23);
    }

    function carveSurfaceSnow(surf, x, radiusPx, amount) {
        if (!surf) return 0;
        const centerIdx = Math.floor((x - surf.x) / CELL);
        const radCols = Math.max(1, Math.round(radiusPx / CELL));
        const h = surf.heights;
        let removed = 0;
        for (let k = -radCols; k <= radCols; k++) {
            const idx = centerIdx + k;
            if (idx < 0 || idx >= surf.cols) continue;
            const actual = Math.min(h[idx], amount * Math.cos((k / (radCols + 1)) * Math.PI * 0.5));
            if (actual > 0) { h[idx] -= actual; removed += actual; }
        }
        if (removed > 0) recomputeSurfaceMax(surf);
        return removed;
    }

    function spawnParticle(p, force) {
        const cap = force ? (MAX_TOTAL_PARTICLES + 280) : MAX_TOTAL_PARTICLES;
        if (particles.length >= cap) return;
        particles.push({
            x: p.x, y: p.y, vx: p.vx, vy: p.vy,
            r: p.r, alpha: p.alpha, kind: p.kind || 0,
            front: p.front !== undefined ? p.front : (Math.random() < 0.72),
            passedIds: null,
            swayPhase: Math.random() * Math.PI * 2,
            swayFreq: 0.9 + Math.random() * 1.9,
            swayAmp: p.kind === 1 ? 5 : (10 + Math.random() * 18)
        });
    }

    function spawnAmbientFlake(fromTop = true) {
        if (particles.length >= MAX_TOTAL_PARTICLES) return;
        const r = Math.random() < 0.72
            ? (0.9 + Math.random() * 0.65)
            : (1.5 + Math.random() * 0.85);
        let x, y;
        if (fromTop && Math.abs(effWindX) > 0.22 && Math.random() < 0.42) {
            x = effWindX > 0 ? -10 : viewW + 10;
            y = Math.random() * viewH * 0.9;
        } else {
            x = Math.random() * (viewW + 120) - 60;
            y = fromTop ? (-6 - Math.random() * 20) : (Math.random() * viewH);
        }
        spawnParticle({
            x, y,
            vx: effWindX * WIND_FORCE_PX * (0.5 + r * 0.2),
            vy: 36 + r * 24 + Math.max(0, effWindY) * 90,
            r,
            alpha: 0.48 + (r / 2.4) * 0.48,
            kind: 0
        });
    }

    function burstCountForRadius(r) {
        return clamp(Math.round(16 + r * r * 0.28), 24, 130);
    }

    function spawnSnowBurst(x, y, nx, ny, count, speedScale, depositOnSurface, isFront) {
        const isBigBurst = count >= 20;
        const spread = isBigBurst ? Math.min(14, 4 + count * 0.08) : 6;
        for (let i = 0; i < count; i++) {
            const angle = Math.atan2(ny, nx) + (Math.random() - 0.5) * 2.85;

            const isClump = isBigBurst && Math.random() < 0.28;
            const r = isClump ? (2.0 + Math.random() * 1.6) : (0.95 + Math.random() * 1.45);
            const spd = (isClump ? (55 + Math.random() * 165) : (95 + Math.random() * 270)) * speedScale;
            spawnParticle({
                x: x + (Math.random() - 0.5) * spread,
                y: y + (Math.random() - 0.5) * spread,
                vx: Math.cos(angle) * spd + effWindX * 35,
                vy: Math.sin(angle) * spd - (isClump ? 20 : 38),
                r,
                alpha: isClump ? (0.88 + Math.random() * 0.12) : (0.68 + Math.random() * 0.28),
                kind: 1,
                front: isFront
            }, isBigBurst);
        }
        if (depositOnSurface) {
            const massScale = clamp(count / 36, 0.8, 3.0);
            depositSnow(depositOnSurface, x, 3.2 * massScale);
            depositSnow(depositOnSurface, x - 6, 2.2 * massScale);
            depositSnow(depositOnSurface, x + 6, 2.2 * massScale);
            if (massScale > 1.5) {
                depositSnow(depositOnSurface, x - 12, 1.3 * massScale);
                depositSnow(depositOnSurface, x + 12, 1.3 * massScale);
            }
        }
    }

    const GUST_DURATION = 0.85;

    function updateWind(dt) {
        if (gustTimer > 0) {
            gustTimer = Math.max(0, gustTimer - dt);
            const p = clamp(1 - gustTimer / GUST_DURATION, 0, 1);

            const ramp = Math.min(1, p * 4.0);
            const env = ramp * (0.9 + 0.1 * Math.sin(p * Math.PI));
            effWindX = gustDirX * (0.9 + env * 3.1);
            effWindY = -0.32 * env;
            return;
        }
        if (state.windRandom) {
            randomPhase += dt;
            randomSwitchTimer -= dt;
            if (randomSwitchTimer <= 0) {
                randomTargetAngle = randomAngle + (Math.random() - 0.5) * 1.9;
                randomTargetStrength = 0.20 + Math.random() * 0.72;
                randomSwitchTimer = 4.5 + Math.random() * 5.5;
            }
            let diff = randomTargetAngle - randomAngle;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;

            randomAngle += diff * Math.min(1, dt * 0.22);
            randomStrength += (randomTargetStrength - randomStrength) * Math.min(1, dt * 0.2);

            const gentleWave = 1 + Math.sin(randomPhase * 0.45) * 0.08;
            effWindX = Math.cos(randomAngle) * clamp(randomStrength * gentleWave, 0.05, 1);
            effWindY = Math.sin(randomAngle) * clamp(randomStrength * gentleWave, 0.05, 1);
            if (settingsPanelOpen && performance.now() - lastWindUiDraw > 80) {
                drawWindPad();
            }
        } else {
            const mag = Math.max(Math.abs(state.windX), Math.abs(state.windY));
            if (mag < 0.01) { effWindX = 0; effWindY = 0; }
            else {
                randomPhase += dt;
                const gust = 1 + Math.sin(randomPhase * 0.9) * 0.06;
                effWindX = state.windX * gust;
                effWindY = state.windY * gust;
            }
        }
    }

    function clearSnowGust() {
        if (!snowEnabled || gustTimer > 0) return;
        gustDirX = Math.random() < 0.5 ? -1 : 1;
        gustTimer = GUST_DURATION;
        clearPauseTimer = GUST_DURATION + 0.6;

        for (let i = 0; i < particles.length; i++) {
            particles[i].kind = 2;
            particles[i].vx += gustDirX * (60 + Math.random() * 80);
            particles[i].vy -= 15 + Math.random() * 25;
        }
        for (let i = 0; i < snowballs.length; i++) {
            const sb = snowballs[i];
            const count = Math.max(8, Math.round(burstCountForRadius(sb.r) * (sb.snowmanRole ? 1.25 : 1.0)));
            for (let k = 0; k < count; k++) {
                const ang = Math.random() * Math.PI * 2;
                const dist = Math.sqrt(Math.random()) * sb.r;
                spawnParticle({
                    x: sb.x + Math.cos(ang) * dist,
                    y: sb.y + Math.sin(ang) * dist,
                    vx: gustDirX * (130 + Math.random() * 170),
                    vy: -15 - Math.random() * 150,
                    r: 0.75 + Math.random() * 0.95,
                    alpha: 0.70 + Math.random() * 0.25,
                    kind: 2,
                    front: !!sb.onModal
                }, true);
            }
        }
        snowballs.length = 0;
        moldingBall = null;
        startLoopIfNeeded();
    }

    function scatterSnowAlongCursor(x, y, vx, vy) {
        const speed = Math.hypot(vx, vy);
        if (speed < 25) return;
        const fastSwipe = speed >= 340;
        const pushDir = vx >= 0 ? 1 : -1;

        const airR = 52, airR2 = airR * airR;
        const wakeX = clamp(vx, -360, 360) * 0.16;
        const wakeY = clamp(vy, -360, 360) * 0.12;
        for (let i = 0; i < particles.length; i++) {
            const p = particles[i];
            if (p.kind === 2) continue;
            const dx = p.x - x, dy = p.y - y;
            if (dx > airR || dx < -airR || dy > airR || dy < -airR) continue;
            const d2 = dx * dx + dy * dy;
            if (d2 >= airR2 || d2 < 0.01) continue;
            const dist = Math.sqrt(d2);
            const falloff = 1 - dist / airR;
            p.vx += (wakeX + (dx / dist) * 28) * falloff * 0.28;
            p.vy += (wakeY + (dy / dist) * 18) * falloff * 0.22;
        }

        for (let s = 0; s < surfaceOrder.length; s++) {
            const surf = surfaceOrder[s];
            if (surf.maxHeight < 0.8) continue;
            if (x < surf.x - 14 || x > surf.x + surf.w + 14) continue;
            if (modalOpen && surf.kind !== 'modal' && surf.kind !== 'bottom') continue;
            if (surf.clipRect && (x < surf.clipRect.x || x > surf.clipRect.x + surf.clipRect.w || y < surf.clipRect.y || y > surf.clipRect.y + surf.clipRect.h)) continue;

            const cIdx = Math.floor((x - surf.x) / CELL);
            const brushR = clamp(Math.round((fastSwipe ? 14 : 10) / CELL), 2, 4);
            const h = surf.heights;
            let touched = false;
            for (let k = -brushR; k <= brushR; k++) {
                const i = cIdx + k;
                if (i < 0 || i >= surf.cols) continue;
                const baseY = getSurfaceBaseYAtIndex(surf, i);
                const colTop = baseY - h[i];
                if (h[i] < 0.8 || y < colTop - 6 || y > baseY + 6) continue;
                const falloff = 1 - Math.abs(k) / (brushR + 1);
                if (!fastSwipe) {

                    const moved = Math.min(h[i], (0.35 + speed * 0.0022) * falloff);
                    if (moved > 0.05) {
                        h[i] -= moved;
                        const targetIdx = i + pushDir * 2;
                        if (targetIdx >= 0 && targetIdx < surf.cols) {
                            h[targetIdx] += moved * 0.92;
                        } else if (i + pushDir >= 0 && i + pushDir < surf.cols) {
                            h[i + pushDir] += moved * 0.92;
                        }
                        touched = true;
                    }
                } else {

                    const rem = Math.min(h[i], (0.9 + speed * 0.0045) * falloff);
                    h[i] -= rem;
                    const sideIdx = i + pushDir * 2;
                    if (sideIdx >= 0 && sideIdx < surf.cols) h[sideIdx] += rem * 0.35;
                    touched = true;
                    if (rem > 0.3 && particles.length < MAX_TOTAL_PARTICLES && Math.random() < 0.55) {
                        spawnParticle({
                            x: surf.x + i * CELL + Math.random() * CELL, y: colTop + Math.random() * 2,
                            vx: clamp(vx * 0.38, -220, 220) + (Math.random() - 0.5) * 70,
                            vy: clamp(vy * 0.18, -140, -30) - Math.random() * 65,
                            r: 1.0 + Math.random() * 1.3, alpha: 0.78 + Math.random() * 0.22, kind: 1,
                            front: surf.kind === 'modal' || surf.kind === 'bottom'
                        });
                    }
                }
            }
            if (touched) recomputeSurfaceMax(surf);
        }
    }

    function getObjectsFingerprint(objs) {
        const sz = objs.size;
        if (sz === 0) return '0';
        let fp = sz + '|';
        const step = Math.max(1, Math.floor(sz / 6));
        let idx = 0, sampled = 0;
        for (const obj of objs.values()) {
            if (idx % step === 0) {
                if (obj.start) fp += `${obj.start.x},${obj.start.y},${obj.end.x},${obj.end.y};`;
                else if (obj.pos1) fp += `${obj.pos1.x},${obj.pos1.y},${obj.pos3.x},${obj.pos3.y};`;
                else if (obj.pos) fp += `${obj.pos.x},${obj.pos.y},${obj.size};`;
                if (++sampled >= 6) break;
            }
            idx++;
        }
        return fp;
    }

    function getLayersVisSig() {
        if (typeof getLayers !== 'function') return '';
        const ls = getLayers();
        let s = '';
        for (let i = 0; i < ls.length; i++) s += ls[i].visible ? '1' : '0';
        return s;
    }

    function gridKey(cx, cy) { return (cy + 1024) * 4096 + (cx + 1024); }

    function gridInsert(grid, minX, minY, maxX, maxY, idx) {
        const maxGx = Math.floor(viewW / GRID_CELL) + 1;
        const maxGy = Math.floor(viewH / GRID_CELL) + 1;
        const x0 = Math.max(-1, Math.floor(minX / GRID_CELL)), x1 = Math.min(maxGx, Math.floor(maxX / GRID_CELL));
        const y0 = Math.max(-1, Math.floor(minY / GRID_CELL)), y1 = Math.min(maxGy, Math.floor(maxY / GRID_CELL));
        for (let gy = y0; gy <= y1; gy++) {
            for (let gx = x0; gx <= x1; gx++) {
                const k = gridKey(gx, gy);
                let bucket = grid.get(k);
                if (!bucket) { bucket = []; grid.set(k, bucket); }
                bucket.push(idx);
            }
        }
    }

    function getSightObjectsGeometry() {
        const objs = window.objects;
        if (!objs || objs.size === 0 || typeof screenPos === 'undefined' || typeof screenZoom === 'undefined' || typeof getBaseScale !== 'function') {
            cachedObjSig = '';
            cachedSegments = []; cachedQuads = []; cachedCircles = [];
            segGrid = null; quadGrid = null; cirGrid = null;
            return { segments: cachedSegments, quads: cachedQuads, circles: cachedCircles, segGrid, quadGrid, cirGrid };
        }
        const rot = (typeof globalVisualRotation === 'number') ? globalVisualRotation : 0;
        const sig = `${getObjectsFingerprint(objs)}|${getLayersVisSig()}|${screenPos.x}|${screenPos.y}|${screenZoom}|${rot}|${viewW}|${viewH}`;
        if (sig === cachedObjSig) {
            return { segments: cachedSegments, quads: cachedQuads, circles: cachedCircles, segGrid, quadGrid, cirGrid };
        }
        cachedObjSig = sig;
        cachedSegments = []; cachedQuads = []; cachedCircles = [];
        segGrid = new Map(); quadGrid = new Map(); cirGrid = new Map();

        const mainCanvas = document.getElementById('mainCanvas');
        const realDpr = (mainCanvas && mainCanvas.height > 0 && viewH > 0)
            ? (mainCanvas.height / viewH) : (window.devicePixelRatio || 1);
        const scaleCss = (screenZoom * getBaseScale()) / realDpr;
        const cx = viewW * 0.5, cy = viewH * 0.5;
        const hasRot = rot !== 0, rad = rot * Math.PI / 180;
        const cosR = hasRot ? Math.cos(rad) : 1, sinR = hasRot ? Math.sin(rad) : 0;

        function toScreen(pt) {
            let lx = (pt.x - screenPos.x) * scaleCss;
            let ly = (pt.y - screenPos.y) * scaleCss;
            if (hasRot) { const rx = lx * cosR - ly * sinR; ly = lx * sinR + ly * cosR; lx = rx; }
            return { x: lx + cx, y: ly + cy };
        }
        function addSeg(x1, y1, x2, y2) {
            const idx = cachedSegments.length;
            cachedSegments.push({ x1, y1, x2, y2 });
            gridInsert(segGrid, Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2), idx);
        }
        function addQuad(pts, minX, minY, maxX, maxY) {
            const idx = cachedQuads.length;
            cachedQuads.push({ pts, minX, maxX, minY, maxY });
            gridInsert(quadGrid, minX, minY, maxX, maxY, idx);
        }
        function segOnScreen(a, b) {
            return Math.max(a.x, b.x) >= -40 && Math.min(a.x, b.x) <= viewW + 40 &&
                Math.max(a.y, b.y) >= -40 && Math.min(a.y, b.y) <= viewH + 40;
        }

        const layerVisFn = (typeof isLayerVisible === 'function') ? isLayerVisible : null;
        const textBoxFn = (typeof getTextBoundingBox === 'function') ? getTextBoundingBox : null;
        const measureFn = (typeof measureWTLineEm === 'function') ? measureWTLineEm : null;
        const wtScale = (typeof WT_TEXT_SIZE_SCALE === 'number') ? WT_TEXT_SIZE_SCALE : 0.018;
        const wtBaseOff = (typeof WT_TEXT_BASELINE_OFFSET === 'number') ? WT_TEXT_BASELINE_OFFSET : 0.43;
        const wtXOff = (typeof WT_TEXT_X_OFFSET_EM === 'number') ? WT_TEXT_X_OFFSET_EM : 0.018;
        const wtCircleR = (typeof WT_SYMBOL_CIRCLE_RADIUS_EM === 'number') ? WT_SYMBOL_CIRCLE_RADIUS_EM : 0.3534;

        for (const obj of objs.values()) {
            if (!obj || (layerVisFn && !layerVisFn(obj.layer || 1))) continue;
            if (obj.type === 'line' && obj.start && obj.end) {
                const a = toScreen(obj.start), b = toScreen(obj.end);
                if (segOnScreen(a, b) && Math.hypot(b.x - a.x, b.y - a.y) >= 0.5) {
                    addSeg(a.x, a.y, b.x, b.y);
                }
            } else if (obj.type === 'quad' && obj.pos1 && obj.pos2 && obj.pos3 && obj.pos4) {
                const p1 = toScreen(obj.pos1), p2 = toScreen(obj.pos2), p3 = toScreen(obj.pos3), p4 = toScreen(obj.pos4);
                const minX = Math.min(p1.x, p2.x, p3.x, p4.x), maxX = Math.max(p1.x, p2.x, p3.x, p4.x);
                const minY = Math.min(p1.y, p2.y, p3.y, p4.y), maxY = Math.max(p1.y, p2.y, p3.y, p4.y);
                if (maxX < -40 || minX > viewW + 40 || maxY < -40 || minY > viewH + 40) continue;
                if (maxX - minX < 0.5 && maxY - minY < 0.5) continue;
                addSeg(p1.x, p1.y, p2.x, p2.y);
                addSeg(p2.x, p2.y, p3.x, p3.y);
                addSeg(p3.x, p3.y, p4.x, p4.y);
                addSeg(p4.x, p4.y, p1.x, p1.y);
                addQuad([p1, p2, p3, p4], minX, minY, maxX, maxY);
            } else if (obj.type === 'text' && obj.pos) {
                if ((obj.text === '\u2512' || obj.text === '\u2577') && measureFn) {
                    const fs = ((typeof obj.size === 'number' && obj.size > 0) ? obj.size : 10) * wtScale;
                    const wSight = measureFn(obj.text).totalEmWidth * fs;
                    const alignVal = obj.align || 0;
                    const xAnchor = obj.pos.x + wtXOff * fs;
                    const x0 = alignVal === 1 ? xAnchor : (alignVal === -1 ? xAnchor - wSight : xAnchor - wSight * 0.5);
                    const sc = toScreen({ x: x0 + 0.49885 * fs, y: obj.pos.y + wtBaseOff * fs - 0.35550 * fs });
                    const sr = Math.max(1.2, wtCircleR * fs * scaleCss);
                    if (sc.x + sr >= -20 && sc.x - sr <= viewW + 20 && sc.y + sr >= -20 && sc.y - sr <= viewH + 20) {
                        const idx = cachedCircles.length;
                        cachedCircles.push({ x: sc.x, y: sc.y, r: sr });
                        gridInsert(cirGrid, sc.x - sr, sc.y - sr, sc.x + sr, sc.y + sr, idx);
                    }
                } else if (textBoxFn) {
                    try {
                        const box = textBoxFn(obj);
                        if (!box) continue;
                        const p1 = toScreen({ x: box.minX, y: box.minY }), p2 = toScreen({ x: box.maxX, y: box.minY });
                        const p3 = toScreen({ x: box.maxX, y: box.maxY }), p4 = toScreen({ x: box.minX, y: box.maxY });
                        if (segOnScreen(p1, p3)) {
                            addSeg(p1.x, p1.y, p2.x, p2.y);
                            addSeg(p2.x, p2.y, p3.x, p3.y);
                            addSeg(p3.x, p3.y, p4.x, p4.y);
                            addSeg(p4.x, p4.y, p1.x, p1.y);
                            addQuad(
                                [p1, p2, p3, p4],
                                Math.min(p1.x, p2.x, p3.x, p4.x), Math.min(p1.y, p2.y, p3.y, p4.y),
                                Math.max(p1.x, p2.x, p3.x, p4.x), Math.max(p1.y, p2.y, p3.y, p4.y)
                            );
                        }
                    } catch (_) { }
                }
            }
        }
        return { segments: cachedSegments, quads: cachedQuads, circles: cachedCircles, segGrid, quadGrid, cirGrid };
    }

    function isPointInRect(x, y, rect) {
        return rect && x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
    }

    function pointInPolygon(px, py, pts) {
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
            if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-6) + xi)) inside = !inside;
        }
        return inside;
    }

    function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
        const abx = bx - ax, aby = by - ay, cdx = dx - cx, cdy = dy - cy;
        const denom = abx * cdy - aby * cdx;
        if (Math.abs(denom) < 1e-6) return null;
        const acx = cx - ax, acy = cy - ay;
        const t = (acx * cdy - acy * cdx) / denom;
        const u = (acx * aby - acy * abx) / denom;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
            return { ix: ax + t * abx, iy: ay + t * aby };
        }
        return null;
    }

    function circleVsSegmentSwept(px, py, bx, by, r, x1, y1, x2, y2) {
        const dx = x2 - x1, dy = y2 - y1;
        const lenSq = dx * dx + dy * dy;
        let t = lenSq > 0.0001 ? clamp(((bx - x1) * dx + (by - y1) * dy) / lenSq, 0, 1) : 0;
        const cx = x1 + t * dx, cy = y1 + t * dy;
        const ox = bx - cx, oy = by - cy;
        const distSq = ox * ox + oy * oy;
        if (distSq < r * r) {
            const dist = Math.sqrt(distSq);
            if (dist > 0.0001) return { pen: r - dist, nx: ox / dist, ny: oy / dist, cx, cy };
            const segLen = Math.sqrt(lenSq) || 1;
            let nx = -dy / segLen, ny = dx / segLen;
            if ((px - cx) * nx + (py - cy) * ny < 0) { nx = -nx; ny = -ny; }
            return { pen: r, nx, ny, cx, cy };
        }

        const cross = segmentsIntersect(px, py, bx, by, x1, y1, x2, y2);
        if (cross) {
            const segLen = Math.sqrt(lenSq) || 1;
            let nx = -dy / segLen, ny = dx / segLen;
            if ((px - cross.ix) * nx + (py - cross.iy) * ny < 0) { nx = -nx; ny = -ny; }
            const backDist = (bx - cross.ix) * nx + (by - cross.iy) * ny;
            return { pen: r - backDist, nx, ny, cx: cross.ix, cy: cross.iy };
        }
        return null;
    }

    function getSnowballUIRects() {
        const rects = [];
        if (sidePanelRect) rects.push({ id: '__sidepanel__', rect: sidePanelRect, surf: null });
        for (let s = 0; s < surfaceOrder.length; s++) {
            const surf = surfaceOrder[s];
            if (surf.kind === 'bottom' || surf.kind === 'plaque' || surf.boxH < 10) continue;
            rects.push({ id: surf.id, rect: { x: surf.x, y: surf.y, w: surf.w, h: surf.boxH }, surf });
        }
        return rects;
    }

    function collideSnowballWithRect(sb, r, surf) {
        const topLift = (surf && sb.x >= surf.x && sb.x <= surf.x + surf.w)
            ? getSurfaceHeightAt(surf, sb.x) * 0.65 : 0;
        const ry = r.y - topLift, rh = r.h + topLift;
        const cx = clamp(sb.x, r.x, r.x + r.w), cy = clamp(sb.y, ry, ry + rh);
        const dx = sb.x - cx, dy = sb.y - cy, distSq = dx * dx + dy * dy;
        if (distSq >= sb.r * sb.r) return null;
        let nx = 0, ny = -1, pen = 0;
        if (distSq > 0.0001) {
            const d = Math.sqrt(distSq);
            nx = dx / d; ny = dy / d; pen = sb.r - d;
        } else {
            const dT = sb.y - ry, dB = (ry + rh) - sb.y, dL = sb.x - r.x, dR = (r.x + r.w) - sb.x;
            const m = Math.min(dT, dB, dL, dR);
            if (m === dT) { nx = 0; ny = -1; pen = sb.r + dT; }
            else if (m === dB) { nx = 0; ny = 1; pen = sb.r + dB; }
            else if (m === dL) { nx = -1; ny = 0; pen = sb.r + dL; }
            else { nx = 1; ny = 0; pen = sb.r + dR; }
        }
        return { nx, ny, pen, cx, cy, onSnow: topLift >= 2.5 && ny < -0.5 };
    }

    function resolveSnowballImpact(sb, nx, ny, pen, hitSurf, hitX, hitY, isSoftSnow, subDt) {

        sb.x += nx * pen;
        sb.y += ny * pen;

        const vn = -(sb.vx * nx + sb.vy * ny);
        if (vn <= 0) return false;

        if (sb.snowmanRole === 'base' && vn > (isSoftSnow ? 430 : 370)) {
            return true;
        }
        const shatterThreshold = isSoftSnow ? SHATTER_SNOW_SPEED : SHATTER_HARD_SPEED;
        if (vn > shatterThreshold || sb.health <= 0.05) {
            spawnSnowBurst(hitX, hitY, nx, ny, burstCountForRadius(sb.r), clamp(vn / 460, 0.75, 1.8), hitSurf, sb.onModal);
            return true;
        }

        const tx = -ny, ty = nx;
        const vt = sb.vx * tx + sb.vy * ty;
        const isSliding = vn < 60;

        const restitution = isSoftSnow ? 0.0 : (isSliding ? 0.0 : 0.34);
        const friction = isSliding
            ? Math.pow(isSoftSnow ? 0.16 : 0.88, Math.max(0.001, subDt || 0.016))
            : (isSoftSnow ? 0.70 : 0.95);
        let newVn = vn * restitution;
        if (newVn < 22) newVn = 0;

        sb.vx = nx * newVn + tx * vt * friction;
        sb.vy = ny * newVn + ty * vt * friction;
        sb.rotSpeed = vt / Math.max(4, sb.r);

        if (vn > 75) {
            sb.squash = clamp(vn / 480, 0.06, 0.28);
            sb.squashAngle = Math.atan2(ny, nx);
        }
        if (vn > 190) {
            sb.health -= clamp((vn - 170) / 480, 0.08, 0.45);
        }
        if (vn > 140 && !isSoftSnow) {
            spawnSnowBurst(hitX, hitY, nx, ny, 4 + Math.floor(vn / 110), 0.42, null, sb.onModal);
        }

        if (newVn === 0 && ny <= -0.985 && Math.hypot(sb.vx, sb.vy) < 10) {
            sb.stillTimer = (sb.stillTimer || 0) + (subDt || 0.016);
            if (sb.stillTimer >= 0.45) {
                sb.vx = 0; sb.vy = 0; sb.rotSpeed = 0;
                sb.asleep = true;
                sb.restingOnId = hitSurf ? hitSurf.id : null;
            }
        } else {
            sb.stillTimer = 0;
        }
        return false;
    }

    function updateSnowmen() {
        const hadSnowman = new Set();
        for (let i = 0; i < snowballs.length; i++) {
            if (snowballs[i].snowmanRole === 'head') hadSnowman.add(snowballs[i]);
            snowballs[i].snowmanRole = null;
        }
        for (let i = 0; i < snowballs.length; i++) {
            const head = snowballs[i];
            const torso = head.stackParent;
            if (!torso || !snowballs.includes(torso)) continue;
            const base = torso.stackParent;
            if (!base || !snowballs.includes(base)) continue;
            if (base.r > torso.r + 1.5 && torso.r > head.r + 1.5) {
                base.snowmanRole = 'base';
                torso.snowmanRole = 'torso';
                head.snowmanRole = 'head';
                if (!hadSnowman.has(head)) {
                    spawnSnowBurst(head.x, head.y - head.r * 0.4, 0, -1, 10, 0.42, null, head.onModal);
                }
            }
        }
    }

    function releaseStackChildren(parentBall) {
        let released = false;
        for (let k = 0; k < snowballs.length; k++) {
            if (snowballs[k].stackParent === parentBall) {
                snowballs[k].stackParent = null;
                snowballs[k].asleep = false;
                snowballs[k].stillTimer = 0;
                released = true;
            }
        }
        return released;
    }

    function getSnowmanGroup(ball) {
        if (!ball || !ball.snowmanRole) return null;
        let base = ball;
        while (base.stackParent && base.stackParent.snowmanRole) base = base.stackParent;
        const torso = snowballs.find(sb => sb.stackParent === base && sb.snowmanRole === 'torso');
        const head = torso ? snowballs.find(sb => sb.stackParent === torso && sb.snowmanRole === 'head') : null;
        if (!torso || !head) return null;
        return [base, torso, head];
    }

    function explodeSnowmanGroup(group, extraBall) {
        const toRemove = new Set(group);
        if (extraBall) toRemove.add(extraBall);
        for (const sb of toRemove) {
            spawnSnowBurst(sb.x, sb.y, (Math.random() - 0.5) * 0.6, -0.8, Math.round(burstCountForRadius(sb.r) * 1.35), 1.25, null, sb.onModal);
        }
        for (let k = snowballs.length - 1; k >= 0; k--) {
            if (toRemove.has(snowballs[k])) snowballs.splice(k, 1);
        }
    }

    function syncStackedPositions() {

        for (let pass = 0; pass < 2; pass++) {
            for (let i = 0; i < snowballs.length; i++) {
                const sb = snowballs[i];
                const p = sb.stackParent;
                if (!p) continue;
                sb.x = p.x + (sb.stackOffsetX || 0);
                sb.y = p.y + (sb.stackOffsetY || 0);
            }
        }
    }

    function clampSnowballToBounds(sb, bottomSurf) {
        if (sb.x < sb.r) { sb.x = sb.r; if (sb.vx < 0) sb.vx = 0; }
        else if (sb.x > viewW - sb.r) { sb.x = viewW - sb.r; if (sb.vx > 0) sb.vx = 0; }
        const driftH = bottomSurf ? getSurfaceHeightAt(bottomSurf, sb.x) : 0;
        const embed = driftH > 2 ? Math.min(sb.r * 0.22, driftH * 0.45) : 0;
        const floorY = viewH - driftH + embed;
        if (sb.y + sb.r > floorY) {
            sb.y = floorY - sb.r;
            if (sb.vy > 0) sb.vy = 0;
        }
    }

    function resolveSnowballPairs(bottomSurf) {
        let stackChanged = false;
        for (let i = snowballs.length - 1; i >= 0; i--) {
            const a = snowballs[i];
            if (!a) continue;
            for (let j = i - 1; j >= 0; j--) {
                const b = snowballs[j];
                if (!b) continue;
                if (a.stackParent === b || b.stackParent === a) continue;
                if (a.asleep && b.asleep) continue;
                const dx = b.x - a.x, dy = b.y - a.y;
                const sumR = a.r + b.r;
                const dSq = dx * dx + dy * dy;
                if (dSq >= sumR * sumR) continue;

                const d = Math.sqrt(dSq) || 0.001;
                const nx = dx / d, ny = dy / d;
                const pen = sumR - d;

                const top = a.y <= b.y ? a : b;
                const bot = a.y <= b.y ? b : a;
                const sdx = top.x - bot.x, sdy = top.y - bot.y;
                const sd = Math.sqrt(sdx * sdx + sdy * sdy) || 0.001;
                const snx = sdx / sd, sny = sdy / sd;
                const relVnTop = (top.vx - bot.vx) * snx + (top.vy - bot.vy) * sny;
                const topImpact = Math.max(0, -relVnTop);
                const botStackDepth = bot.stackParent ? (bot.stackParent.stackParent ? 3 : 2) : 1;
                const botHasChild = snowballs.some(sb => sb.stackParent === bot);
                if (!!top.onModal === !!bot.onModal && bot.asleep && !top.stackParent &&
                    botStackDepth < 3 && !botHasChild &&
                    top.r < bot.r - 1.2 && sny < -0.82 &&
                    Math.abs(sdx) / sumR <= 0.27 && topImpact < 320) {
                    const nestle = Math.min(top.r * 0.2, 4.0);
                    const targetDist = bot.r + top.r - nestle;
                    top.x = bot.x + snx * targetDist;
                    top.y = bot.y + sny * targetDist;
                    top.vx = 0; top.vy = 0; top.rotSpeed = 0;
                    top.asleep = true; top.stillTimer = 0;
                    top.restingOnId = null;
                    top.stackParent = bot;
                    top.stackOffsetX = top.x - bot.x;
                    top.stackOffsetY = top.y - bot.y;
                    top.squash = 0.08;
                    top.squashAngle = Math.atan2(sny, snx);
                    spawnSnowBurst(bot.x + snx * bot.r, bot.y + sny * bot.r, snx, sny, 3, 0.28, null, top.onModal);
                    stackChanged = true;
                    continue;
                }

                const relVn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
                const impact = Math.max(0, -relVn);

                const smA = a.snowmanRole ? getSnowmanGroup(a) : null;
                const smB = b.snowmanRole ? getSnowmanGroup(b) : null;
                if (smA || smB) {
                    const smGroup = smA || smB;
                    const attacker = smA ? b : a;
                    const sameSnowman = smA && smB && smA[0] === smB[0];
                    if (sameSnowman) continue;
                    if (impact > 180) {
                        explodeSnowmanGroup(smGroup, attacker);
                        stackChanged = true;
                        i = snowballs.length;
                        break;
                    }

                    if (attacker && !attacker.snowmanRole) {
                        const attDir = attacker === b ? 1 : -1;
                        attacker.x += attDir * nx * pen;
                        attacker.y += attDir * ny * pen;
                        if (relVn < 0) {
                            attacker.vx += attDir * (-1.35 * relVn) * nx;
                            attacker.vy += attDir * (-1.35 * relVn) * ny;
                        }
                        if (gustTimer <= 0) clampSnowballToBounds(attacker, bottomSurf);
                    }
                    continue;
                }

                const invMa = 1 / (a.r * a.r), invMb = 1 / (b.r * b.r);
                const invSum = invMa + invMb;

                a.x -= nx * pen * (invMa / invSum);
                a.y -= ny * pen * (invMa / invSum);
                b.x += nx * pen * (invMb / invSum);
                b.y += ny * pen * (invMb / invSum);
                if (gustTimer <= 0) {
                    clampSnowballToBounds(a, bottomSurf);
                    clampSnowballToBounds(b, bottomSurf);
                }

                if (relVn >= 0) continue;

                if (impact > SNOWBALL_PAIR_SHATTER) {
                    const mx = (a.x + b.x) * 0.5, my = (a.y + b.y) * 0.5;
                    spawnSnowBurst(mx, my, -nx, -ny, burstCountForRadius(a.r), 1.15, null, a.onModal);
                    spawnSnowBurst(mx, my, nx, ny, burstCountForRadius(b.r), 1.15, null, b.onModal);
                    releaseStackChildren(a);
                    releaseStackChildren(b);
                    snowballs.splice(i, 1);
                    snowballs.splice(j, 1);
                    stackChanged = true;
                    i--;
                    break;
                }

                if (impact > 60) {
                    a.asleep = false; b.asleep = false;
                    a.restingOnId = null; b.restingOnId = null;
                }
                if (impact > 240) {
                    if (a.stackParent || b.stackParent) { a.stackParent = null; b.stackParent = null; stackChanged = true; }
                    if (releaseStackChildren(a) || releaseStackChildren(b)) stackChanged = true;
                }

                const restitution = 0.34;
                const imp = (-(1 + restitution) * relVn) / invSum;
                a.vx -= imp * invMa * nx;
                a.vy -= imp * invMa * ny;
                b.vx += imp * invMb * nx;
                b.vy += imp * invMb * ny;

                if (impact > 90) {
                    const sq = clamp(impact / 420, 0.08, 0.25);
                    a.squash = sq; a.squashAngle = Math.atan2(ny, nx);
                    b.squash = sq; b.squashAngle = Math.atan2(-ny, -nx);
                    const mx = (a.x + b.x) * 0.5, my = (a.y + b.y) * 0.5;
                    spawnSnowBurst(mx, my, 0, -1, 3, 0.35, null);
                }
            }
        }
        if (stackChanged) updateSnowmen();
    }

    function updateSnowballs(dt) {

        const camSig = getCameraSignature();
        if (camSig !== lastCamSig) {
            if (lastCamSig !== '') wakeAllSnowballsOnCanvas();
            lastCamSig = camSig;
        }

        if (moldingBall && !moldingIsRegrab && moldingSourceSurf && moldingBall.r < SNOWBALL_MAX_RADIUS) {
            const s = moldingSourceSurf;
            if (moldingBall.x >= s.x - 16 && moldingBall.x <= s.x + s.w + 16 &&
                Math.abs(moldingBall.y - getSurfaceTopYAt(s, moldingBall.x)) < 44) {
                const taken = carveSurfaceSnow(s, moldingBall.x, 12, dt * 12);
                if (taken > 0.01) moldingBall.r = Math.min(SNOWBALL_MAX_RADIUS, Math.sqrt(moldingBall.r * moldingBall.r + taken * 1.1));
            }
        }
        if (snowballs.length === 0) return;

        let hasAwake = false;
        for (let i = 0; i < snowballs.length; i++) {
            const sb = snowballs[i];
            if (!sb.asleep) { hasAwake = true; break; }
            if (gustTimer > 0) { hasAwake = true; break; }
        }
        let uiRects = hasAwake ? getSnowballUIRects() : null;
        let geom = hasAwake ? getSightObjectsGeometry() : null;
        const bottomSurf = getBottomSurface();
        let segments = geom ? geom.segments : [];
        let quads = geom ? geom.quads : [];
        let circles = geom ? geom.circles : [];

        for (let i = snowballs.length - 1; i >= 0; i--) {
            const sb = snowballs[i];
            sb.life += dt;
            sb.squash = Math.max(0, sb.squash - dt * 2.8);
            sb.rot += sb.rotSpeed * dt;

            if (state.melt && sb.asleep && sb.life > 70 && !sb.stackParent && !sb.snowmanRole) {
                sb.r -= dt * 0.45;
                if (sb.r < 3) { snowballs.splice(i, 1); continue; }
            }
            if (sb.asleep) {
                if (gustTimer > 0) {
                    sb.asleep = false; sb.restingOnId = null; sb.stackParent = null; sb.snowmanRole = null;
                    sb.vx += gustDirX * 420; sb.vy -= 120;
                } else if (sb.stackParent) {
                    if (!snowballs.includes(sb.stackParent)) {
                        sb.stackParent = null; sb.asleep = false; sb.stillTimer = 0; sb.snowmanRole = null;
                    }
                } else if (sb.restingOnId) {
                    const s = surfaces.get(sb.restingOnId);
                    if (!s) {
                        sb.asleep = false; sb.restingOnId = null; sb.stillTimer = 0;
                    } else {
                        const driftH = getSurfaceHeightAt(s, sb.x);
                        const idx = clamp(Math.floor((sb.x - s.x) / CELL), 0, s.cols - 1);
                        const isBot = s.kind === 'bottom';
                        const embed = (isBot && driftH > 2) ? Math.min(sb.r * 0.22, driftH * 0.45) : 0;
                        const surfaceY = (isBot ? viewH : s.y + s.cornerDrops[idx]) - (isBot ? driftH : driftH * 0.65) + embed;
                        if (surfaceY - (sb.y + sb.r) > 2.0) {
                            sb.asleep = false;
                            sb.stillTimer = 0;
                        }
                    }
                }
                if (sb.asleep) continue;
                if (!uiRects) {
                    uiRects = getSnowballUIRects();
                    geom = getSightObjectsGeometry();
                    segments = geom.segments; quads = geom.quads; circles = geom.circles;
                }
            }

            if (sb.ignoreIds && sb.ignoreIds.size > 0) {
                for (let u = 0; u < uiRects.length; u++) {
                    const ur = uiRects[u];
                    if (!sb.ignoreIds.has(ur.id)) continue;
                    const rr = ur.rect;
                    if (sb.x + sb.r < rr.x || sb.x - sb.r > rr.x + rr.w || sb.y + sb.r < rr.y || sb.y - sb.r > rr.y + rr.h) {
                        sb.ignoreIds.delete(ur.id);
                    }
                }
            }

            sb.vy += GRAVITY_SNOWBALL * dt;
            sb.vx += effWindX * 70 * dt;
            sb.vx *= Math.pow(0.95, dt);
            sb.vy *= Math.pow(0.985, dt);

            const speed = Math.hypot(sb.vx, sb.vy);
            const steps = clamp(Math.ceil((speed * dt) / Math.max(2, sb.r * 0.3)), 1, 24);
            const subDt = dt / steps;
            let shattered = false;
            let frameHits = 0;
            let frameHitNormals = [];

            for (let st = 0; st < steps && !shattered; st++) {
                const prevX = sb.x, prevY = sb.y;
                sb.x += sb.vx * subDt;
                sb.y += sb.vy * subDt;

                if (sb.x - sb.r < 0) { frameHits++; frameHitNormals.push([1, 0]); shattered = resolveSnowballImpact(sb, 1, 0, sb.r - sb.x, null, 0, sb.y, false, subDt); }
                else if (sb.x + sb.r > viewW) { frameHits++; frameHitNormals.push([-1, 0]); shattered = resolveSnowballImpact(sb, -1, 0, sb.x + sb.r - viewW, null, viewW, sb.y, false, subDt); }
                if (shattered) break;

                const driftH = bottomSurf ? getSurfaceHeightAt(bottomSurf, sb.x) : 0;
                const embed = driftH > 2 ? Math.min(sb.r * 0.22, driftH * 0.45) : 0;
                const floorY = viewH - driftH + embed;
                if (sb.y + sb.r > floorY) {
                    const hitVn = sb.vy;
                    frameHits++; frameHitNormals.push([0, -1]);
                    shattered = resolveSnowballImpact(sb, 0, -1, (sb.y + sb.r) - floorY, bottomSurf, sb.x, floorY, driftH >= 2, subDt);
                    if (driftH > 2 && hitVn > 150 && !shattered) {
                        carveSurfaceSnow(bottomSurf, sb.x, sb.r * 1.1, clamp(hitVn / 220, 0.5, 2.2));
                    }
                    if (sb.asleep) break;
                }
                if (shattered) break;

                for (let u = 0; u < uiRects.length; u++) {
                    const ur = uiRects[u];
                    if (sb.ignoreIds && sb.ignoreIds.has(ur.id)) continue;
                    const hit = collideSnowballWithRect(sb, ur.rect, ur.surf);
                    if (hit) {
                        frameHits++; frameHitNormals.push([hit.nx, hit.ny]);
                        shattered = resolveSnowballImpact(sb, hit.nx, hit.ny, hit.pen, ur.surf && hit.ny < -0.5 ? ur.surf : null, hit.cx, hit.cy, hit.onSnow, subDt);
                        if (shattered || sb.asleep) break;
                    }
                }
                if (shattered || sb.asleep) break;

                const behindSidePanel = sidePanelRect && isPointInRect(sb.x, sb.y, sidePanelRect);
                if (!behindSidePanel) {
                    const sweepMinX = Math.min(prevX, sb.x) - sb.r;
                    const sweepMaxX = Math.max(prevX, sb.x) + sb.r;
                    const sweepMinY = Math.min(prevY, sb.y) - sb.r;
                    const sweepMaxY = Math.max(prevY, sb.y) + sb.r;
                    const gx0 = Math.floor(sweepMinX / GRID_CELL), gx1 = Math.floor(sweepMaxX / GRID_CELL);
                    const gy0 = Math.floor(sweepMinY / GRID_CELL), gy1 = Math.floor(sweepMaxY / GRID_CELL);

                    if (cirGrid) {
                        for (let gy = gy0; gy <= gy1 && !shattered && !sb.asleep; gy++) {
                            for (let gx = gx0; gx <= gx1 && !shattered && !sb.asleep; gx++) {
                                const bucket = cirGrid.get(gridKey(gx, gy));
                                if (!bucket) continue;
                                for (let bi = 0; bi < bucket.length; bi++) {
                                    const cir = circles[bucket[bi]];
                                    const dx = sb.x - cir.x, dy = sb.y - cir.y, sumR = sb.r + cir.r;
                                    const dSq = dx * dx + dy * dy;
                                    if (dSq >= sumR * sumR) continue;
                                    const d = Math.sqrt(dSq) || 0.001;
                                    const nx = dx / d, ny = dy / d;
                                    frameHits++; frameHitNormals.push([nx, ny]);
                                    shattered = resolveSnowballImpact(sb, nx, ny, sumR - d, null, cir.x + nx * cir.r, cir.y + ny * cir.r, false, subDt);
                                    if (shattered || sb.asleep) break;
                                }
                            }
                        }
                    }
                    if (shattered || sb.asleep) break;

                    if (segGrid) {
                        for (let gy = gy0; gy <= gy1 && !shattered && !sb.asleep; gy++) {
                            for (let gx = gx0; gx <= gx1 && !shattered && !sb.asleep; gx++) {
                                const bucket = segGrid.get(gridKey(gx, gy));
                                if (!bucket) continue;
                                for (let bi = 0; bi < bucket.length; bi++) {
                                    const seg = segments[bucket[bi]];
                                    if (sweepMaxX < Math.min(seg.x1, seg.x2) || sweepMinX > Math.max(seg.x1, seg.x2)) continue;
                                    if (sweepMaxY < Math.min(seg.y1, seg.y2) || sweepMinY > Math.max(seg.y1, seg.y2)) continue;
                                    const hit = circleVsSegmentSwept(prevX, prevY, sb.x, sb.y, sb.r, seg.x1, seg.y1, seg.x2, seg.y2);
                                    if (hit) {
                                        frameHits++; frameHitNormals.push([hit.nx, hit.ny]);
                                        shattered = resolveSnowballImpact(sb, hit.nx, hit.ny, hit.pen, null, hit.cx, hit.cy, false, subDt);
                                        if (shattered || sb.asleep) break;
                                    }
                                }
                            }
                        }
                    }
                    if (shattered || sb.asleep) break;

                    if (quadGrid) {
                        for (let gy = gy0; gy <= gy1 && !shattered && !sb.asleep; gy++) {
                            for (let gx = gx0; gx <= gx1 && !shattered && !sb.asleep; gx++) {
                                const bucket = quadGrid.get(gridKey(gx, gy));
                                if (!bucket) continue;
                                for (let bi = 0; bi < bucket.length; bi++) {
                                    const qd = quads[bucket[bi]];
                                    if (sb.x < qd.minX || sb.x > qd.maxX || sb.y < qd.minY || sb.y > qd.maxY) continue;
                                    if (!pointInPolygon(sb.x, sb.y, qd.pts)) continue;
                                    let best = null;
                                    for (let e = 0; e < 4; e++) {
                                        const a = qd.pts[e], b = qd.pts[(e + 1) & 3];
                                        const hit = circleVsSegmentSwept(prevX, prevY, sb.x, sb.y, 999, a.x, a.y, b.x, b.y);
                                        if (hit) {
                                            const distE = 999 - hit.pen;
                                            if (!best || distE < best.dist) best = { dist: distE, nx: -hit.nx, ny: -hit.ny, cx: hit.cx, cy: hit.cy };
                                        }
                                    }
                                    if (best) {
                                        frameHits++; frameHitNormals.push([best.nx, best.ny]);
                                        shattered = resolveSnowballImpact(sb, best.nx, best.ny, best.dist + sb.r, null, best.cx, best.cy, false, subDt);
                                        if (shattered || sb.asleep) break;
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if (!shattered && !sb.asleep && frameHits >= 2) {
                let opposed = false;
                for (let n1 = 0; n1 < frameHitNormals.length && !opposed; n1++) {
                    for (let n2 = n1 + 1; n2 < frameHitNormals.length; n2++) {
                        if (frameHitNormals[n1][0] * frameHitNormals[n2][0] + frameHitNormals[n1][1] * frameHitNormals[n2][1] < -0.55) {
                            opposed = true; break;
                        }
                    }
                }
                if (opposed || frameHits >= 12) {
                    sb.pinchTimer = (sb.pinchTimer || 0) + dt;
                    if (sb.pinchTimer > 0.14 || frameHits >= 18) {
                        spawnSnowBurst(sb.x, sb.y, 0, -1, burstCountForRadius(sb.r), 0.95, null, sb.onModal);
                        shattered = true;
                    }
                } else {
                    sb.pinchTimer = 0;
                }
            } else {
                sb.pinchTimer = 0;
            }

            if (shattered || sb.y > viewH + 140 || sb.x < -140 || sb.x > viewW + 140) {
                const smGroup = shattered && sb.snowmanRole ? getSnowmanGroup(sb) : null;
                if (smGroup) {
                    explodeSnowmanGroup(smGroup);
                    i = Math.min(i, snowballs.length);
                } else {
                    snowballs.splice(i, 1);
                }
            }
        }

        syncStackedPositions();

        if (snowballs.length > 1) resolveSnowballPairs(bottomSurf);
    }

    function stepSimulation(dt) {
        frameCount++;
        updateWind(dt);

        const nowMs = performance.now();
        if (surfacesDirty || isDraggingUI || nowMs < panelAnimatingUntil || nowMs - lastSurfaceSync > 160) {
            syncSurfaces(dt);
            lastSurfaceSync = nowMs;
            surfacesDirty = false;
        }

        if (clearPauseTimer > 0) {
            clearPauseTimer = Math.max(0, clearPauseTimer - dt);
        } else {
            const targetAmbient = getTargetAmbientFlakes();
            let ambientCount = 0;
            for (let i = 0; i < particles.length; i++) if (particles[i].kind === 0) ambientCount++;
            if (ambientCount < targetAmbient && particles.length < MAX_TOTAL_PARTICLES) {
                const missing = targetAmbient - ambientCount;
                const spawnRate = clamp(targetAmbient * 0.35 + missing * 0.55, 16, 260);
                spawnAccumulator += dt * spawnRate;
                let spawned = 0;
                while (spawnAccumulator >= 1 && spawned < 18 && particles.length < MAX_TOTAL_PARTICLES) {
                    spawnAmbientFlake(true);
                    spawnAccumulator -= 1;
                    spawned++;
                }
            }
        }

        const curWinX = window.screenX || 0, curWinY = window.screenY || 0;
        const dwX = curWinX - prevWinX, dwY = curWinY - prevWinY;
        prevWinX = curWinX; prevWinY = curWinY;
        if ((dwX !== 0 || dwY !== 0) && Math.abs(dwX) < 300 && Math.abs(dwY) < 300) {
            const kickX = clamp(-dwX * 14, -420, 420);
            const kickY = clamp(-dwY * 14, -420, 420);
            for (let i = 0; i < particles.length; i++) {
                const p = particles[i];
                if (p.kind === 2) continue;
                const depth = 0.55 + p.r * 0.25;
                p.vx += kickX * depth;
                p.vy += kickY * depth;

                p.x -= dwX * 0.28 * depth;
                p.y -= dwY * 0.28 * depth;
            }
            const winSpeed = Math.hypot(dwX, dwY);
            if (winSpeed > 4) {
                const ballKickX = clamp(-dwX * 18, -560, 560);
                const ballKickY = clamp(-dwY * 18, -560, 560);
                for (let b = 0; b < snowballs.length; b++) {
                    const sb = snowballs[b];
                    sb.asleep = false; sb.restingOnId = null; sb.stillTimer = 0;
                    sb.vx += ballKickX;
                    sb.vy += ballKickY;
                }
            }
            if (winSpeed > 10 && gustTimer <= 0) {
                const shedRatio = clamp((winSpeed - 8) / 140, 0.04, 0.25);
                for (let s = 0; s < surfaceOrder.length; s++) {
                    const surf = surfaceOrder[s];
                    if (surf.maxHeight > 2.2) shedSurfaceSnow(surf, shedRatio, kickX * 0.45, kickY * 0.35);
                }
            }
        }

        const surfCount = surfaceOrder.length;
        for (let i = particles.length - 1; i >= 0; i--) {
            const p = particles[i], prevY = p.y;
            if (p.kind === 0) {
                p.swayPhase += p.swayFreq * dt;
                const targetVx = effWindX * WIND_FORCE_PX * (0.5 + p.r * 0.2) + Math.sin(p.swayPhase) * p.swayAmp;
                const targetVy = 36 + p.r * 24 + effWindY * 90;
                p.vx += (targetVx - p.vx) * Math.min(1, dt * 2.5);
                p.vy += (Math.max(16, targetVy) - p.vy) * Math.min(1, dt * 2.0);
            } else if (p.kind === 1) {
                p.vy += 380 * dt;
                p.vx += effWindX * 140 * dt;
                p.vx *= Math.pow(0.55, dt);
            } else {

                p.vx += gustDirX * 920 * dt;
                p.vy += (p.swayFreq - 1.8) * 140 * dt - 18 * dt;
                if (p.vy > 25) p.vy = 25;
            }
            p.x += p.vx * dt;
            p.y += p.vy * dt;

            if (p.kind === 0 && gustTimer <= 0) {
                if (p.x < -80) p.x = viewW + 40;
                else if (p.x > viewW + 80) p.x = -40;
            }
            if (p.y > viewH + 30 || p.y < -120 || p.x < -160 || p.x > viewW + 160) {
                particles[i] = particles[particles.length - 1]; particles.pop(); continue;
            }

            if (p.vy > 0 && gustTimer <= 0 && p.kind !== 2) {
                let landed = false;
                for (let s = surfCount - 1; s >= 0; s--) {
                    const surf = surfaceOrder[s];
                    if (p.x < surf.x || p.x > surf.x + surf.w) continue;
                    if (surf.clipRect && (p.x < surf.clipRect.x || p.x > surf.clipRect.x + surf.clipRect.w || surf.y < surf.clipRect.y || surf.y > surf.clipRect.y + surf.clipRect.h)) continue;
                    if (p.passedIds && p.passedIds.has(surf.id)) continue;
                    const surfTop = getSurfaceTopYAt(surf, p.x);
                    if (prevY <= surfTop + 4 && p.y >= surfTop - 1) {
                        let stickChance = 1.0, mass = p.r * 0.6;
                        if (p.kind === 0) {
                            if (surf.kind === 'modal') { stickChance = 0.88; mass = p.r * 1.15; }
                            else if (surf.kind === 'plaque') { stickChance = 0.36; mass = p.r * 0.65; }
                            else if (surf.kind === 'button') { stickChance = 0.52; mass = p.r * 0.85; }
                            else if (surf.kind === 'bottom') { stickChance = 0.96; mass = p.r * 1.45; }
                            else { stickChance = 0.72; mass = p.r * 1.1; }
                        } else {
                            mass = p.r * 1.35;
                            if (surf.kind === 'plaque') mass *= 0.65;
                        }
                        if (Math.random() < stickChance) {
                            depositSnow(surf, p.x, mass);
                            landed = true;
                            break;
                        } else if (surf.kind !== 'bottom') {

                            if (!p.passedIds) p.passedIds = new Set();
                            p.passedIds.add(surf.id);
                        }
                    }
                }
                if (landed) { particles[i] = particles[particles.length - 1]; particles.pop(); }
            }
        }

        const windMag = Math.hypot(effWindX, effWindY);
        const absWindX = Math.abs(effWindX);
        const windDriftDir = effWindX >= 0 ? 1 : -1;
        for (let s = 0; s < surfCount; s++) {
            const surf = surfaceOrder[s];
            const h = surf.heights, cols = surf.cols, prof = surf.capProfile, cfg = getCapConfig(surf.kind);
            let maxH = 0;

            if (gustTimer > 0) {
                if (surf.maxHeight > 0.05) {
                    const p = clamp(1 - gustTimer / GUST_DURATION, 0, 1);
                    const sweepEdge = gustDirX > 0 ? p * 1.35 : (1 - p * 1.35);
                    for (let i = 0; i < cols; i++) {
                        const v = h[i];
                        if (v <= 0.01) { h[i] = 0; continue; }
                        const normX = cols > 1 ? i / (cols - 1) : 0.5;
                        const exposed = gustDirX > 0 ? (sweepEdge - normX) : (normX - sweepEdge);
                        if (exposed <= -0.18) continue;
                        const erodeFrac = clamp((exposed + 0.18) * 5.2, 0.55, 1.0);
                        const taken = Math.min(v, v * erodeFrac * Math.min(1, 9.5 * dt) + 8.0 * erodeFrac * dt);
                        h[i] = Math.max(0, v - taken);
                        if (taken > 0.06 && Math.random() < Math.min(0.75, dt * (surf.kind === 'bottom' ? 32 : 18))) {
                            const sx = surf.x + (i + 0.5) * (surf.w / cols);
                            const sy = getSurfaceBaseYAtIndex(surf, i) - h[i];
                            spawnParticle({
                                x: sx, y: sy,
                                vx: gustDirX * (130 + Math.random() * 170),
                                vy: -15 - Math.random() * 150,
                                r: 0.75 + Math.random() * 0.95,
                                alpha: 0.70 + Math.random() * 0.25,
                                kind: 2,
                                front: surf.kind === 'modal' || surf.kind === 'bottom'
                            }, true);
                        }
                    }
                    recomputeSurfaceMax(surf);
                }
                continue;
            }

            const maxDiff = surf.kind === 'bottom' ? 2.4 : 2.0;
            for (let i = 0; i < cols - 1; i++) {
                const diff = h[i] - h[i + 1];
                if (diff > maxDiff) { const m = (diff - maxDiff) * 0.18; h[i] -= m; h[i + 1] += m; }
                else if (diff < -maxDiff) { const m = (-diff - maxDiff) * 0.18; h[i] += m; h[i + 1] -= m; }
            }

            if (absWindX > 0.35 && surf.maxHeight > 1.5) {
                const shiftRate = Math.min(0.14, (absWindX - 0.3) * 1.1 * dt);
                const isFloating = surf.kind !== 'bottom';
                if (windDriftDir > 0) {

                    if (isFloating && h[cols - 1] > 0.3) {
                        const blown = h[cols - 1] * Math.min(0.35, shiftRate * 2.2);
                        h[cols - 1] -= blown;
                        const rate = (surf.kind === 'island' || surf.kind === 'modal') ? 10 : 4;
                        if (blown > 0.08 && particles.length < MAX_TOTAL_PARTICLES && Math.random() < dt * rate) {
                            spawnParticle({ x: surf.x + surf.w, y: getSurfaceBaseYAtIndex(surf, cols - 1) - h[cols - 1], vx: effWindX * 95 + Math.random() * 25, vy: -8 + Math.random() * 22, r: 1.0 + Math.random() * 0.8, alpha: 0.78, kind: 1, front: surf.kind === 'modal' });
                        }
                    }
                    for (let i = cols - 2; i >= 0; i--) {
                        if (h[i] > 1.0) {
                            const capNext = cfg.maxCap * prof[i + 1];
                            const room = Math.max(0, capNext - h[i + 1]);
                            const m = Math.min(h[i] * shiftRate, room);
                            if (m > 0) { h[i] -= m; h[i + 1] += m; }
                        }
                    }
                } else {

                    if (isFloating && h[0] > 0.3) {
                        const blown = h[0] * Math.min(0.35, shiftRate * 2.2);
                        h[0] -= blown;
                        const rate = (surf.kind === 'island' || surf.kind === 'modal') ? 10 : 4;
                        if (blown > 0.08 && particles.length < MAX_TOTAL_PARTICLES && Math.random() < dt * rate) {
                            spawnParticle({ x: surf.x, y: getSurfaceBaseYAtIndex(surf, 0) - h[0], vx: effWindX * 95 - Math.random() * 25, vy: -8 + Math.random() * 22, r: 1.0 + Math.random() * 0.8, alpha: 0.78, kind: 1, front: surf.kind === 'modal' });
                        }
                    }
                    for (let i = 1; i < cols; i++) {
                        if (h[i] > 1.0) {
                            const capNext = cfg.maxCap * prof[i - 1];
                            const room = Math.max(0, capNext - h[i - 1]);
                            const m = Math.min(h[i] * shiftRate, room);
                            if (m > 0) { h[i] -= m; h[i - 1] += m; }
                        }
                    }
                }
            }

            if (surf.kind !== 'bottom') {
                const last = cols - 1;
                const spillRate = (surf.kind === 'island' || surf.kind === 'modal') ? 4 : 2;
                const checkEnds = [
                    { idx: 0, x: surf.x, vx: -18 - Math.random() * 14, limit: 2.2 },
                    { idx: last, x: surf.x + surf.w, vx: 18 + Math.random() * 14, limit: 2.2 }
                ];
                for (let e = 0; e < 2; e++) {
                    const ec = checkEnds[e];
                    if (h[ec.idx] > ec.limit) {
                        const spill = Math.min(h[ec.idx], (h[ec.idx] - ec.limit) * Math.min(1, 5.5 * dt));
                        h[ec.idx] -= spill;
                        if (spill > 0.06 && particles.length < MAX_TOTAL_PARTICLES && Math.random() < dt * spillRate)
                            spawnParticle({ x: ec.x, y: getSurfaceBaseYAtIndex(surf, ec.idx) - h[ec.idx], vx: ec.vx, vy: 12, r: 1.1, alpha: 0.78, kind: 1, front: surf.kind === 'modal' });
                    }
                }
            }
            for (let i = 0; i < cols; i++) {
                let v = h[i];
                if (v <= 0.01) { h[i] = 0; continue; }
                if (state.melt) {
                    const localTarget = cfg.meltTarget * prof[i];
                    if (v > localTarget) v -= cfg.meltRate * dt * (1 + (v - localTarget) * 0.16);
                    else if (v > localTarget * 0.8) v -= cfg.meltRate * dt * 0.14;
                }
                if (absWindX > 0.5 && Math.random() < dt * (absWindX - 0.35) * 0.4) {
                    const puff = Math.min(v, 0.45 + absWindX * 0.5);
                    v -= puff;
                    if (particles.length < MAX_TOTAL_PARTICLES) {
                        spawnParticle({ x: surf.x + i * CELL, y: getSurfaceBaseYAtIndex(surf, i) - v - 1, vx: effWindX * WIND_FORCE_PX * 1.15, vy: -2 - Math.random() * 8, r: 1.0 + Math.random() * 1.0, alpha: 0.72, kind: 1, front: surf.kind === 'modal' });
                    }
                }
                if (v < 0.05) v = 0;
                h[i] = v;
                if (v > maxH) maxH = v;
            }
            surf.maxHeight = maxH;
        }

        updateSnowballs(dt);
    }

    function cornerDropAt(surf, localX) {
        const w = surf.w, rL = surf.rLeft, rR = surf.rRight;
        let d = 0;
        if (rL > 0.5 && localX < rL) {
            const dx = clamp(rL - localX, 0, rL);
            d = rL - Math.sqrt(Math.max(0, rL * rL - dx * dx));
        }
        if (rR > 0.5 && localX > w - rR) {
            const dx = clamp(localX - (w - rR), 0, rR);
            const dr = rR - Math.sqrt(Math.max(0, rR * rR - dx * dx));
            if (dr > d) d = dr;
        }
        return d;
    }

    function drawHeightmapSurface(tCtx, surf, isLightBg, alphaScale) {
        if (!surf || surf.maxHeight < 0.12) return;
        const h = surf.heights, drops = surf.cornerDrops, cols = surf.cols;
        const colW = surf.w / cols;
        tCtx.save();
        if (surf.clipRect) {
            tCtx.beginPath();
            tCtx.rect(surf.clipRect.x, surf.clipRect.y, surf.clipRect.w, surf.clipRect.h);
            tCtx.clip();
        } else if (sidePanelRect && (surf.kind === 'island' || surf.kind === 'button')) {
            tCtx.beginPath();
            tCtx.rect(0, 0, viewW, viewH);
            tCtx.rect(sidePanelRect.x, sidePanelRect.y, sidePanelRect.w, sidePanelRect.h);
            tCtx.clip('evenodd');
        }
        const grad = tCtx.createLinearGradient(0, surf.y - surf.maxHeight, 0, surf.y + Math.max(surf.rLeft, surf.rRight) + 2);
        grad.addColorStop(0, `rgba(255,255,255,${alphaScale})`);
        grad.addColorStop(0.7, isLightBg ? `rgba(241,247,255,${alphaScale})` : `rgba(235,244,255,${alphaScale})`);
        grad.addColorStop(1, isLightBg ? `rgba(218,230,245,${alphaScale})` : `rgba(208,224,244,${alphaScale})`);
        const ridgeColor = isLightBg ? `rgba(130,156,188,${0.42 * alphaScale})` : `rgba(210,228,250,${0.22 * alphaScale})`;
        const ridgeWidth = isLightBg ? 1.0 : 0.7;

        let i = 0;
        while (i < cols) {
            if (h[i] < 0.08) { i++; continue; }
            const start = Math.max(0, i - 1);
            while (i < cols && h[i] >= 0.08) i++;
            const end = Math.min(cols - 1, i);

            const startLocalX = start === 0 ? Math.min(surf.w * 0.5, surf.rLeft * 0.15) : (start + 0.5) * colW;
            const endLocalX = end === cols - 1 ? Math.max(surf.w * 0.5, surf.w - surf.rRight * 0.15) : (end + 0.5) * colW;
            const startDrop = start === 0 ? cornerDropAt(surf, startLocalX) : drops[start];
            const endDrop = end === cols - 1 ? cornerDropAt(surf, endLocalX) : drops[end];

            tCtx.beginPath();
            let prevX = surf.x + startLocalX;
            let prevY = surf.y + startDrop - h[start];
            tCtx.moveTo(prevX, prevY);
            for (let k = start + 1; k < end; k++) {
                const px = surf.x + (k + 0.5) * colW;
                const py = surf.y + drops[k] - h[k];
                tCtx.quadraticCurveTo(prevX, prevY, (prevX + px) * 0.5, (prevY + py) * 0.5);
                prevX = px; prevY = py;
            }
            tCtx.lineTo(surf.x + endLocalX, surf.y + endDrop - h[end]);
            tCtx.strokeStyle = ridgeColor;
            tCtx.lineWidth = ridgeWidth;
            tCtx.stroke();

            tCtx.lineTo(surf.x + endLocalX, surf.y + endDrop + 1);
            for (let k = end - 1; k > start; k--) {
                tCtx.lineTo(surf.x + (k + 0.5) * colW, surf.y + drops[k] + 1);
            }
            tCtx.lineTo(surf.x + startLocalX, surf.y + startDrop + 1);
            tCtx.closePath();
            tCtx.fillStyle = grad;
            tCtx.fill();
        }
        tCtx.restore();
    }

    function drawSnowball(tCtx, sb, isLightBg, alphaScale) {
        tCtx.save();
        tCtx.translate(sb.x, sb.y);
        if (sb.squash > 0.01) {
            tCtx.rotate(sb.squashAngle);
            tCtx.scale(1 - sb.squash * 0.85, 1 + sb.squash * 0.72);
            tCtx.rotate(-sb.squashAngle);
        }
        tCtx.globalAlpha = clamp(alphaScale, 0.25, 1);

        const r = sb.r;
        const g = tCtx.createRadialGradient(-r * 0.32, -r * 0.34, r * 0.12, 0, 0, r);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.58, '#edf4fc');
        g.addColorStop(1, isLightBg ? '#b7cbe2' : '#bdd2ea');
        tCtx.beginPath(); tCtx.arc(0, 0, r, 0, Math.PI * 2); tCtx.fillStyle = g; tCtx.fill();
        tCtx.lineWidth = isLightBg ? 1.15 : 0.85;
        tCtx.strokeStyle = isLightBg ? 'rgba(105,134,168,0.62)' : 'rgba(165,196,232,0.5)';
        tCtx.stroke();
        tCtx.restore();
    }

    function drawSnowmanDetails(tCtx, head, isLightBg, alphaScale) {
        const torso = head.stackParent;
        const base = torso && torso.stackParent;
        if (!torso || !base) return;
        const hr = head.r, tr = torso.r;
        const dxHT = head.x - torso.x, dyHT = head.y - torso.y;
        const lean = clamp(Math.atan2(dxHT, -dyHT) * 0.65, -0.45, 0.45);
        const faceDir = dxHT > 0.5 ? 1 : -1;

        tCtx.save();
        tCtx.globalAlpha = clamp(alphaScale, 0.3, 1);

        const tLean = clamp(Math.atan2(torso.x - base.x, -(torso.y - base.y)) * 0.5, -0.35, 0.35);
        tCtx.save();
        tCtx.translate(torso.x, torso.y);
        tCtx.rotate(tLean);
        tCtx.strokeStyle = '#6e472b';
        tCtx.lineWidth = Math.max(1.6, tr * 0.12);
        tCtx.lineCap = 'round';
        for (const side of [-1, 1]) {
            const x0 = side * tr * 0.85, y0 = -tr * 0.1;
            const x1 = side * (tr + tr * 0.72), y1 = -tr * (side === faceDir ? 0.36 : 0.52);
            tCtx.lineWidth = Math.max(1.7, tr * 0.12);
            tCtx.beginPath(); tCtx.moveTo(x0, y0); tCtx.lineTo(x1, y1); tCtx.stroke();
            const armAng = Math.atan2(y1 - y0, x1 - x0);
            tCtx.lineWidth = Math.max(1.25, tr * 0.09);
            tCtx.beginPath();
            for (const [da, lenMult] of [[-0.56, 0.38], [0, 0.46], [0.56, 0.36]]) {
                const len = tr * lenMult;
                tCtx.moveTo(x1, y1);
                tCtx.lineTo(x1 + Math.cos(armAng + da) * len, y1 + Math.sin(armAng + da) * len);
            }
            tCtx.stroke();
        }

        tCtx.fillStyle = '#23272e';
        for (let k = -1; k <= 1; k++) {
            tCtx.beginPath();
            tCtx.arc(faceDir * tr * 0.08, k * tr * 0.36 + tr * 0.08, Math.max(1.2, tr * 0.11), 0, Math.PI * 2);
            tCtx.fill();
        }
        tCtx.restore();

        const neckX = torso.x + dxHT * 0.56, neckY = torso.y + dyHT * 0.56;
        tCtx.save();
        tCtx.translate(neckX, neckY);
        tCtx.rotate(lean);
        const scarfW = hr * 1.72, scarfH = Math.max(4.0, hr * 0.36);
        const tailW = Math.max(3.6, hr * 0.34), tailH = hr * 0.92;
        const tailX = (-faceDir) * hr * 0.42 - tailW * 0.5;
        tCtx.fillStyle = '#c92a2a';
        tCtx.strokeStyle = '#7d1616';
        tCtx.lineWidth = 0.8;

        const windAbs = Math.min(1.2, Math.hypot(effWindX, effWindY));
        const tSec = performance.now() * 0.001;
        const baseBend = clamp(effWindX, -1.1, 1.1) * 0.62;
        const cx0 = tailX + tailW * 0.5;
        const segs = 5, segLen = tailH / segs, halfW = tailW * 0.5;
        const leftPts = [], rightPts = [];
        let px = cx0, py = 0;
        for (let k = 0; k <= segs; k++) {
            const f = k / segs;
            const wave = windAbs > 0.04
                ? Math.sin(tSec * (2.6 + windAbs * 1.4) - f * 2.2 + neckX * 0.03) * windAbs * 0.24 * f
                : 0;
            const ang = Math.PI * 0.5 - lean - (baseBend * Math.pow(f, 0.85) + wave);
            const nx = -Math.sin(ang), ny = Math.cos(ang);
            leftPts.push([px + nx * halfW, py + ny * halfW]);
            rightPts.push([px - nx * halfW, py - ny * halfW]);
            if (k < segs) { px += Math.cos(ang) * segLen; py += Math.sin(ang) * segLen; }
        }
        tCtx.beginPath();
        tCtx.moveTo(leftPts[0][0], leftPts[0][1]);
        for (let k = 1; k <= segs; k++) tCtx.lineTo(leftPts[k][0], leftPts[k][1]);
        for (let k = segs; k >= 0; k--) tCtx.lineTo(rightPts[k][0], rightPts[k][1]);
        tCtx.closePath();
        tCtx.fill(); tCtx.stroke();

        tCtx.beginPath();
        tCtx.roundRect(-scarfW * 0.5, -scarfH * 0.5, scarfW, scarfH, scarfH * 0.35);
        tCtx.fill(); tCtx.stroke();
        tCtx.restore();

        tCtx.save();
        tCtx.translate(head.x, head.y);
        tCtx.rotate(lean);
        const fx = faceDir * hr * 0.12;

        tCtx.fillStyle = '#1b1f26';
        const eyeR = Math.max(1.1, hr * 0.11);
        tCtx.beginPath();
        tCtx.arc(fx - hr * 0.28, -hr * 0.2, eyeR, 0, Math.PI * 2);
        tCtx.arc(fx + hr * 0.28, -hr * 0.2, eyeR, 0, Math.PI * 2);
        tCtx.fill();

        tCtx.fillStyle = '#f27c22';
        tCtx.strokeStyle = '#a84308';
        tCtx.lineWidth = 0.65;
        tCtx.beginPath();
        tCtx.moveTo(fx, -hr * 0.08);
        tCtx.lineTo(fx + faceDir * hr * 0.85, hr * 0.05);
        tCtx.lineTo(fx, hr * 0.16);
        tCtx.closePath();
        tCtx.fill(); tCtx.stroke();

        tCtx.fillStyle = '#23272e';
        const smileR = Math.max(0.85, hr * 0.068);
        for (let s = -2; s <= 2; s++) {
            const ang = Math.PI * 0.5 + s * 0.28;
            tCtx.beginPath();
            tCtx.arc(fx + Math.cos(ang) * hr * 0.48, Math.sin(ang) * hr * 0.48 - hr * 0.02, smileR, 0, Math.PI * 2);
            tCtx.fill();
        }

        tCtx.fillStyle = '#262930';
        tCtx.strokeStyle = isLightBg ? 'rgba(0,0,0,0.45)' : 'rgba(255,255,255,0.28)';
        tCtx.lineWidth = 0.75;
        const brimW = hr * 2.05, brimH = Math.max(2.8, hr * 0.24);
        const crownW = hr * 1.32, crownH = hr * 1.25;
        const hatY = -hr * 0.84;
        tCtx.beginPath();
        tCtx.roundRect(-crownW * 0.5, hatY - crownH, crownW, crownH + 1, 2);
        tCtx.fill(); tCtx.stroke();
        tCtx.fillStyle = '#c92a2a';
        const bandH = Math.max(2.4, crownH * 0.22);
        tCtx.fillRect(-crownW * 0.5 + 0.5, hatY - bandH - brimH * 0.25, crownW - 1, bandH);
        tCtx.fillStyle = '#1f2228';
        tCtx.beginPath();
        tCtx.roundRect(-brimW * 0.5, hatY - brimH * 0.5, brimW, brimH, brimH * 0.5);
        tCtx.fill(); tCtx.stroke();
        tCtx.restore();

        tCtx.restore();
    }

    function renderSnow() {
        if (!backCtx || !frontCtx) return;
        const alphaScale = clamp(state.opacity / 100, 0.1, 1);
        const isLightCanvas = isLightCanvasBackground();
        const isLightUI = document.body.getAttribute('data-theme') === 'light';
        const sprite = isLightCanvas ? spriteLightTheme : spriteDarkTheme;

        backCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        backCtx.clearRect(0, 0, viewW, viewH);
        for (let i = 0; i < surfaceOrder.length; i++) {
            const surf = surfaceOrder[i];
            if (surf.kind !== 'bottom' && surf.kind !== 'modal') drawHeightmapSurface(backCtx, surf, isLightUI, alphaScale);
        }
        for (let i = 0; i < particles.length; i++) {
            const p = particles[i];
            if (modalOpen && p.front) continue;
            const a = p.alpha * alphaScale;
            if (a < 0.03) continue;
            backCtx.globalAlpha = a;
            const d = p.r * 2.1;
            backCtx.drawImage(sprite, p.x - d * 0.5, p.y - d * 0.5, d, d);
        }
        backCtx.globalAlpha = 1;
        const bottomSurf = getBottomSurface();
        for (let i = 0; i < snowballs.length; i++) {
            if (!snowballs[i].onModal) drawSnowball(backCtx, snowballs[i], isLightCanvas, alphaScale);
        }
        for (let i = 0; i < snowballs.length; i++) {
            if (!snowballs[i].onModal && snowballs[i].snowmanRole === 'head') {
                drawSnowmanDetails(backCtx, snowballs[i], isLightCanvas, alphaScale);
            }
        }
        if (moldingBall && !moldingBall.onModal) drawSnowball(backCtx, moldingBall, isLightCanvas, alphaScale);

        const hasFrontBall = (moldingBall && moldingBall.onModal) || snowballs.some(sb => sb.onModal);
        const hasBottomDrift = bottomSurf && bottomSurf.maxHeight >= 0.12;
        if (modalOpen || hasFrontBall || hasBottomDrift) {
            frontCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            frontCtx.clearRect(0, 0, viewW, viewH);
            if (modalOpen) {
                for (let i = 0; i < particles.length; i++) {
                    const p = particles[i];
                    if (!p.front) continue;
                    const a = p.alpha * alphaScale;
                    if (a < 0.03) continue;
                    frontCtx.globalAlpha = a;
                    const d = p.r * 2.1;
                    frontCtx.drawImage(sprite, p.x - d * 0.5, p.y - d * 0.5, d, d);
                }
                frontCtx.globalAlpha = 1;
                for (let i = 0; i < surfaceOrder.length; i++) {
                    if (surfaceOrder[i].kind === 'modal') drawHeightmapSurface(frontCtx, surfaceOrder[i], isLightUI, alphaScale);
                }
            }
            if (hasBottomDrift) drawHeightmapSurface(frontCtx, bottomSurf, modalOpen ? isLightUI : isLightCanvas, alphaScale);
            for (let i = 0; i < snowballs.length; i++) {
                if (snowballs[i].onModal) drawSnowball(frontCtx, snowballs[i], isLightCanvas, alphaScale);
            }
            for (let i = 0; i < snowballs.length; i++) {
                if (snowballs[i].onModal && snowballs[i].snowmanRole === 'head') {
                    drawSnowmanDetails(frontCtx, snowballs[i], isLightCanvas, alphaScale);
                }
            }
            if (moldingBall && moldingBall.onModal) drawSnowball(frontCtx, moldingBall, isLightCanvas, alphaScale);
            frontHasContent = true;
        } else if (frontHasContent) {
            frontCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            frontCtx.clearRect(0, 0, viewW, viewH);
            frontHasContent = false;
        }
    }

    function tick(now) {
        if (!snowEnabled || document.hidden) { rafId = null; return; }
        if (!lastTime) lastTime = now;
        const dt = Math.min((now - lastTime) / 1000, 0.05);
        lastTime = now;
        stepSimulation(dt);
        renderSnow();
        rafId = requestAnimationFrame(tick);
    }

    function startLoopIfNeeded() {
        if (!snowEnabled || document.hidden || rafId !== null) return;
        lastTime = performance.now();
        rafId = requestAnimationFrame(tick);
    }

    function stopLoop() {
        if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    }

    function isInteractiveTarget(target) {
        if (!target || !target.closest) return false;
        return !!target.closest('button, input, select, textarea, a, label, .dragger, .layer-row, .objectRow, .tab-button, .toggle-btn, .wind-pad, .settings-row, .export-row, .ctx-menu-item');
    }

    function findRestingSnowballAt(x, y) {
        for (let i = snowballs.length - 1; i >= 0; i--) {
            if (!!snowballs[i].onModal !== modalOpen) continue;
            if (Math.hypot(x - snowballs[i].x, y - snowballs[i].y) <= snowballs[i].r + 7) return i;
        }
        return -1;
    }

    function findScoopableSnowAt(x, y) {
        for (let i = surfaceOrder.length - 1; i >= 0; i--) {
            const surf = surfaceOrder[i];
            if (surf.maxHeight < 2.2) continue;
            if (modalOpen && surf.kind !== 'modal' && surf.kind !== 'bottom') continue;
            if (x < surf.x || x > surf.x + surf.w) continue;
            if (surf.clipRect && (x < surf.clipRect.x || x > surf.clipRect.x + surf.clipRect.w || y < surf.clipRect.y || y > surf.clipRect.y + surf.clipRect.h)) continue;
            const h = getSurfaceHeightAt(surf, x);
            const topY = getSurfaceTopYAt(surf, x);
            const padTop = surf.kind === 'bottom' ? 22 : 14;
            if (h >= 2.2 && y >= topY - padTop && y <= topY + h + 10) return surf;
        }
        return null;
    }

    function recordPointerSample(x, y, t) {
        pointerSamples.push({ x, y, t });
        while (pointerSamples.length > 0 && t - pointerSamples[0].t > 110) pointerSamples.shift();
    }

    function getThrowVelocity() {
        if (pointerSamples.length < 2) return { vx: 0, vy: 0 };
        const a = pointerSamples[0], b = pointerSamples[pointerSamples.length - 1];
        const dt = (b.t - a.t) / 1000;
        if (dt < 0.008) return { vx: 0, vy: 0 };
        let vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt;
        const spd = Math.hypot(vx, vy);
        if (spd < 30) return { vx: 0, vy: 0 };
        if (spd > SNOWBALL_MAX_THROW_SPEED) { vx *= SNOWBALL_MAX_THROW_SPEED / spd; vy *= SNOWBALL_MAX_THROW_SPEED / spd; }
        return { vx, vy };
    }

    function startMoldingSnowball(x, y, sourceSurf, existingBall) {
        if (existingBall) {
            existingBall.stackParent = null;
            existingBall.snowmanRole = null;
            releaseStackChildren(existingBall);
            updateSnowmen();
            moldingBall = existingBall;
            moldingBall.x = x; moldingBall.y = y;
            moldingBall.onModal = modalOpen;
            moldingIsRegrab = true; moldingSourceSurf = null;
        } else {
            moldingBall = { x, y, r: SNOWBALL_MIN_RADIUS + 1.5, health: 1.0, rot: 0, rotSpeed: 0, squash: 0, squashAngle: 0, onModal: modalOpen };
            moldingIsRegrab = false; moldingSourceSurf = sourceSurf;
            if (sourceSurf) carveSurfaceSnow(sourceSurf, x, 14, 3.5);
        }
        pointerSamples.length = 0;
        recordPointerSample(x, y, performance.now());
    }

    function launchMoldingSnowball() {
        if (!moldingBall) return;
        const v = getThrowVelocity();
        const ignoreIds = new Set();
        const uiRects = getSnowballUIRects();
        for (let i = 0; i < uiRects.length; i++) {
            if (isPointInRect(moldingBall.x, moldingBall.y, uiRects[i].rect)) ignoreIds.add(uiRects[i].id);
        }
        if (snowballs.length >= SNOWBALL_MAX_COUNT) {
            const evictIdx = snowballs.findIndex(sb => !sb.snowmanRole);
            snowballs.splice(evictIdx !== -1 ? evictIdx : 0, 1);
        }
        snowballs.push({
            x: moldingBall.x, y: moldingBall.y, vx: v.vx, vy: v.vy,
            r: moldingBall.r, health: moldingBall.health !== undefined ? moldingBall.health : 1.0,
            life: 0, rot: moldingBall.rot, rotSpeed: v.vx / Math.max(4, moldingBall.r),
            squash: 0, squashAngle: 0, asleep: false, restingOnId: null, stackParent: null, snowmanRole: null,
            onModal: !!moldingBall.onModal, ignoreIds
        });
        moldingBall = null; moldingSourceSurf = null; moldingIsRegrab = false;
        pointerSamples.length = 0;
    }

    function onPointerDownCapture(e) {
        if (!snowEnabled || e.button !== 0) return;
        if (!isInteractiveTarget(e.target)) {
            const sbIdx = findRestingSnowballAt(e.clientX, e.clientY);
            if (sbIdx !== -1) {
                e.preventDefault(); e.stopPropagation();
                startMoldingSnowball(e.clientX, e.clientY, null, snowballs.splice(sbIdx, 1)[0]);
                return;
            }
            const surf = findScoopableSnowAt(e.clientX, e.clientY);
            if (surf || e.altKey) {
                e.preventDefault(); e.stopPropagation();
                startMoldingSnowball(e.clientX, e.clientY, surf || getBottomSurface(), null);
                return;
            }
        }
        if (e.target && e.target.closest && e.target.closest('.dragger')) isDraggingUI = true;
    }

    function onPointerMove(e) {
        if (!snowEnabled) return;
        const now = performance.now(), x = e.clientX, y = e.clientY;
        if (moldingBall) {
            moldingBall.x = x; moldingBall.y = y;
            recordPointerSample(x, y, now);
            if (moldingBall.r < SNOWBALL_ROLL_MAX_RADIUS && prevPointerX !== null && Math.hypot(x - prevPointerX, y - prevPointerY) > 1.5) {
                let s = moldingSourceSurf;
                if (!s || x < s.x - 16 || x > s.x + s.w + 16 || Math.abs(y - getSurfaceTopYAt(s, x)) >= 48) {
                    s = findScoopableSnowAt(x, y);
                }
                if (s && x >= s.x - 16 && x <= s.x + s.w + 16 && Math.abs(y - getSurfaceTopYAt(s, x)) < 48) {
                    const overBase = moldingBall.r >= SNOWBALL_MAX_RADIUS;
                    const taken = carveSurfaceSnow(s, x, overBase ? 14 : 12, 0.75);
                    if (taken > 0.01) {
                        const growth = overBase ? 0.65 : 0.9;
                        moldingBall.r = Math.min(SNOWBALL_ROLL_MAX_RADIUS, Math.sqrt(moldingBall.r * moldingBall.r + taken * growth));
                    }
                }
            }
            prevPointerX = x; prevPointerY = y; prevPointerT = now;
            return;
        }
        if (prevPointerX !== null && prevPointerT > 0) {
            const dt = (now - prevPointerT) / 1000;
            if (dt > 0.004 && dt < 0.2) scatterSnowAlongCursor(x, y, (x - prevPointerX) / dt, (y - prevPointerY) / dt);
        }
        prevPointerX = x; prevPointerY = y; prevPointerT = now;
        if (isDraggingUI) surfacesDirty = true;
    }

    function onPointerUp(e) {
        if (isDraggingUI) { isDraggingUI = false; surfacesDirty = true; }
        if (moldingBall) {
            e.preventDefault();
            e.stopPropagation();
            recordPointerSample(e.clientX, e.clientY, performance.now());
            launchMoldingSnowball();
        }
    }

    function getDirectionArrow(angle) {
        const idx = (Math.round(angle / (Math.PI / 4)) + 8) % 8;
        return ARROW_GLYPHS[idx];
    }

    function getWindPct() {
        return Math.min(100, Math.round(Math.max(Math.abs(state.windX), Math.abs(state.windY)) * 20) * 5);
    }

    function updateWindLabel() {
        const lbl = document.getElementById('snowWindValueText');
        if (!lbl) return;
        const l = getLangObj();
        if (state.windRandom) {
            lbl.textContent = (l && l.snowWindRandomValue) ? l.snowWindRandomValue : 'Случайное';
            return;
        }
        const pct = getWindPct();
        if (pct <= 0) {
            lbl.textContent = (l && l.snowWindCalm) ? l.snowWindCalm : 'Штиль';
        } else {
            lbl.textContent = `${pct}% ${getDirectionArrow(Math.atan2(state.windY, state.windX))}`;
        }
    }

    function getWindPadMetrics(w, h) {
        const padX = 14, padY = 14;
        const innerW = Math.max(10, w - padX * 2);
        const innerH = Math.max(10, h - padY * 2);

        const rows = WIND_ROWS;
        const step = innerH / (rows - 1);
        let cols = Math.floor(innerW / step) + 1;
        if (cols % 2 === 0) cols--;
        cols = Math.max(rows, cols);
        const gridW = step * (cols - 1);
        const gridH = step * (rows - 1);
        const originX = (w - gridW) * 0.5;
        const originY = (h - gridH) * 0.5;
        return { cols, rows, step, gridW, gridH, originX, originY, cx: w * 0.5, cy: h * 0.5, maxRx: gridW * 0.5, maxRy: gridH * 0.5 };
    }

    function drawWindPad() {
        if (!windPadEl || !windPadCanvas || !windPadCtx) return;
        const rect = windPadEl.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) return;

        lastWindUiDraw = performance.now();
        const padDpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = rect.width, h = rect.height;
        const rw = Math.round(w * padDpr), rh = Math.round(h * padDpr);
        if (windPadCanvas.width !== rw || windPadCanvas.height !== rh) {
            windPadCanvas.width = rw;
            windPadCanvas.height = rh;
        }
        const c = windPadCtx;
        c.setTransform(padDpr, 0, 0, padDpr, 0, 0);
        c.clearRect(0, 0, w, h);

        const m = getWindPadMetrics(w, h);

        c.fillStyle = 'rgba(0, 0, 0, 0.28)';
        for (let r = 0; r < m.rows; r++) {
            const py = m.originY + r * m.step;
            for (let col = 0; col < m.cols; col++) {
                c.beginPath();
                c.arc(m.originX + col * m.step, py, 1.5, 0, Math.PI * 2);
                c.fill();
            }
        }

        const cx = Math.round(m.cx);
        const cy = Math.round(m.cy);
        const maxRx = m.maxRx;
        const maxRy = m.maxRy;

        const wx = state.windRandom ? clamp(effWindX, -1, 1) : state.windX;
        const wy = state.windRandom ? clamp(effWindY, -1, 1) : state.windY;
        const mag = Math.max(Math.abs(wx), Math.abs(wy));

        if (mag < 0.025) {
            c.fillStyle = 'rgba(0, 0, 0, 0.14)';
            c.beginPath(); c.arc(cx, cy, 11.5, 0, Math.PI * 2); c.fill();
            c.fillStyle = '#0f0f0f';
            c.beginPath(); c.arc(cx, cy, 3.6, 0, Math.PI * 2); c.fill();
        } else {
            const tx = Math.round(cx + wx * maxRx);
            const ty = Math.round(cy + wy * maxRy);
            c.fillStyle = 'rgba(0, 0, 0, 0.14)';
            c.beginPath(); c.arc(tx, ty, 11.5, 0, Math.PI * 2); c.fill();

            const dx = tx - cx, dy = ty - cy, len = Math.hypot(dx, dy) || 1;
            const ux = dx / len, uy = dy / len;
            const headLen = Math.min(10, Math.max(6, len * 0.45));
            const headHalfW = headLen * 0.5;

            const sx = (Math.abs(ux) < 0.02) ? Math.round(cx) + 0.5 : cx;
            const sy = (Math.abs(uy) < 0.02) ? Math.round(cy) + 0.5 : cy;
            const tipX = (Math.abs(ux) < 0.02) ? Math.round(tx) + 0.5 : tx;
            const tipY = (Math.abs(uy) < 0.02) ? Math.round(ty) + 0.5 : ty;

            c.strokeStyle = '#0f0f0f';
            c.lineWidth = 2;
            c.lineCap = 'butt';
            c.beginPath();
            c.moveTo(sx, sy);
            c.lineTo(tipX - ux * (headLen - 1.5), tipY - uy * (headLen - 1.5));
            c.stroke();

            c.fillStyle = '#0f0f0f';
            c.beginPath();
            c.moveTo(tipX, tipY);
            c.lineTo(tipX - ux * headLen - uy * headHalfW, tipY - uy * headLen + ux * headHalfW);
            c.lineTo(tipX - ux * headLen + uy * headHalfW, tipY - uy * headLen - ux * headHalfW);
            c.closePath();
            c.fill();
        }
    }

    function setWindFromPointer(clientX, clientY) {
        if (!windPadEl) return;
        const rect = windPadEl.getBoundingClientRect();
        const m = getWindPadMetrics(rect.width, rect.height);
        const cx = rect.left + m.cx, cy = rect.top + m.cy;

        const nearCol = clamp(Math.round((clientX - (rect.left + m.originX)) / m.step), 0, m.cols - 1);
        const nearRow = clamp(Math.round((clientY - (rect.top + m.originY)) / m.step), 0, m.rows - 1);
        const dotX = rect.left + m.originX + nearCol * m.step;
        const dotY = rect.top + m.originY + nearRow * m.step;

        let wx, wy;
        if (Math.hypot(clientX - dotX, clientY - dotY) <= 10) {
            wx = (nearCol - (m.cols - 1) * 0.5) / ((m.cols - 1) * 0.5);
            wy = (nearRow - (m.rows - 1) * 0.5) / ((m.rows - 1) * 0.5);
        } else {

            wx = Math.round(clamp((clientX - cx) / m.maxRx, -1, 1) * 20) / 20;
            wy = Math.round(clamp((clientY - cy) / m.maxRy, -1, 1) * 20) / 20;
        }
        if (Math.abs(wx) < 0.03 && Math.abs(wy) < 0.03) { wx = 0; wy = 0; }
        state.windX = wx;
        state.windY = wy;

        if (state.windRandom) {
            state.windRandom = false;
            const cb = document.getElementById('snowWindRandomCheckBox');
            if (cb) cb.checked = false;
        }
        updateWindLabel();
        drawWindPad();
        triggerSave();
    }

    function syncUIControls() {
        const sel = document.getElementById('atmosphereSelect');
        if (sel) sel.value = state.mode;
        const intS = document.getElementById('snowIntensitySlider'), intV = document.getElementById('snowIntensityVal');
        if (intS) intS.value = state.intensity; if (intV) intV.textContent = state.intensity + '%';
        const opS = document.getElementById('snowOpacitySlider'), opV = document.getElementById('snowOpacityVal');
        if (opS) opS.value = state.opacity; if (opV) opV.textContent = state.opacity + '%';
        const rndCb = document.getElementById('snowWindRandomCheckBox');
        if (rndCb) rndCb.checked = !!state.windRandom;
        const meltCb = document.getElementById('snowMeltCheckBox');
        if (meltCb) meltCb.checked = !!state.melt;
        const botCb = document.getElementById('snowBottomDriftCheckBox');
        if (botCb) botCb.checked = !!state.bottomDrift;

        const gearBtn = document.getElementById('atmosphereSettingsBtn');
        const panel = document.getElementById('atmosphereSettingsPanel');
        const isNY = state.mode === 'newyear';
        if (gearBtn) {
            gearBtn.style.display = isNY ? 'flex' : 'none';
            gearBtn.classList.toggle('active', settingsPanelOpen && isNY);
            gearBtn.setAttribute('aria-expanded', String(settingsPanelOpen && isNY));
        }
        if (panel) {
            if (!isNY) settingsPanelOpen = false;
            panel.style.display = (settingsPanelOpen && isNY) ? 'block' : 'none';
        }
        updateWindLabel();
        if (settingsPanelOpen && isNY) drawWindPad();
    }

    function setSnowEnabled(enabled) {
        snowEnabled = enabled;
        document.body.setAttribute('data-atmosphere', enabled ? 'newyear' : 'standard');
        if (backCanvas) backCanvas.style.display = enabled ? 'block' : 'none';
        if (frontCanvas) frontCanvas.style.display = enabled ? 'block' : 'none';
        if (typeof window.setGarlandAtmosphereActive === 'function') {
            window.setGarlandAtmosphereActive(enabled);
        }
        if (enabled) {
            resizeSnowCanvases();
            surfacesDirty = true;
            syncSurfaces(0.016);
            lastCamSig = getCameraSignature();
            const target = getTargetAmbientFlakes();
            if (particles.length < Math.round(target * 0.4)) {
                const seedCount = Math.min(target, 420);
                for (let i = 0; i < seedCount; i++) spawnAmbientFlake(false);
            }
            startLoopIfNeeded();
        } else {
            stopLoop();
            moldingBall = null; moldingSourceSurf = null;
            particles.length = 0; snowballs.length = 0;
            surfaces.clear(); surfaceOrder = [];
            if (backCtx) backCtx.clearRect(0, 0, viewW, viewH);
            if (frontCtx) frontCtx.clearRect(0, 0, viewW, viewH);
            frontHasContent = false;
        }
        syncUIControls();
    }

    function triggerSave() { if (typeof saveAllSettings === 'function') saveAllSettings(); }

    function bindEvents() {
        const sel = document.getElementById('atmosphereSelect');
        if (sel) {
            sel.addEventListener('change', () => {
                const next = sel.value === 'newyear' ? 'newyear' : 'standard';
                state.mode = next;
                const winterId = getWinterSeasonId(new Date());
                if (winterId !== null) {
                    state.overrideWinterId = next === 'standard' ? winterId : null;
                    state.manualOutOfSeason = false;
                } else {
                    state.overrideWinterId = null;
                    state.manualOutOfSeason = next === 'newyear';
                }
                setSnowEnabled(next === 'newyear');
                triggerSave();
            });
        }

        const gearBtn = document.getElementById('atmosphereSettingsBtn');
        if (gearBtn) gearBtn.addEventListener('click', () => {
            if (state.mode !== 'newyear') return;
            settingsPanelOpen = !settingsPanelOpen;
            syncUIControls();
        });

        const intS = document.getElementById('snowIntensitySlider');
        if (intS) intS.addEventListener('input', () => {
            state.intensity = clamp(parseInt(intS.value, 10) || 50, 10, 100);
            const v = document.getElementById('snowIntensityVal'); if (v) v.textContent = state.intensity + '%';
            triggerSave();
        });

        const opS = document.getElementById('snowOpacitySlider');
        if (opS) opS.addEventListener('input', () => {
            state.opacity = clamp(parseInt(opS.value, 10) || 100, 10, 100);
            const v = document.getElementById('snowOpacityVal'); if (v) v.textContent = state.opacity + '%';
            triggerSave();
        });

        windPadEl = document.getElementById('snowWindPad');
        windPadCanvas = document.getElementById('snowWindPadCanvas');
        if (windPadEl && windPadCanvas) {
            windPadCtx = windPadCanvas.getContext('2d');
            windPadEl.addEventListener('pointerdown', (e) => {
                e.preventDefault(); windPadDragging = true;
                try { windPadEl.setPointerCapture(e.pointerId); } catch (_) { }
                setWindFromPointer(e.clientX, e.clientY);
            });
            windPadEl.addEventListener('pointermove', (e) => { if (windPadDragging) setWindFromPointer(e.clientX, e.clientY); });
            const end = () => { windPadDragging = false; };
            windPadEl.addEventListener('pointerup', end); windPadEl.addEventListener('pointercancel', end);
            windPadEl.addEventListener('keydown', (e) => {
                if (e.key === 'ArrowRight') state.windX = clamp(Math.round((state.windX + 0.05) * 20) / 20, -1, 1);
                else if (e.key === 'ArrowLeft') state.windX = clamp(Math.round((state.windX - 0.05) * 20) / 20, -1, 1);
                else if (e.key === 'ArrowDown') state.windY = clamp(Math.round((state.windY + 0.05) * 20) / 20, -1, 1);
                else if (e.key === 'ArrowUp') state.windY = clamp(Math.round((state.windY - 0.05) * 20) / 20, -1, 1);
                else if (e.key === ' ' || e.key === 'Enter') { state.windX = 0; state.windY = 0; }
                else return;
                e.preventDefault();
                state.windRandom = false;
                const cb = document.getElementById('snowWindRandomCheckBox'); if (cb) cb.checked = false;
                updateWindLabel(); drawWindPad(); triggerSave();
            });
        }

        const rndCb = document.getElementById('snowWindRandomCheckBox');
        if (rndCb) rndCb.addEventListener('change', () => {
            state.windRandom = rndCb.checked;
            if (state.windRandom) {
                const m = Math.max(Math.abs(state.windX), Math.abs(state.windY));
                if (m >= 0.05) { randomAngle = Math.atan2(state.windY, state.windX); randomStrength = Math.min(1, Math.hypot(state.windX, state.windY)); }
                randomTargetAngle = randomAngle + (Math.random() - 0.5) * 1.4;
                randomTargetStrength = 0.25 + Math.random() * 0.6;
                randomSwitchTimer = 4.0;
            }
            updateWindLabel(); drawWindPad(); triggerSave();
        });

        const meltCb = document.getElementById('snowMeltCheckBox');
        if (meltCb) meltCb.addEventListener('change', () => { state.melt = meltCb.checked; triggerSave(); });

        const botCb = document.getElementById('snowBottomDriftCheckBox');
        if (botCb) botCb.addEventListener('change', () => {
            state.bottomDrift = botCb.checked;
            if (!state.bottomDrift) surfaces.delete('__bottom__');
            surfacesDirty = true;
            triggerSave();
        });

        const clearBtn = document.getElementById('snowClearBtn');
        if (clearBtn) clearBtn.addEventListener('click', clearSnowGust);

        window.addEventListener('resize', resizeSnowCanvases, { passive: true });
        document.addEventListener('visibilitychange', () => { if (document.hidden) stopLoop(); else startLoopIfNeeded(); });

        const scrollArea = document.getElementById('panel-content');
        if (scrollArea) scrollArea.addEventListener('scroll', () => { surfacesDirty = true; }, { passive: true });

        const obs = new MutationObserver(() => {
            surfacesDirty = true;
            panelAnimatingUntil = performance.now() + 620;
            if (settingsPanelOpen) requestAnimationFrame(drawWindPad);
        });
        ['settingsModalWindow', 'exportModal', 'objectsMenu', 'infoMenu', 'shell'].forEach(id => {
            const elm = document.getElementById(id);
            if (elm) obs.observe(elm, { attributes: true, attributeFilter: ['style', 'class'] });
        });

        window.addEventListener('pointerdown', onPointerDownCapture, { capture: true });
        window.addEventListener('pointermove', onPointerMove, { passive: true });
        window.addEventListener('pointerup', onPointerUp, { capture: true });
        window.addEventListener('pointercancel', onPointerUp, { capture: true });
        window.addEventListener('blur', () => { isDraggingUI = false; prevPointerX = null; prevPointerY = null; moldingBall = null; moldingSourceSurf = null; });
    }

    function init() {
        if (initialized) return;
        initialized = true;
        backCanvas = document.getElementById('snowCanvasBack');
        frontCanvas = document.getElementById('snowCanvasFront');
        if (!backCanvas || !frontCanvas) return;
        backCtx = backCanvas.getContext('2d', { alpha: true });
        frontCtx = frontCanvas.getContext('2d', { alpha: true });
        createSprites();
        bindEvents();
        resizeSnowCanvases();
    }

    window.getSnowSettingsForSave = function () {
        return {
            mode: state.mode,
            overrideWinterId: state.overrideWinterId,
            manualOutOfSeason: state.manualOutOfSeason,
            intensity: state.intensity,
            opacity: state.opacity,
            windX: state.windX,
            windY: state.windY,
            windRandom: state.windRandom,
            melt: state.melt,
            bottomDrift: state.bottomDrift
        };
    };

    window.applyAtmosphereSettings = function (saved) {
        init();
        if (saved && typeof saved === 'object') {
            state.overrideWinterId = saved.overrideWinterId || null;
            state.manualOutOfSeason = !!saved.manualOutOfSeason;
            state.intensity = clamp(parseInt(saved.intensity, 10) || 50, 10, 100);
            state.opacity = clamp(parseInt(saved.opacity, 10) || 100, 10, 100);
            if (typeof saved.windX === 'number' && typeof saved.windY === 'number') {
                state.windX = clamp(Math.round(saved.windX * 20) / 20, -1, 1);
                state.windY = clamp(Math.round(saved.windY * 20) / 20, -1, 1);
            } else if (typeof saved.windPct === 'number') {
                const m = clamp(saved.windPct / 100, 0, 1);
                const a = typeof saved.windAngle === 'number' ? saved.windAngle : 0;
                state.windX = clamp(Math.round(Math.cos(a) * m * 20) / 20, -1, 1);
                state.windY = clamp(Math.round(Math.sin(a) * m * 20) / 20, -1, 1);
            } else if (typeof saved.windCol === 'number' && typeof saved.windRow === 'number') {
                state.windX = clamp(Math.round(((saved.windCol - 6) / 6) * 20) / 20, -1, 1);
                state.windY = clamp(Math.round(((saved.windRow - 3) / 3) * 20) / 20, -1, 1);
            }
            state.windRandom = !!saved.windRandom;
            state.melt = saved.melt !== undefined ? !!saved.melt : true;
            state.bottomDrift = saved.bottomDrift !== undefined ? !!saved.bottomDrift : true;
        }
        const winterId = getWinterSeasonId(new Date());
        if (winterId === null && state.overrideWinterId !== null) {
            state.overrideWinterId = null;
            triggerSave();
        }
        state.mode = resolveInitialMode(saved);
        effWindX = state.windX;
        effWindY = state.windY;
        setSnowEnabled(state.mode === 'newyear');
    };

    window.updateSnowLanguage = function () { updateWindLabel(); };
    window.getSnowWind = function () { return { x: effWindX, y: effWindY }; };

    if (document.readyState === 'complete') init();
    else document.addEventListener('DOMContentLoaded', init);
})();

(function () {
    'use strict';

    const WIRE_W = 120;
    const WIRE_CX = WIRE_W / 2;
    const BULB_W = 19;
    const BULB_H = 29;
    const HALO_BASE_SIZE = 68;
    const SPRITE_SCALE = 2;

    const PALETTES = {
        fourColors: [
            { base: '#23963c', bright: '#66cc7a', dark: '#0a3b15', filament: '#e8ffec' },
            { base: '#d92626', bright: '#f26d6d', dark: '#470808', filament: '#ffe8e8' },
            { base: '#e69d17', bright: '#ffd166', dark: '#4d3104', filament: '#fff8e6' },
            { base: '#1e5fd6', bright: '#6ca0ff', dark: '#071d4d', filament: '#e8f0ff' }
        ],
        classicVintage: [
            { base: '#b81d24', bright: '#ff5e52', dark: '#3b0407', filament: '#ffecc7' },
            { base: '#d47f17', bright: '#ffcf66', dark: '#472703', filament: '#fff5d6' },
            { base: '#156b38', bright: '#4ab874', dark: '#051f10', filament: '#e3ffdb' },
            { base: '#1b4a96', bright: '#5e94ff', dark: '#05132e', filament: '#e0ecff' },
            { base: '#d6b376', bright: '#ffedc2', dark: '#4f3b18', filament: '#ffffff' }
        ],
        classicPhoto: [
            { base: '#d6191f', bright: '#ff5c4d', dark: '#470407', filament: '#fff4d1' },
            { base: '#17753e', bright: '#4fd17b', dark: '#062412', filament: '#e6ffda' },
            { base: '#e6c381', bright: '#fff2c9', dark: '#57411c', filament: '#ffffff' }
        ],
        multicolor: [
            { base: '#d6191f', bright: '#ff5c4d', dark: '#470407', filament: '#fff4d1' },
            { base: '#e69e12', bright: '#ffe066', dark: '#543402', filament: '#fffbe6' },
            { base: '#178a45', bright: '#4ee080', dark: '#062913', filament: '#e6ffda' },
            { base: '#1c58d9', bright: '#6eaaff', dark: '#061747', filament: '#e6f2ff' },
            { base: '#e06214', bright: '#ffae5c', dark: '#521d02', filament: '#fff3e0' },
            { base: '#a82499', bright: '#ed6be0', dark: '#360731', filament: '#ffe6fa' }
        ]
    };

    const state = {
        enabled: true,
        density: 25,
        glow: 100,
        mode: 'combination',
        palette: 'fourColors',
        customColor: '#ff5e3a'
    };

    let atmosphereActive = false;
    let initialized = false;
    let layerEl = null;
    let canvas = null;
    let ctx = null;
    let dpr = 1;
    let viewH = window.innerHeight;
    let bulbItems = [];
    let spriteSets = [];
    let rafId = null;
    let lastTimeMs = 0;
    let smoothWindX = 0;
    let smoothWindY = 0;
    let wavePhase = 0;

    function clamp(v, min, max) { return v < min ? min : (v > max ? max : v); }
    function seeded(seed) { const x = Math.sin(seed * 91.3458) * 47453.5453; return x - Math.floor(x); }

    function hexToRgb(hex) {
        const clean = String(hex || '#ff5e3a').replace('#', '');
        const num = parseInt(clean, 16) || 0;
        return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
    }

    function rgbToHex(r, g, b) {
        const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
        return '#' + c(r) + c(g) + c(b);
    }

    function rgba(hex, alpha) {
        const { r, g, b } = hexToRgb(hex);
        return `rgba(${r},${g},${b},${alpha})`;
    }

    function makeCustomColorDef(hex) {
        const { r, g, b } = hexToRgb(hex);
        return {
            base: hex,
            bright: rgbToHex(r + (255 - r) * 0.58, g + (255 - g) * 0.58, b + (255 - b) * 0.58),
            dark: rgbToHex(r * 0.3, g * 0.3, b * 0.3),
            filament: rgbToHex(r + (255 - r) * 0.88, g + (255 - g) * 0.88, b + (255 - b) * 0.88)
        };
    }

    function getPaletteColors() {
        if (state.palette === 'custom') return [makeCustomColorDef(state.customColor)];
        return PALETTES[state.palette] || PALETTES.fourColors;
    }

    function buildBulbSprite(colorDef, isLit) {
        const candlePath =
            'M 9.2 19.0 C 5.4 24.4, 5.2 31.4, 8.2 37.8 C 10.8 43.2, 14.4 47.8, 17 51.2 C 19.6 47.8, 23.2 43.2, 25.8 37.8 C 28.8 31.4, 28.6 24.4, 24.8 19.0 Z';
        const svg = `<svg viewBox="0 0 34 52" width="${BULB_W * SPRITE_SCALE}" height="${BULB_H * SPRITE_SCALE}" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="s" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="#0b1d14"/><stop offset="28%" stop-color="#224a36"/>
              <stop offset="56%" stop-color="#142e21"/><stop offset="100%" stop-color="#07120c"/>
            </linearGradient>
            <radialGradient id="g" cx="48%" cy="46%" r="60%">
              <stop offset="0%" stop-color="${colorDef.bright}" stop-opacity="0.98"/>
              <stop offset="54%" stop-color="${colorDef.base}" stop-opacity="0.96"/>
              <stop offset="100%" stop-color="${colorDef.dark}" stop-opacity="0.99"/>
            </radialGradient>
            <radialGradient id="c" cx="50%" cy="48%" r="52%">
              <stop offset="0%" stop-color="#ffffff" stop-opacity="1"/>
              <stop offset="36%" stop-color="${colorDef.filament}" stop-opacity="0.92"/>
              <stop offset="100%" stop-color="${colorDef.base}" stop-opacity="0"/>
            </radialGradient>
          </defs>
          <path d="M 11.2 1.2 C 12.2 2.4, 12.6 3.8, 12.8 5.2" fill="none" stroke="#183929" stroke-width="2.2" stroke-linecap="round"/>
          <path d="M 22.8 1.2 C 21.8 2.4, 21.4 3.8, 21.2 5.2" fill="none" stroke="#0e2218" stroke-width="2.2" stroke-linecap="round"/>
          <path d="M 9.8 2.6 Q 17 -0.8 24.2 2.6 L 23.6 5.6 L 10.4 5.6 Z" fill="#10251b" stroke="#07120c" stroke-width="0.6"/>
          <path d="M 10.4 4.2 L 23.6 4.2 L 24.8 17.0 C 24.8 18.6 9.2 18.6 9.2 17.0 Z" fill="url(#s)"/>
          <line x1="10.0" y1="7.4" x2="24.0" y2="7.4" stroke="#08140e" stroke-width="1"/>
          <line x1="9.6" y1="10.5" x2="24.4" y2="10.5" stroke="#08140e" stroke-width="1"/>
          <line x1="9.3" y1="13.6" x2="24.7" y2="13.6" stroke="#08140e" stroke-width="1"/>
          <rect x="8.6" y="16.4" width="16.8" height="3.4" rx="1.4" fill="#1c3c2b" stroke="#09150f" stroke-width="0.65"/>
          <path d="${candlePath}" fill="url(#g)"/>
          <path d="M 14.2 22.8 L 15.0 32.0 M 19.8 22.8 L 19.0 32.0 M 15.0 32.0 Q 17 36.2 19.0 32.0" stroke="rgba(255,255,240,0.28)" stroke-width="0.95" fill="none"/>
          ${isLit
            ? `<ellipse cx="17" cy="31.5" rx="7.6" ry="9.4" fill="url(#c)"/>
               <path d="M 14.2 22.8 L 15.0 32.0 M 19.8 22.8 L 19.0 32.0 M 15.0 32.0 Q 17 36.2 19.0 32.0" stroke="#fffef2" stroke-width="1.05" fill="none" opacity="0.92"/>`
            : `<path d="${candlePath}" fill="#070a0d" fill-opacity="0.52"/>`}
          <path d="M 10.6 22.4 C 7.6 28.0, 8.2 35.0, 12.6 43.6" stroke="rgba(255,255,255,0.68)" stroke-width="1.75" stroke-linecap="round" fill="none"/>
          <ellipse cx="10.8" cy="28.2" rx="1.35" ry="3.0" fill="rgba(255,255,255,0.84)" transform="rotate(-12 10.8 28.2)"/>
        </svg>`;
        const w = BULB_W * SPRITE_SCALE;
        const h = BULB_H * SPRITE_SCALE;
        const spriteCanvas = document.createElement('canvas');
        spriteCanvas.width = w;
        spriteCanvas.height = h;
        spriteCanvas._ready = false;

        const img = new Image();
        img.onload = () => {
            const sCtx = spriteCanvas.getContext('2d');
            if (sCtx) {
                sCtx.clearRect(0, 0, w, h);
                sCtx.drawImage(img, 0, 0, w, h);
                spriteCanvas._ready = true;
            }
        };
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        return spriteCanvas;
    }

    function buildHaloSprite(colorDef) {
        const size = 96;
        const c = document.createElement('canvas');
        c.width = size; c.height = size;
        const gCtx = c.getContext('2d');
        const half = size * 0.5;
        const g = gCtx.createRadialGradient(half, half, 0, half, half, half);
        g.addColorStop(0, rgba(colorDef.bright, 0.62));
        g.addColorStop(0.32, rgba(colorDef.base, 0.28));
        g.addColorStop(0.65, rgba(colorDef.base, 0.06));
        g.addColorStop(1, 'rgba(0,0,0,0)');
        gCtx.fillStyle = g;
        gCtx.fillRect(0, 0, size, size);
        return c;
    }

    function rebuildSprites() {
        const colors = getPaletteColors();
        spriteSets = colors.map(cd => ({
            lit: buildBulbSprite(cd, true),
            off: buildBulbSprite(cd, false),
            halo: buildHaloSprite(cd)
        }));
    }

    function resizeCanvas() {
        if (!canvas) return;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        viewH = Math.max(window.innerHeight, 320);
        canvas.width = Math.round(WIRE_W * dpr);
        canvas.height = Math.round(viewH * dpr);
    }

    function getBaseWireX(y, height) {
        const u = clamp(y / height, 0, 1);
        return WIRE_CX + Math.sin(u * Math.PI * 2) * 5.0;
    }

    function getWindOffsetX(y, height, phase, windX, windY) {
        const absWX = Math.abs(windX);
        const absWY = Math.abs(windY);
        if (absWX < 0.01 && absWY < 0.01) return 0;
        const u = clamp(y / height, 0, 1);
        const flex = Math.abs(Math.sin(u * Math.PI * 2));
        const clampedW = clamp(windX, -2.0, 2.0);
        const effX = Math.min(1.2, absWX);
        const effY = Math.min(1.2, absWY);
        const pushX = clampedW * 11.5;
        const gustWave = Math.sin(phase - u * 4.2) * (effX * 4.2 + effY * 4.8);
        const vertFlutter = effY > 0.01 ? Math.sin(phase * 0.57 + u * 2.1) * (effY * 2.4) : 0;
        return flex * (pushX + gustWave + vertFlutter);
    }

    function getDynamicWireX(y, height, phase, windX, windY) {
        return getBaseWireX(y, height) + getWindOffsetX(y, height, phase, windX, windY);
    }

    function renderGarlandLayout() {
        resizeCanvas();
        if (!spriteSets.length) rebuildSprites();
        const count = clamp(state.density, 8, 40);
        const topPad = 24, bottomPad = 28;
        const span = Math.max(40, viewH - topPad - bottomPad);
        bulbItems = [];
        for (let i = 0; i < count; i++) {
            const progress = count === 1 ? 0.5 : i / (count - 1);
            const jitterY = (seeded(i + 17) - 0.5) * (span / count) * 0.22;
            const y = clamp(topPad + progress * span + jitterY, 12, viewH - 12);
            const side = i % 2 === 0 ? -1 : 1;
            const angleDeg = side * (42 + seeded(i + 41) * 64) + (seeded(i + 79) - 0.5) * 16;
            bulbItems.push({
                y,
                baseAngleRad: angleDeg * Math.PI / 180,
                spriteIdx: i % spriteSets.length,
                phase: seeded(i + 109) * Math.PI * 2,
                speed: 1.4 + seeded(i + 211) * 2.1
            });
        }
    }

    function isActive() { return atmosphereActive && state.enabled; }

    function drawWire(phase, windX, windY) {
        const steps = clamp(Math.floor(viewH / 16), 32, 64);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
            const y = -8 + (i / steps) * (viewH + 16);
            const x = getDynamicWireX(y, viewH, phase, windX, windY) - Math.sin(y * 0.24 + 1.1) * 1.8;
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#0e2218';
        ctx.lineWidth = 2.4;
        ctx.stroke();

        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
            const y = -8 + (i / steps) * (viewH + 16);
            const x = getDynamicWireX(y, viewH, phase, windX, windY) + Math.sin(y * 0.24 + 1.1) * 1.8;
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#183929';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
            const y = -8 + (i / steps) * (viewH + 16);
            const x = getDynamicWireX(y, viewH, phase, windX, windY) + Math.sin(y * 0.24 + 1.1) * 1.8 - 0.5;
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = 'rgba(45,97,70,0.72)';
        ctx.lineWidth = 0.7;
        ctx.stroke();

        ctx.fillStyle = '#142e21';
        ctx.strokeStyle = '#08140e';
        ctx.lineWidth = 0.9;
        const clipYs = [viewH * 0.5];
        for (let i = 0; i < clipYs.length; i++) {
            ctx.beginPath();
            ctx.arc(WIRE_CX, clipYs[i], 3.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }
    }

    function animate(timeMs) {
        if (!isActive() || document.hidden || !ctx) { rafId = null; return; }
        if (!lastTimeMs) lastTimeMs = timeMs;
        const dt = Math.min((timeMs - lastTimeMs) * 0.001, 0.05);
        lastTimeMs = timeMs;
        const t = timeMs * 0.001;

        const snowWind = (typeof window.getSnowWind === 'function') ? window.getSnowWind() : null;
        const targetWindX = snowWind ? (snowWind.x || 0) : 0;
        const targetWindY = snowWind ? (snowWind.y || 0) : 0;
        smoothWindX += (targetWindX - smoothWindX) * Math.min(1, dt * 2.8);
        smoothWindY += (targetWindY - smoothWindY) * Math.min(1, dt * 2.8);
        const absW = Math.min(1.6, Math.hypot(smoothWindX, smoothWindY));
        wavePhase += dt * (1.35 + absW * 1.15);

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, WIRE_W, viewH);
        drawWire(wavePhase, smoothWindX, smoothWindY);

        const len = bulbItems.length;
        const mode = state.mode;
        const activeMode = mode === 'combination'
            ? ['inWaves', 'sequential', 'sloGlo', 'chasing', 'slowFade', 'twinkle', 'steady'][Math.floor(t / 7) % 7]
            : mode;
        const isLightTheme = document.body.getAttribute('data-theme') === 'light';
        const haloScale = (state.glow / 100);
        const haloSize = HALO_BASE_SIZE * haloScale;
        const haloAlphaMult = isLightTheme ? 0.6 : 1.0;

        for (let i = 0; i < len; i++) {
            const item = bulbItems[i];
            const sprite = spriteSets[item.spriteIdx];
            if (!sprite) continue;

            const x = getDynamicWireX(item.y, viewH, wavePhase, smoothWindX, smoothWindY);
            let angle = item.baseAngleRad;
            if (absW > 0.008) {
                const xNext = getDynamicWireX(item.y + 4, viewH, wavePhase, smoothWindX, smoothWindY);
                const xBase = getBaseWireX(item.y, viewH);
                const xBaseNext = getBaseWireX(item.y + 4, viewH);
                const slopeRad = Math.atan2(xNext - x, 4) - Math.atan2(xBaseNext - xBase, 4);
                const lagRad = Math.sin(wavePhase * 1.1 + item.phase) * (Math.min(1.2, absW) * 0.075);
                angle = item.baseAngleRad - slopeRad * 0.85 + lagRad;
            }

            let opacity = 1;
            if (activeMode === 'inWaves') {
                opacity = 0.05 + 0.95 * Math.pow(0.5 + 0.5 * Math.sin(t * 3.8 - i * 0.65), 2.4);
            } else if (activeMode === 'sequential') {
                const step = Math.floor(t * (Math.sin(t * 0.5) > 0 ? 4.2 : 1.7)) % 2;
                opacity = (i % 2 === step) ? 1 : 0.06;
            } else if (activeMode === 'sloGlo') {
                const cross = 0.5 + 0.5 * Math.sin(t * 1.4);
                opacity = 0.08 + 0.92 * (i % 2 === 0 ? cross : 1 - cross);
            } else if (activeMode === 'chasing') {
                const head = (t * 7.5) % len;
                let dist = Math.abs(i - head);
                dist = Math.min(dist, len - dist);
                const flash = Math.sin(t * 18 + i * 2.1) > 0.72 ? 1 : 0.08;
                opacity = dist < 2.2 ? Math.max(0.1, 1 - dist / 2.2) : flash;
            } else if (activeMode === 'slowFade') {
                opacity = 0.06 + 0.94 * (0.5 + 0.5 * Math.sin(t * 1.15));
            } else if (activeMode === 'twinkle') {
                const wave = Math.sin(t * (item.speed * 1.6) + item.phase);
                const spark = Math.sin(t * 9.5 + i * 3.7) > 0.86 ? 1 : 0;
                opacity = Math.max(spark, 0.18 + 0.82 * Math.pow(0.5 + 0.5 * wave, 2.2));
            }

            ctx.save();
            ctx.translate(x, item.y);
            ctx.rotate(angle);

            if (haloScale > 0.02 && opacity > 0.04) {
                ctx.globalAlpha = opacity * haloAlphaMult;
                ctx.drawImage(sprite.halo, -haloSize * 0.5, 16.5 - haloSize * 0.5, haloSize, haloSize);
            }

            if (opacity < 0.96 && sprite.off._ready) {
                ctx.globalAlpha = 1;
                ctx.drawImage(sprite.off, -BULB_W * 0.5, -2.2, BULB_W, BULB_H);
            }
            if (opacity > 0.04 && sprite.lit._ready) {
                ctx.globalAlpha = opacity;
                ctx.drawImage(sprite.lit, -BULB_W * 0.5, -2.2, BULB_W, BULB_H);
            }

            ctx.restore();
        }
        ctx.globalAlpha = 1;

        rafId = requestAnimationFrame(animate);
    }

    function startLoopIfNeeded() {
        if (!isActive() || document.hidden || rafId !== null) return;
        lastTimeMs = performance.now();
        rafId = requestAnimationFrame(animate);
    }

    function stopLoop() {
        if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    }

    function syncVisibility() {
        const show = isActive();
        if (layerEl) layerEl.style.display = show ? 'block' : 'none';
        if (show) {
            renderGarlandLayout();
            startLoopIfNeeded();
        } else {
            stopLoop();
        }
    }

    function syncControlsUI() {
        const enCb = document.getElementById('garlandEnabledCheckBox');
        const group = document.getElementById('garlandControlsGroup');
        if (enCb) enCb.checked = state.enabled;
        if (group) {
            group.style.opacity = state.enabled ? '1' : '0.45';
            group.style.pointerEvents = state.enabled ? 'auto' : 'none';
        }
        const dS = document.getElementById('garlandDensitySlider'), dV = document.getElementById('garlandDensityVal');
        if (dS) dS.value = state.density;
        if (dV) dV.textContent = String(state.density);
        const gS = document.getElementById('garlandGlowSlider'), gV = document.getElementById('garlandGlowVal');
        if (gS) gS.value = state.glow;
        if (gV) gV.textContent = `${state.glow}%`;
        const mSel = document.getElementById('garlandModeSelect');
        if (mSel) mSel.value = state.mode;
        const pSel = document.getElementById('garlandPaletteSelect');
        if (pSel) pSel.value = state.palette;
        const cRow = document.getElementById('garlandCustomColorRow');
        const cInp = document.getElementById('garlandCustomColorInput');
        if (cRow) cRow.style.display = state.palette === 'custom' ? 'flex' : 'none';
        if (cInp) cInp.value = state.customColor;
    }

    function triggerSave() { if (typeof saveAllSettings === 'function') saveAllSettings(); }

    function bindEvents() {
        const enCb = document.getElementById('garlandEnabledCheckBox');
        if (enCb) enCb.addEventListener('change', () => {
            state.enabled = enCb.checked;
            syncControlsUI(); syncVisibility(); triggerSave();
        });

        const dS = document.getElementById('garlandDensitySlider');
        if (dS) dS.addEventListener('input', () => {
            state.density = clamp(parseInt(dS.value, 10) || 25, 8, 40);
            const dV = document.getElementById('garlandDensityVal'); if (dV) dV.textContent = String(state.density);
            if (isActive()) renderGarlandLayout();
            triggerSave();
        });

        const gS = document.getElementById('garlandGlowSlider');
        if (gS) gS.addEventListener('input', () => {
            state.glow = clamp(parseInt(gS.value, 10) || 0, 0, 150);
            const gV = document.getElementById('garlandGlowVal'); if (gV) gV.textContent = `${state.glow}%`;
            triggerSave();
        });

        const mSel = document.getElementById('garlandModeSelect');
        if (mSel) mSel.addEventListener('change', () => { state.mode = mSel.value || 'combination'; triggerSave(); });

        const pSel = document.getElementById('garlandPaletteSelect');
        if (pSel) pSel.addEventListener('change', () => {
            state.palette = pSel.value || 'fourColors';
            rebuildSprites();
            syncControlsUI();
            if (isActive()) renderGarlandLayout();
            triggerSave();
        });

        const cInp = document.getElementById('garlandCustomColorInput');
        if (cInp) cInp.addEventListener('input', () => {
            state.customColor = cInp.value || '#ff5e3a';
            if (state.palette === 'custom') {
                rebuildSprites();
                if (isActive()) renderGarlandLayout();
            }
            triggerSave();
        });

        let resizeTimer = null;
        window.addEventListener('resize', () => {
            if (!isActive()) return;
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(renderGarlandLayout, 100);
        });

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) stopLoop();
            else startLoopIfNeeded();
        });
    }

    function init() {
        if (initialized) return;
        initialized = true;
        layerEl = document.getElementById('garlandLayer');
        if (!layerEl) return;
        layerEl.innerHTML = '';
        canvas = document.createElement('canvas');
        canvas.className = 'garland-canvas';
        layerEl.appendChild(canvas);
        ctx = canvas.getContext('2d', { alpha: true });
        rebuildSprites();
        bindEvents();
        syncControlsUI();
        syncVisibility();
    }

    window.setGarlandAtmosphereActive = function (active) {
        init();
        atmosphereActive = !!active;
        syncVisibility();
    };

    window.getGarlandSettingsForSave = function () {
        return {
            enabled: state.enabled,
            density: state.density,
            glow: state.glow,
            mode: state.mode,
            palette: state.palette,
            customColor: state.customColor
        };
    };

    window.applyGarlandSettings = function (saved) {
        init();
        if (saved && typeof saved === 'object') {
            if (saved.enabled !== undefined) state.enabled = !!saved.enabled;
            if (typeof saved.density === 'number') state.density = clamp(Math.round(saved.density), 8, 40);
            if (typeof saved.glow === 'number') state.glow = clamp(Math.round(saved.glow), 0, 150);
            if (typeof saved.mode === 'string') state.mode = saved.mode;
            if (typeof saved.palette === 'string') state.palette = saved.palette;
            if (typeof saved.customColor === 'string') state.customColor = saved.customColor;
        }
        rebuildSprites();
        syncControlsUI();
        syncVisibility();
    };

    if (document.readyState === 'complete') init();
    else document.addEventListener('DOMContentLoaded', init);
})();

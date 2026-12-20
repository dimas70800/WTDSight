let isRefEditMode = false;
let refEditTool = 'normal';

const REF_EDIT_FRINGE_LEVELS = 216;
const RESTORE_GHOST_ALPHA = 0.35;
let refEditHudPreviewUntil = 0;

const refEditStroke = {
    active: false,
    ref: null,
    canvas: null,
    ctx: null,
    mode: 'normal',
    color: { r: 0, g: 0, b: 0 },
    pointerId: null,
    beforeFullData: null,
    sourceData: null,
    strokeMask: null,
    lastImgPt: null,
    radiusPx: 10,
    hardness: 1,
    minX: 0,
    minY: 0,
    maxX: -1,
    maxY: -1
};

function getCurrentEditRef() {
    if (typeof referenceArray === 'undefined' || typeof currentReference === 'undefined') return null;
    return referenceArray[currentReference] || null;
}

function isRefEditActive() {
    if (typeof currentActiveTabId === 'undefined' || currentActiveTabId !== 'reference') return false;
    if (!isRefEditMode) return false;
    const ref = getCurrentEditRef();
    return !!(ref && ref.obj);
}

function isRefEditRestorePreview(index) {
    return isRefEditActive() && refEditTool === 'restore' && index === currentReference;
}

function isRefEditStrokeActive() {
    return refEditStroke.active;
}

function getRefEditThickness() {
    const input = el('refEditThicknessInput');
    const val = input ? parseFloat(input.value) : 25;
    return (isNaN(val) || val <= 0 ? 25 : val) * 0.001;
}

function getRefEditHardness() {
    const input = el('refEditHardnessInput');
    const val = input ? parseFloat(input.value) : 100;
    return Math.max(0, Math.min(100, isNaN(val) ? 100 : val)) / 100;
}

function getRefEditTolerance() {
    const input = el('refEditToleranceInput');
    const val = input ? parseInt(input.value, 10) : 32;
    return Math.max(0, Math.min(255, isNaN(val) ? 32 : val));
}

function getRefEditBrushColor() {
    const input = el('refEditColorInput');
    const hex = (input && /^#[0-9a-fA-F]{6}$/.test(input.value)) ? input.value : '#000000';
    return {
        r: parseInt(hex.slice(1, 3), 16),
        g: parseInt(hex.slice(3, 5), 16),
        b: parseInt(hex.slice(5, 7), 16)
    };
}

function syncNumberPair(rangeId, numId, rawVal, min, max, fallback, normalize) {
    const rangeEl = el(rangeId);
    const numEl = el(numId);
    if (!rangeEl || !numEl) return;

    if (rawVal === '' && !normalize) return;
    let parsed = parseFloat(rawVal);
    if (isNaN(parsed)) {
        if (!normalize) return;
        parsed = fallback;
    }
    const clamped = Math.max(min, Math.min(max, Math.round(parsed)));
    rangeEl.value = clamped;
    if (normalize || document.activeElement !== numEl) {
        numEl.value = clamped;
    }
}

function syncRefEditThickness(val, normalize = false) {
    syncNumberPair('refEditThicknessInput', 'refEditThicknessNumber', val, 1, 200, 25, normalize);
    if (isRefEditActive()) refEditHudPreviewUntil = performance.now() + 600;
}

function syncRefEditHardness(val, normalize = false) {
    syncNumberPair('refEditHardnessInput', 'refEditHardnessNumber', val, 0, 100, 100, normalize);
    if (isRefEditActive()) refEditHudPreviewUntil = performance.now() + 600;
}

function syncRefEditTolerance(val, normalize = false) {
    syncNumberPair('refEditToleranceInput', 'refEditToleranceNumber', val, 0, 255, 32, normalize);
}

function getRefEditLangText(key, ruFallback, enFallback) {
    if (typeof lang !== 'undefined' && lang[key]) return lang[key];
    const isEn = typeof lang !== 'undefined' && typeof en !== 'undefined' && lang === en;
    return isEn ? enFallback : ruFallback;
}

function updateRefEditUI() {
    const brushBtn = el('refEditToolBrushBtn');
    const normalBtn = el('refEditToolNormalBtn');
    const restoreBtn = el('refEditToolRestoreBtn');
    const magicBtn = el('refEditToolMagicBtn');
    const brushSettings = el('refEditBrushSettings');
    const colorContainer = el('refEditColorContainer');
    const magicSettings = el('refEditMagicSettings');

    const btnMap = [
        { btn: brushBtn, mode: 'brush' },
        { btn: normalBtn, mode: 'normal' },
        { btn: restoreBtn, mode: 'restore' },
        { btn: magicBtn, mode: 'magic' }
    ];

    for (const item of btnMap) {
        if (!item.btn) continue;
        const active = refEditTool === item.mode;
        item.btn.style.background = active ? 'var(--bg-main-panel)' : 'transparent';
        item.btn.style.color = active ? 'var(--text-white)' : 'inherit';
        item.btn.style.border = '1px solid var(--border-col)';
    }

    if (brushSettings) {
        brushSettings.style.display = (refEditTool === 'brush' || refEditTool === 'normal' || refEditTool === 'restore') ? 'flex' : 'none';
    }
    if (colorContainer) {
        colorContainer.style.display = (refEditTool === 'brush') ? 'flex' : 'none';
    }
    if (magicSettings) {
        magicSettings.style.display = (refEditTool === 'magic') ? 'flex' : 'none';
    }
    updateRefEditResetButtonState();
}

function updateRefEditResetButtonState() {
    const resetBtn = el('refEditResetBtn');
    if (!resetBtn) return;
    const ref = getCurrentEditRef();
    const canReset = !!(ref && ref.originalObj && !(typeof isEnhancing !== 'undefined' && isEnhancing) && (ref.editCanvas || ref.isEnhanced || (ref.obj && ref.obj !== ref.originalObj)));
    resetBtn.disabled = !canReset;
    resetBtn.style.opacity = canReset ? '1' : '0.5';
    resetBtn.style.cursor = canReset ? 'pointer' : 'not-allowed';
}

function resetRefImageToOriginal() {
    const ref = getCurrentEditRef();
    if (!ref || !ref.originalObj) return;
    const msg = getRefEditLangText(
        'refEditResetConfirm',
        'Все изменения изображения будут сброшены к оригиналу, продолжить?',
        'All image edits will be reset to the original, continue?'
    );
    if (!confirm(msg)) return;
    const oldObj = ref.obj;
    resetRefEditState(ref);
    if (oldObj && oldObj.src && oldObj.src.startsWith('blob:') && oldObj !== ref.originalObj) {
        URL.revokeObjectURL(oldObj.src);
    }
    ref.obj = ref.originalObj;
    ref.isEnhanced = false;
    if (typeof updateRefEnhanceButtonState === 'function') updateRefEnhanceButtonState();
    updateRefEditButtonState();
    if (typeof scheduleSaveReferences === 'function') scheduleSaveReferences();
}

function updateRefEditButtonState() {
    const btn = el('refEditBtn');
    const panel = el('refEditPanel');
    const ref = getCurrentEditRef();
    const hasImage = !!(ref && ref.obj);
    const enhancing = typeof isEnhancing !== 'undefined' && isEnhancing;

    if (!hasImage) {
        if (isRefEditMode) {
            isRefEditMode = false;
            cancelRefEditStroke();
            if (typeof canvas !== 'undefined') canvas.style.cursor = '';
        }
        if (panel) panel.style.display = 'none';
        if (btn) {
            btn.disabled = true;
            btn.style.opacity = '0.5';
            btn.style.cursor = 'not-allowed';
            btn.style.borderColor = 'var(--border-col)';
            btn.style.background = 'var(--input-bg)';
        }
        return;
    }

    if (enhancing) {
        cancelRefEditStroke();
        if (typeof canvas !== 'undefined') canvas.style.cursor = '';
        if (btn) {
            btn.disabled = true;
            btn.style.opacity = '0.7';
            btn.style.cursor = 'wait';
            btn.style.borderColor = 'var(--border-col)';
            btn.style.background = isRefEditMode ? 'var(--bg-main-panel)' : 'var(--input-bg)';
        }
        if (panel) {
            panel.style.display = isRefEditMode ? 'flex' : 'none';
        }
        updateRefEditUI();
        return;
    }

    if (btn) {
        btn.disabled = false;
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
        btn.style.borderColor = 'var(--border-col)';
        btn.style.background = isRefEditMode ? 'var(--bg-main-panel)' : 'var(--input-bg)';
    }
    if (panel) {
        panel.style.display = isRefEditMode ? 'flex' : 'none';
    }
    updateRefEditUI();
}

function toggleRefEditMenu(forceState) {
    const ref = getCurrentEditRef();
    if (!ref || !ref.obj) return;
    if (typeof isEnhancing !== 'undefined' && isEnhancing) return;

    const next = (forceState !== undefined) ? !!forceState : !isRefEditMode;
    if (next === isRefEditMode) return;

    isRefEditMode = next;
    if (!isRefEditMode) {
        cancelRefEditStroke();
        if (typeof canvas !== 'undefined') canvas.style.cursor = '';
    } else if (refEditTool === 'restore' && ref.editCanvas) {
        ref.restoreGhostDirty = true;
    }
    updateRefEditButtonState();
}

function setRefEditTool(mode) {
    if (mode !== 'brush' && mode !== 'normal' && mode !== 'restore' && mode !== 'magic') return;
    cancelRefEditStroke();
    refEditTool = mode;
    if (mode === 'restore') {
        const ref = getCurrentEditRef();
        if (ref && ref.editCanvas) ref.restoreGhostDirty = true;
    }
    updateRefEditUI();
}

function resetRefEditState(ref) {
    if (!ref) return;
    if (refEditStroke.active && refEditStroke.ref === ref) {
        cancelRefEditStroke();
    }
    if (ref.editCanvas) {
        ref.editCanvas.width = 0;
        ref.editCanvas.height = 0;
        ref.editCanvas = null;
    }
    if (ref.restoreGhostCanvas) {
        ref.restoreGhostCanvas.width = 0;
        ref.restoreGhostCanvas.height = 0;
        ref.restoreGhostCanvas = null;
    }
    ref.editSource = null;
    ref.editSourceData = null;
    ref.restoreGhostDirty = false;
    ref.editedBlob = null;
    ref.editBlobDirty = false;
    ref._editBlobVersion = (ref._editBlobVersion || 0) + 1;
    if (ref._sampleCanvas) {
        ref._sampleCanvas.width = 0;
        ref._sampleCanvas.height = 0;
        ref._sampleCanvas = null;
    }
    ref._sampleSrc = null;
    ref._sampleBlocked = false;
}

function ensureRefEditSourceData(ref) {
    if (!ref || !ref.editSource) return null;

    const w = ref.editCanvas ? ref.editCanvas.width : (ref.editSource.naturalWidth || ref.editSource.width);
    const h = ref.editCanvas ? ref.editCanvas.height : (ref.editSource.naturalHeight || ref.editSource.height);
    if (!w || !h) return null;

    if (ref.editSourceData && ref.editSourceData.width === w && ref.editSourceData.height === h) {
        return ref.editSourceData;
    }

    const srcC = document.createElement('canvas');
    srcC.width = w;
    srcC.height = h;
    const srcCtx = srcC.getContext('2d', { willReadFrequently: true });
    srcCtx.drawImage(ref.editSource, 0, 0, w, h);
    ref.editSourceData = srcCtx.getImageData(0, 0, w, h);
    srcC.width = 0;
    srcC.height = 0;
    return ref.editSourceData;
}

function scheduleSaveRefEdit(ref) {
    if (!ref || !ref.editCanvas) return;
    ref.editBlobDirty = true;
    ref._editBlobVersion = (ref._editBlobVersion || 0) + 1;
    const version = ref._editBlobVersion;
    const canvasRef = ref.editCanvas;

    if (typeof isSaveRefOnReload !== 'undefined' && !isSaveRefOnReload) return;
    canvasRef.toBlob((blob) => {
        if (ref._editBlobVersion !== version || ref.editCanvas !== canvasRef) return;
        ref.editedBlob = blob;
        ref.editBlobDirty = false;
        if (typeof scheduleSaveReferences === 'function') scheduleSaveReferences();
    }, 'image/png');
}

function ensureRefEditCanvas(ref) {
    if (!ref || !ref.obj) return null;
    if (!ref.editSource) {
        ref.editSource = ref.obj;
    }
    const w = ref.editSource.naturalWidth || ref.editSource.width;
    const h = ref.editSource.naturalHeight || ref.editSource.height;
    if (!w || !h) return null;

    if (!ref.editCanvas) {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const cCtx = c.getContext('2d', { willReadFrequently: true });
        cCtx.drawImage(ref.editSource, 0, 0, w, h);
        cCtx.getImageData(0, 0, 1, 1);
        ref.editCanvas = c;
        ref.obj = c;
        ref.restoreGhostDirty = true;
    }

    ensureRefEditSourceData(ref);
    return ref.editCanvas;
}

function showRefEditCorsError() {
    const msg = getRefEditLangText(
        'refEditCorsError',
        'Невозможно редактировать это изображение из-за ограничений CORS сервера',
        'Cannot edit this image due to server CORS restrictions'
    );
    if (typeof showNotification === 'function') showNotification(msg, true);
    else alert(msg);
}

function updateRestoreGhostRect(ref, x0, y0, w, h) {
    if (!ref || !ref.editCanvas || !ref.editSourceData || !ref.restoreGhostCanvas) return;
    const editCtx = ref.editCanvas.getContext('2d', { willReadFrequently: true });
    const curData = editCtx.getImageData(x0, y0, w, h).data;
    const srcData = ref.editSourceData.data;
    const fullW = ref.editCanvas.width;

    const ghostCtx = ref.restoreGhostCanvas.getContext('2d', { willReadFrequently: true });
    const ghostImg = ghostCtx.createImageData(w, h);
    const out = ghostImg.data;

    for (let y = 0; y < h; y++) {
        const srcRowOffset = ((y0 + y) * fullW + x0) * 4;
        const localRowOffset = y * w * 4;
        for (let x = 0; x < w; x++) {
            const li = localRowOffset + x * 4;
            const si = srcRowOffset + x * 4;
            const diffA = srcData[si + 3] - curData[li + 3];
            if (diffA > 0) {
                out[li] = srcData[si];
                out[li + 1] = srcData[si + 1];
                out[li + 2] = srcData[si + 2];
                out[li + 3] = Math.round(diffA * RESTORE_GHOST_ALPHA);
            }
        }
    }
    ghostCtx.putImageData(ghostImg, x0, y0);
}

function getRefRestoreGhostCanvas(ref) {
    if (!ref || !ref.editCanvas) return null;
    if (!ref.editSourceData && !ensureRefEditSourceData(ref)) return null;
    const w = ref.editCanvas.width;
    const h = ref.editCanvas.height;
    if (!w || !h) return null;

    if (!ref.restoreGhostCanvas || ref.restoreGhostCanvas.width !== w || ref.restoreGhostCanvas.height !== h) {
        const gc = document.createElement('canvas');
        gc.width = w;
        gc.height = h;
        ref.restoreGhostCanvas = gc;
        ref.restoreGhostDirty = true;
    }

    if (ref.restoreGhostDirty) {
        updateRestoreGhostRect(ref, 0, 0, w, h);
        ref.restoreGhostDirty = false;
    }
    return ref.restoreGhostCanvas;
}

function sightToRefPixel(ref, sightPos) {
    if (!ref || !ref.obj || Math.abs(ref.size) <= 1e-6) return null;
    const imgW = ref.obj.width;
    const imgH = ref.obj.height;
    if (!imgW || !imgH) return null;

    const refW = ref.size * (imgW / imgH);
    const refH = ref.size;
    const theta = (ref.rotation || 0) * Math.PI / 180;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    const dx = sightPos.x - ref.x;
    const dy = sightPos.y - ref.y;
    const localX = dx * cos + dy * sin;
    const localY = -dx * sin + dy * cos;

    return {
        x: (localX / refW + 0.5) * imgW,
        y: (localY / refH + 0.5) * imgH,
        imgW,
        imgH
    };
}

function stampBrushDab(cx, cy) {
    const st = refEditStroke;
    if (!st.active) return;

    const w = st.canvas.width;
    const h = st.canvas.height;
    const r = st.radiusPx;
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const x1 = Math.min(w - 1, Math.ceil(cx + r + 1));
    const y1 = Math.min(h - 1, Math.ceil(cy + r + 1));
    if (x1 < x0 || y1 < y0) return;

    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    const patch = st.ctx.getImageData(x0, y0, bw, bh);
    const out = patch.data;
    const before = st.beforeFullData.data;
    const src = st.sourceData ? st.sourceData.data : null;
    const rSq = r * r;
    const inner = r * st.hardness;
    const feather = Math.max(1e-6, r - inner);
    let touched = false;

    for (let y = y0; y <= y1; y++) {
        const py = y + 0.5 - cy;
        const pySq = py * py;
        const rowOff = y * w;
        const localRow = (y - y0) * bw;
        for (let x = x0; x <= x1; x++) {
            const px = x + 0.5 - cx;
            const dSq = px * px + pySq;
            if (dSq >= rSq) continue;

            const idx = rowOff + x;
            if (st.strokeMask[idx] === 255) continue;

            const dist = Math.sqrt(dSq);
            let cov;
            if (st.hardness >= 1) {
                cov = dist <= r - 0.5 ? 255 : Math.max(0, Math.min(255, Math.round((r + 0.5 - dist) * 255)));
            } else {
                const t = dist <= inner ? 1 : Math.max(0, 1 - (dist - inner) / feather);
                const smooth = t * t * (3 - 2 * t);
                cov = Math.round(smooth * 255);
            }
            if (cov <= st.strokeMask[idx]) continue;
            st.strokeMask[idx] = cov;
            touched = true;

            const pi = (localRow + (x - x0)) * 4;
            const fi = idx * 4;
            const k = cov / 255;

            if (st.mode === 'brush') {
                const bA = before[fi + 3] / 255;
                const outA = k + bA * (1 - k);
                if (outA <= 0) {
                    out[pi] = 0;
                    out[pi + 1] = 0;
                    out[pi + 2] = 0;
                    out[pi + 3] = 0;
                } else {
                    const invA = 1 / outA;
                    const dstTerm = bA * (1 - k);
                    out[pi] = Math.min(255, Math.round((st.color.r * k + before[fi] * dstTerm) * invA));
                    out[pi + 1] = Math.min(255, Math.round((st.color.g * k + before[fi + 1] * dstTerm) * invA));
                    out[pi + 2] = Math.min(255, Math.round((st.color.b * k + before[fi + 2] * dstTerm) * invA));
                    out[pi + 3] = Math.min(255, Math.round(outA * 255));
                }
            } else if (st.mode === 'normal') {
                const origA = before[fi + 3];
                if (origA === 0) continue;
                const newA = Math.round(origA * (1 - k));
                if (newA <= 0) {
                    out[pi] = 0;
                    out[pi + 1] = 0;
                    out[pi + 2] = 0;
                    out[pi + 3] = 0;
                } else {
                    out[pi] = before[fi];
                    out[pi + 1] = before[fi + 1];
                    out[pi + 2] = before[fi + 2];
                    out[pi + 3] = newA;
                }
            } else if (src) {
                const bA = before[fi + 3];
                const sA = src[fi + 3];
                const outA = Math.round(bA + (sA - bA) * k);
                if (outA <= 0) {
                    out[pi] = 0;
                    out[pi + 1] = 0;
                    out[pi + 2] = 0;
                    out[pi + 3] = 0;
                } else {
                    out[pi] = Math.min(255, Math.round((before[fi] * bA + (src[fi] * sA - before[fi] * bA) * k) / outA));
                    out[pi + 1] = Math.min(255, Math.round((before[fi + 1] * bA + (src[fi + 1] * sA - before[fi + 1] * bA) * k) / outA));
                    out[pi + 2] = Math.min(255, Math.round((before[fi + 2] * bA + (src[fi + 2] * sA - before[fi + 2] * bA) * k) / outA));
                    out[pi + 3] = outA;
                }
            }
        }
    }

    if (!touched) return;
    st.ctx.putImageData(patch, x0, y0);
    if (st.mode === 'restore' && st.ref.restoreGhostCanvas) {
        updateRestoreGhostRect(st.ref, x0, y0, bw, bh);
    } else {
        st.ref.restoreGhostDirty = true;
    }

    if (x0 < st.minX) st.minX = x0;
    if (y0 < st.minY) st.minY = y0;
    if (x1 > st.maxX) st.maxX = x1;
    if (y1 > st.maxY) st.maxY = y1;
}

function applyBrushSegment(p0, p1) {
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const dist = Math.hypot(dx, dy);
    const step = Math.max(0.75, refEditStroke.radiusPx * 0.2);
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        stampBrushDab(p0.x + dx * t, p0.y + dy * t);
    }
}

function rgbDistance(data, idx, sr, sg, sb, sa) {
    const dr = data[idx] - sr;
    const dg = data[idx + 1] - sg;
    const db = data[idx + 2] - sb;

    if (data[idx + 3] === 255 && sa === 255) {
        return Math.max(0, dr, dg, db) - Math.min(0, dr, dg, db);
    }
    return Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db));
}

function magicErase(imageData, sx, sy, options = {}) {
    const {
        tolerance = 32,
        opacity = 100,
        contiguous = true,
        antiAlias = true
    } = options;

    const { width: w, height: h, data } = imageData;
    if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null;

    const seedIdx = (sy * w + sx) * 4;
    const sr = data[seedIdx];
    const sg = data[seedIdx + 1];
    const sb = data[seedIdx + 2];
    const sa = data[seedIdx + 3];
    const tol = Math.max(0, Math.floor(tolerance + 1e-3));

    const isSimilar = (p) => {
        const idx = p * 4;
        const a = data[idx + 3];
        if (sa === 0 && a === 0) return true;
        return rgbDistance(data, idx, sr, sg, sb, sa) <= tol && Math.abs(a - sa) <= tol;
    };

    const marks = new Uint8Array(w * h);
    let bx0 = w, by0 = h, bx1 = -1, by1 = -1;

    if (contiguous) {
        const stack = [sx, sy];
        while (stack.length > 0) {
            const y = stack.pop();
            const x = stack.pop();
            const row = y * w;
            if (marks[row + x] !== 0) continue;

            let l = x;
            let r = x;
            while (l > 0 && marks[row + l - 1] === 0 && isSimilar(row + l - 1)) l--;
            while (r + 1 < w && marks[row + r + 1] === 0 && isSimilar(row + r + 1)) r++;

            marks.fill(255, row + l, row + r + 1);
            if (l < bx0) bx0 = l;
            if (r > bx1) bx1 = r;
            if (y < by0) by0 = y;
            if (y > by1) by1 = y;

            for (const ny of [y - 1, y + 1]) {
                if (ny < 0 || ny >= h) continue;
                const nrow = ny * w;
                let inRun = false;
                for (let nx = l; nx <= r; nx++) {
                    const ok = marks[nrow + nx] === 0 && isSimilar(nrow + nx);
                    if (ok && !inRun) {
                        stack.push(nx, ny);
                    }
                    inRun = ok;
                }
            }
        }
    } else {
        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) {
                if (isSimilar(row + x)) {
                    marks[row + x] = 255;
                    if (x < bx0) bx0 = x;
                    if (x > bx1) bx1 = x;
                    if (y < by0) by0 = y;
                    if (y > by1) by1 = y;
                }
            }
        }
    }

    if (bx1 < bx0) return null;

    const pad = antiAlias ? 1 : 0;
    const x0 = Math.max(0, bx0 - pad);
    const y0 = Math.max(0, by0 - pad);
    const x1 = Math.min(w, bx1 + 1 + pad);
    const y1 = Math.min(h, by1 + 1 + pad);
    const bw = x1 - x0;
    const mask = new Uint8Array(bw * (y1 - y0));

    const touchesCore = (x, y) => {
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = x + dx;
                const ny = y + dy;
                if (nx >= 0 && ny >= 0 && nx < w && ny < h && marks[ny * w + nx] === 255) {
                    return true;
                }
            }
        }
        return false;
    };

    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            const mi = (y - y0) * bw + (x - x0);
            if (marks[y * w + x] === 255) {
                mask[mi] = 255;
            } else if (antiAlias && touchesCore(x, y)) {
                const idx = (y * w + x) * 4;
                const over = Math.max(0, rgbDistance(data, idx, sr, sg, sb, sa) - tol);
                const alpha = Math.min(data[idx + 3], sa);
                const k = Math.max(0, 1 - over / REF_EDIT_FRINGE_LEVELS) * (alpha / 255);
                mask[mi] = Math.round(k * 255);
            }
        }
    }

    const strength = Math.round((Math.min(100, Math.max(0, opacity)) * 255) / 100) / 255;
    let changedPixels = 0;

    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            const cov = mask[(y - y0) * bw + (x - x0)];
            if (cov === 0) continue;

            const idx = (y * w + x) * 4;
            const oldA = data[idx + 3];
            if (oldA === 0) continue;

            const k = (cov / 255) * strength;
            const newA = Math.round(oldA * (1 - k));
            if (k >= 1 || newA <= 0) {
                data[idx] = 0;
                data[idx + 1] = 0;
                data[idx + 2] = 0;
                data[idx + 3] = 0;
            } else {
                data[idx + 3] = newA;
            }
            changedPixels++;
        }
    }

    return { changedPixels, x0, y0, x1, y1 };
}

function cropImageDataRect(fullData, x0, y0, rw, rh) {
    const out = new ImageData(rw, rh);
    const src = fullData.data;
    const dst = out.data;
    const fw = fullData.width;
    for (let y = 0; y < rh; y++) {
        const sOff = ((y0 + y) * fw + x0) * 4;
        const dOff = y * rw * 4;
        dst.set(src.subarray(sOff, sOff + rw * 4), dOff);
    }
    return out;
}

function executeRefMagicErase(ref, imgPt) {
    const sx = Math.floor(imgPt.x);
    const sy = Math.floor(imgPt.y);
    if (sx < 0 || sy < 0 || sx >= imgPt.imgW || sy >= imgPt.imgH) return;

    let editCanvas;
    try {
        editCanvas = ensureRefEditCanvas(ref);
    } catch (err) {
        showRefEditCorsError();
        return;
    }
    if (!editCanvas) return;

    const editCtx = editCanvas.getContext('2d', { willReadFrequently: true });
    const w = editCanvas.width;
    const h = editCanvas.height;
    const current = editCtx.getImageData(0, 0, w, h);
    const beforeCopy = new Uint8ClampedArray(current.data);

    const allColorsCb = el('refEditAllColorsCheckbox');
    const antiAliasCb = el('refEditAntiAliasCheckbox');
    const result = magicErase(current, sx, sy, {
        tolerance: getRefEditTolerance(),
        opacity: 100,
        contiguous: !(allColorsCb && allColorsCb.checked),
        antiAlias: antiAliasCb ? antiAliasCb.checked : true
    });

    if (!result || result.changedPixels === 0) return;

    editCtx.putImageData(current, 0, 0);
    ref.restoreGhostDirty = true;

    const rw = result.x1 - result.x0;
    const rh = result.y1 - result.y0;
    const beforeRect = cropImageDataRect({ data: beforeCopy, width: w }, result.x0, result.y0, rw, rh);
    const afterRect = cropImageDataRect(current, result.x0, result.y0, rw, rh);

    if (typeof pushEvent === 'function') {
        pushEvent('ref_edit', {
            ref,
            canvas: editCanvas,
            x: result.x0,
            y: result.y0,
            w: rw,
            h: rh,
            before: beforeRect,
            after: afterRect
        });
    }
    scheduleSaveRefEdit(ref);
    updateRefEditResetButtonState();
}

function handleRefEditGlobalEnd(e) {
    if (!refEditStroke.active) return;
    if (e && e.type === 'pointerup' && e.button !== undefined && e.button !== 0 && e.pointerType !== 'touch') return;
    onRefEditPointerUp();
}

function bindRefEditGlobalEnd() {
    if (typeof window === 'undefined') return;
    window.addEventListener('pointerup', handleRefEditGlobalEnd, true);
    window.addEventListener('pointercancel', handleRefEditGlobalEnd, true);
    window.addEventListener('blur', handleRefEditGlobalEnd);
}

function unbindRefEditGlobalEnd() {
    if (typeof window === 'undefined') return;
    window.removeEventListener('pointerup', handleRefEditGlobalEnd, true);
    window.removeEventListener('pointercancel', handleRefEditGlobalEnd, true);
    window.removeEventListener('blur', handleRefEditGlobalEnd);
}

function onRefEditPointerDown(sightPos, pointerId = null) {
    if (typeof isEnhancing !== 'undefined' && isEnhancing) return;
    const ref = getCurrentEditRef();
    if (!ref || !ref.obj) return;
    const imgPt = sightToRefPixel(ref, sightPos);
    if (!imgPt) return;

    if (refEditTool === 'magic') {
        executeRefMagicErase(ref, imgPt);
        return;
    }

    let editCanvas;
    try {
        editCanvas = ensureRefEditCanvas(ref);
    } catch (err) {
        showRefEditCorsError();
        return;
    }
    if (!editCanvas) return;

    const editCtx = editCanvas.getContext('2d', { willReadFrequently: true });
    const w = editCanvas.width;
    const h = editCanvas.height;
    const radiusSight = getRefEditThickness() / 2;
    const radiusPx = Math.max(0.5, radiusSight * (imgPt.imgH / Math.abs(ref.size)));

    refEditStroke.active = true;
    refEditStroke.ref = ref;
    refEditStroke.canvas = editCanvas;
    refEditStroke.ctx = editCtx;
    refEditStroke.mode = refEditTool;
    refEditStroke.color = getRefEditBrushColor();
    refEditStroke.pointerId = pointerId;
    refEditStroke.beforeFullData = editCtx.getImageData(0, 0, w, h);
    refEditStroke.sourceData = ref.editSourceData;
    refEditStroke.strokeMask = new Uint8Array(w * h);
    refEditStroke.lastImgPt = imgPt;
    refEditStroke.radiusPx = radiusPx;
    refEditStroke.hardness = getRefEditHardness();
    refEditStroke.minX = w;
    refEditStroke.minY = h;
    refEditStroke.maxX = -1;
    refEditStroke.maxY = -1;

    bindRefEditGlobalEnd();
    if (pointerId != null && typeof canvas !== 'undefined' && canvas.setPointerCapture) {
        try { canvas.setPointerCapture(pointerId); } catch (e) {}
    }

    if (refEditTool === 'restore') {
        getRefRestoreGhostCanvas(ref);
    }

    stampBrushDab(imgPt.x, imgPt.y);
}

function onRefEditPointerMove(sightPos) {
    if (!refEditStroke.active) return;
    const imgPt = sightToRefPixel(refEditStroke.ref, sightPos);
    if (!imgPt) return;
    applyBrushSegment(refEditStroke.lastImgPt, imgPt);
    refEditStroke.lastImgPt = imgPt;
}

function onRefEditPointerUp() {
    if (!refEditStroke.active) return;
    const st = refEditStroke;
    st.active = false;
    unbindRefEditGlobalEnd();

    if (st.pointerId != null && typeof canvas !== 'undefined' && canvas.releasePointerCapture) {
        try {
            if (!canvas.hasPointerCapture || canvas.hasPointerCapture(st.pointerId)) {
                canvas.releasePointerCapture(st.pointerId);
            }
        } catch (e) {}
    }
    st.pointerId = null;

    if (st.maxX >= st.minX && st.maxY >= st.minY) {
        if (typeof pushEvent === 'function') {
            const rw = st.maxX - st.minX + 1;
            const rh = st.maxY - st.minY + 1;
            const beforeRect = cropImageDataRect(st.beforeFullData, st.minX, st.minY, rw, rh);
            const afterRect = st.ctx.getImageData(st.minX, st.minY, rw, rh);
            pushEvent('ref_edit', {
                ref: st.ref,
                canvas: st.canvas,
                x: st.minX,
                y: st.minY,
                w: rw,
                h: rh,
                before: beforeRect,
                after: afterRect
            });
        }
        scheduleSaveRefEdit(st.ref);
        updateRefEditResetButtonState();
    }

    st.beforeFullData = null;
    st.sourceData = null;
    st.strokeMask = null;
    st.lastImgPt = null;
    st.ref = null;
    st.canvas = null;
    st.ctx = null;
}

function cancelRefEditStroke() {
    if (refEditStroke.active) {
        onRefEditPointerUp();
    }
}

function applyRefEditHistory(data, useAfter) {
    if (!data || !data.ref || !data.canvas) return;
    if (data.ref.editCanvas !== data.canvas) return;
    const imgData = useAfter ? data.after : data.before;
    if (!imgData) return;
    const cCtx = data.canvas.getContext('2d', { willReadFrequently: true });
    cCtx.putImageData(imgData, data.x, data.y);
    data.ref.restoreGhostDirty = true;
    scheduleSaveRefEdit(data.ref);
    updateRefEditResetButtonState();
}

function parseHexRgb(hex, fallback = { r: 255, g: 255, b: 255 }) {
    if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return fallback;
    return {
        r: parseInt(hex.slice(1, 3), 16),
        g: parseInt(hex.slice(3, 5), 16),
        b: parseInt(hex.slice(5, 7), 16)
    };
}

function getRefEditContrastRgbStr(sightPos) {
    const bg = parseHexRgb(typeof ctxBgColor !== 'undefined' ? ctxBgColor : '#ffffff');
    let r = bg.r, g = bg.g, b = bg.b;

    const ref = getCurrentEditRef();
    const imgPt = (ref && ref.obj && sightPos) ? sightToRefPixel(ref, sightPos) : null;
    if (imgPt) {
        const sx = Math.floor(imgPt.x);
        const sy = Math.floor(imgPt.y);
        if (sx >= 0 && sy >= 0 && sx < imgPt.imgW && sy < imgPt.imgH) {
            let px = null;
            if (ref.editCanvas) {
                try {
                    const eCtx = ref.editCanvas.getContext('2d', { willReadFrequently: true });
                    px = eCtx.getImageData(sx, sy, 1, 1).data;
                } catch (e) {}
            } else if (!ref._sampleBlocked) {
                try {
                    if (!ref._sampleCanvas || ref._sampleSrc !== ref.obj) {
                        const maxDim = 256;
                        const scale = Math.min(1, maxDim / Math.max(imgPt.imgW, imgPt.imgH));
                        const sw = Math.max(1, Math.round(imgPt.imgW * scale));
                        const sh = Math.max(1, Math.round(imgPt.imgH * scale));
                        const sc = ref._sampleCanvas || document.createElement('canvas');
                        sc.width = sw;
                        sc.height = sh;
                        const sCtx = sc.getContext('2d', { willReadFrequently: true });
                        sCtx.drawImage(ref.obj, 0, 0, sw, sh);
                        sCtx.getImageData(0, 0, 1, 1);
                        ref._sampleCanvas = sc;
                        ref._sampleSrc = ref.obj;
                    }
                    const sc = ref._sampleCanvas;
                    const qx = Math.min(sc.width - 1, Math.floor((sx / imgPt.imgW) * sc.width));
                    const qy = Math.min(sc.height - 1, Math.floor((sy / imgPt.imgH) * sc.height));
                    px = sc.getContext('2d', { willReadFrequently: true }).getImageData(qx, qy, 1, 1).data;
                } catch (e) {
                    ref._sampleBlocked = true;
                }
            }
            if (px) {
                const a = px[3] / 255;
                r = px[0] * a + bg.r * (1 - a);
                g = px[1] * a + bg.g * (1 - a);
                b = px[2] * a + bg.b * (1 - a);
            }
        }
    }

    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    return lum >= 128 ? "0, 0, 0" : "255, 255, 255";
}

function drawBrushHardnessCircle(cx, cy, radiusPx, hardness, rgbStr, fillAlpha, strokeAlpha, strokeRgbStr = rgbStr) {
    if (radiusPx <= 0) return;
    ctx.save();

    if (fillAlpha > 0) {
        if (hardness >= 1) {
            ctx.fillStyle = `rgba(${rgbStr}, ${fillAlpha})`;
        } else {
            const innerR = radiusPx * hardness;
            const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, radiusPx);
            grad.addColorStop(0, `rgba(${rgbStr}, ${fillAlpha})`);
            grad.addColorStop(0.5, `rgba(${rgbStr}, ${fillAlpha * 0.5})`);
            grad.addColorStop(1, `rgba(${rgbStr}, 0)`);
            ctx.fillStyle = grad;
        }
        ctx.beginPath();
        ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
        ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(${strokeRgbStr}, ${strokeAlpha})`;
    ctx.lineWidth = getLineWidth(1.5);
    ctx.stroke();
    ctx.restore();
}

function drawRefEditOverlay() {
    const box = typeof getRefTransformBox === 'function' ? getRefTransformBox() : null;
    if (box) {
        ctx.save();
        ctx.lineWidth = getLineWidth(2);
        const cos = Math.cos(box.angle), sin = Math.sin(box.angle);
        const corners = [
            { x: -box.w / 2, y: -box.h / 2 }, { x: box.w / 2, y: -box.h / 2 },
            { x: box.w / 2, y: box.h / 2 }, { x: -box.w / 2, y: box.h / 2 }
        ].map(pt => v2disposSight2v2canvas({
            x: box.cx + pt.x * cos - pt.y * sin,
            y: box.cy + pt.x * sin + pt.y * cos
        }));

        ctx.beginPath();
        ctx.moveTo(corners[0].x, corners[0].y);
        corners.forEach(c => ctx.lineTo(c.x, c.y));
        ctx.closePath();

        ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
        ctx.stroke();

        ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
        ctx.setLineDash([6, 6]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
    }

    if ((refEditTool === 'brush' || refEditTool === 'normal' || refEditTool === 'restore') && !(typeof isEnhancing !== 'undefined' && isEnhancing)) {
        const radiusPx = sight2pixel(getRefEditThickness() / 2);
        const hardness = getRefEditHardness();
        let rgbStr;
        if (refEditTool === 'brush') {
            const c = getRefEditBrushColor();
            rgbStr = `${c.r}, ${c.g}, ${c.b}`;
        } else {
            rgbStr = refEditTool === 'restore' ? "46, 204, 113" : "235, 59, 59";
        }

        if (box && performance.now() < refEditHudPreviewUntil) {
            const centerScreen = v2disposSight2v2canvas({ x: box.cx, y: box.cy });
            const hudStrokeRgb = refEditTool === 'brush' ? getRefEditContrastRgbStr({ x: box.cx, y: box.cy }) : rgbStr;
            drawBrushHardnessCircle(centerScreen.x, centerScreen.y, radiusPx, hardness, rgbStr, 0.55, 0.9, hudStrokeRgb);
        }

        if (typeof canvasHover !== 'undefined' && canvasHover && typeof mousePosWindow !== 'undefined') {
            const hoverStrokeRgb = refEditTool === 'brush'
                ? getRefEditContrastRgbStr(typeof mousePos !== 'undefined' ? mousePos : null)
                : rgbStr;
            drawBrushHardnessCircle(
                mousePosWindow.x,
                mousePosWindow.y,
                radiusPx,
                hardness,
                rgbStr,
                hardness < 1 ? 0.22 : 0,
                0.9,
                hoverStrokeRgb
            );
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    updateRefEditButtonState();
    const tNum = el('refEditThicknessNumber');
    const hNum = el('refEditHardnessNumber');
    const tolNum = el('refEditToleranceNumber');
    if (tNum) tNum.addEventListener('change', () => syncRefEditThickness(tNum.value, true));
    if (hNum) hNum.addEventListener('change', () => syncRefEditHardness(hNum.value, true));
    if (tolNum) tolNum.addEventListener('change', () => syncRefEditTolerance(tolNum.value, true));
});

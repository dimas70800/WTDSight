const canvas = el("mainCanvas");
const ctx = canvas.getContext("2d", { willReadFrequently: false });

function resizeCanvas() {
    // Коэффициент масштабирования пикселей
    const dpr = window.devicePixelRatio || 1;

    // Физический размер холста
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);

    // CSS-размер холста
    canvas.style.width = window.innerWidth + 'px';
    canvas.style.height = window.innerHeight + 'px';
}
window.addEventListener("resize", resizeCanvas);

resizeCanvas();

// Positioning
let screenPos = { x: 0, y: 0 }; // In sight coordinates
let screenZoom = 1 / 1.21; // Sight scale * zoom * 2000 = pixels
// Zoom = 1 => 0.5 sight = 1000 pixels, zoom = 2 => 0.5 sight = 2000 pixels
function getBaseScale() {
    return canvas.height * (2000 / 2160);
}

// Эта функция будет возвращать коэффициент толщины
// Если экран меньше 4K, она будет уменьшать lineWidth
function getLineWidth(baseWidth) {
    return baseWidth * (canvas.height / 2160) * 1.5;
}

const rnd = (v) => Math.round(v * 10000000) / 10000000;

// Selection tool variables
let selectionRect = null;      // { startX, startY, endX, endY } в мировых координатах
let isSelecting = false;
let selectedObjectsSet = new Set();
let selectionShapeMode = 'rect';
let lassoPoints = [];

let transformState = {
    active: false,
    action: null,
    box: null,
    initialBox: null,
    initialMousePos: null,
    initialData: [],
    startAngle: 0,
    selectedIdsHash: "",
    boxStartCx: 0,
    boxStartCy: 0
};

const WT_TEXT_SIZE_SCALE = 0.018;
const WT_TEXT_BASELINE_OFFSET = 0.43;
const WT_TEXT_CAP_HEIGHT_EM = 0.711;
const WT_TEXT_LETTER_SPACING_EM = -0.04;
const WT_TEXT_X_OFFSET_EM = 0.018;
const WT_SYMBOL_CIRCLE_SCALE = 0.96;
const WT_SYMBOL_CIRCLE_RADIUS_EM = 0.36816 * WT_SYMBOL_CIRCLE_SCALE;

function drawScaledWTCircle(targetCtx, x, y, fontSizePx, withStroke) {
    targetCtx.beginPath();
    targetCtx.arc(x + 0.49885 * fontSizePx, y - 0.35550 * fontSizePx, WT_SYMBOL_CIRCLE_RADIUS_EM * fontSizePx, 0, Math.PI * 2);
    if (withStroke) targetCtx.stroke();
    targetCtx.fill();
}

function drawWTHorzBar(targetCtx, x, y, fontSizePx, withStroke) {
    const rx = x + 0.09033 * fontSizePx;
    const ry = y - 0.48242 * fontSizePx;
    const rw = 0.72363 * fontSizePx;
    const rh = 0.23291 * fontSizePx;
    if (withStroke) targetCtx.strokeRect(rx, ry, rw, rh);
    targetCtx.fillRect(rx, ry, rw, rh);
}

const SUPPORTS_CTX_LETTER_SPACING = typeof ctx.letterSpacing === 'string';
const wtCharEmCache = new Map();
const wtLineLayoutCache = new Map();
const WT_LINE_CACHE_LIMIT = 20000;

let staticSceneVersion = 0;
let staticSceneCanvas = null;
let staticSceneCtx = null;
let staticCacheBaseKey = "";
let staticCacheScale = 0;
let staticCacheScreenPos = { x: 0, y: 0 };
let staticCachePadX = 0;
let staticCachePadY = 0;

function invalidateStaticSceneCache() {
    staticSceneVersion++;
}
window.invalidateStaticSceneCache = invalidateStaticSceneCache;

function hookRenderCacheOnObjects(objsMap) {
    if (!objsMap || objsMap.__renderCacheHooked) return;
    const origSet = objsMap.set.bind(objsMap);
    const origDelete = objsMap.delete.bind(objsMap);
    const origClear = objsMap.clear.bind(objsMap);
    objsMap.set = function (k, v) {
        invalidateStaticSceneCache();
        return origSet(k, v);
    };
    objsMap.delete = function (k) {
        invalidateStaticSceneCache();
        return origDelete(k);
    };
    objsMap.clear = function () {
        invalidateStaticSceneCache();
        return origClear();
    };
    objsMap.__renderCacheHooked = true;
}

if (typeof objects !== 'undefined') {
    hookRenderCacheOnObjects(objects);
}

let zoomIdleUntil = 0;
function markZoomActivity() {
    zoomIdleUntil = performance.now() + 220;
}

const WT_ATLAS_MIPS = [8, 16, 24, 32, 48, 64];
const WT_ATLAS_SIZE = 2048;
const WT_MAX_ATLAS_PAGES = 4;
const wtGlyphAtlasPages = [];
const wtGlyphAtlasMap = new Map();
let wtAtlasNeedsReset = false;

let cachedOrderedSig = "";
let cachedOrderedObjects = null;
let cachedHasLines = false;
let cachedHasText = false;
let cachedHasQuads = false;

const wtFontStrCache = new Map();
const wtSpacingStrCache = new Map();
const wtColorStrCache = new Map();
const wtColorIntCache = new Map();

function getWTFontStr(fontSizePx) {
    let s = wtFontStrCache.get(fontSizePx);
    if (s === undefined) {
        s = `${fontSizePx}px WTPTSans, WTSymbols, "PT Sans", sans-serif`;
        if (wtFontStrCache.size >= 4096) wtFontStrCache.clear();
        wtFontStrCache.set(fontSizePx, s);
    }
    return s;
}

function getWTSpacingStr(spacingPx) {
    let s = wtSpacingStrCache.get(spacingPx);
    if (s === undefined) {
        s = `${spacingPx}px`;
        if (wtSpacingStrCache.size >= 4096) wtSpacingStrCache.clear();
        wtSpacingStrCache.set(spacingPx, s);
    }
    return s;
}

function resetWTGlyphAtlas() {
    wtGlyphAtlasMap.clear();
    wtAtlasNeedsReset = false;
    for (let i = 0; i < wtGlyphAtlasPages.length; i++) {
        const p = wtGlyphAtlasPages[i];
        p.x = 1;
        p.y = 1;
        p.rowH = 0;
        p.ctx.clearRect(0, 0, WT_ATLAS_SIZE, WT_ATLAS_SIZE);
    }
}

function createWTGlyphAtlasPage() {
    const c = document.createElement('canvas');
    c.width = WT_ATLAS_SIZE;
    c.height = WT_ATLAS_SIZE;
    const p = { canvas: c, ctx: c.getContext('2d'), x: 1, y: 1, rowH: 0 };
    wtGlyphAtlasPages.push(p);
    return p;
}

function getWTGlyphAtlasMip(fontSizePx) {
    for (let i = 0; i < WT_ATLAS_MIPS.length; i++) {
        if (WT_ATLAS_MIPS[i] >= fontSizePx) return WT_ATLAS_MIPS[i];
    }
    return 0;
}

function getWTGlyphAtlasEntry(ch, mipPx, fillCol) {
    if (!ch || !ch.trim()) return null;
    const key = `${fillCol}|${mipPx}|${ch}`;
    const cached = wtGlyphAtlasMap.get(key);
    if (cached !== undefined) return cached;

    let page = wtGlyphAtlasPages.length > 0 ? wtGlyphAtlasPages[wtGlyphAtlasPages.length - 1] : createWTGlyphAtlasPage();

    page.ctx.font = getWTFontStr(mipPx);
    page.ctx.textBaseline = 'alphabetic';
    page.ctx.textAlign = 'left';
    if (SUPPORTS_CTX_LETTER_SPACING) page.ctx.letterSpacing = '0px';

    const m = page.ctx.measureText(ch);
    const pad = 2;
    const left = Number.isFinite(m.actualBoundingBoxLeft) ? Math.ceil(Math.max(0, m.actualBoundingBoxLeft)) : Math.ceil(mipPx * 0.2);
    const right = Number.isFinite(m.actualBoundingBoxRight) ? Math.ceil(Math.max(0, m.actualBoundingBoxRight)) : Math.ceil(Math.max(m.width, mipPx * 0.8));
    const asc = Number.isFinite(m.actualBoundingBoxAscent) ? Math.ceil(Math.max(0, m.actualBoundingBoxAscent)) : Math.ceil(mipPx * 1.1);
    const desc = Number.isFinite(m.actualBoundingBoxDescent) ? Math.ceil(Math.max(0, m.actualBoundingBoxDescent)) : Math.ceil(mipPx * 0.4);

    const ox = left + pad;
    const oy = asc + pad;
    const w = ox + right + pad;
    const h = oy + desc + pad;

    if (w <= pad * 2 || h <= pad * 2) {
        wtGlyphAtlasMap.set(key, null);
        return null;
    }

    if (page.x + w + 1 > WT_ATLAS_SIZE) {
        page.x = 1;
        page.y += page.rowH + 1;
        page.rowH = 0;
    }
    if (page.y + h + 1 > WT_ATLAS_SIZE) {
        if (wtGlyphAtlasPages.length < WT_MAX_ATLAS_PAGES) {
            page = createWTGlyphAtlasPage();
            page.ctx.font = getWTFontStr(mipPx);
            page.ctx.textBaseline = 'alphabetic';
            page.ctx.textAlign = 'left';
            if (SUPPORTS_CTX_LETTER_SPACING) page.ctx.letterSpacing = '0px';
        } else {
            wtAtlasNeedsReset = true;
            return undefined;
        }
    }

    const slotX = page.x;
    const slotY = page.y;
    page.x += w + 1;
    if (h > page.rowH) page.rowH = h;

    page.ctx.fillStyle = fillCol;
    page.ctx.fillText(ch, slotX + ox, slotY + oy);

    const entry = { canvas: page.canvas, x: slotX, y: slotY, w, h, ox, oy };
    wtGlyphAtlasMap.set(key, entry);
    return entry;
}

if (typeof document !== 'undefined' && document.fonts) {
    const clearWTFontCaches = () => {
        wtLayoutEpoch++;
        wtCharEmCache.clear();
        wtLineLayoutCache.clear();
        resetWTGlyphAtlas();
        if (typeof invalidateStaticSceneCache === 'function') invalidateStaticSceneCache();
    };
    if (document.fonts.ready) document.fonts.ready.then(clearWTFontCaches).catch(() => {});
    if (document.fonts.addEventListener) {
        document.fonts.addEventListener('loadingdone', () => {
            clearWTFontCaches();
            if (typeof drawStuff === 'function') drawStuff();
        });
    }
}

function formatWTTextColor(colorObj, opacityMult = 1) {
    const c = colorObj || { r: 255, g: 255, b: 255, a: 255 };
    return `rgba(${c.r}, ${c.g}, ${c.b}, ${(c.a / 255) * opacityMult})`;
}

function getCachedWTColor(obj, opacityMult) {
    const c = obj.color || { r: 255, g: 255, b: 255, a: 255 };
    if (opacityMult === 1) {
        const ikey = (((c.r & 255) << 24) | ((c.g & 255) << 16) | ((c.b & 255) << 8) | (c.a & 255)) >>> 0;
        let str = wtColorIntCache.get(ikey);
        if (str === undefined) {
            str = `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a / 255})`;
            if (wtColorIntCache.size >= 1024) wtColorIntCache.clear();
            wtColorIntCache.set(ikey, str);
        }
        return str;
    }
    const key = `${c.r},${c.g},${c.b},${c.a},${opacityMult}`;
    let str = wtColorStrCache.get(key);
    if (str === undefined) {
        str = `rgba(${c.r}, ${c.g}, ${c.b}, ${(c.a / 255) * opacityMult})`;
        if (wtColorStrCache.size >= 1024) wtColorStrCache.clear();
        wtColorStrCache.set(key, str);
    }
    return str;
}

let wtLayoutEpoch = 0;

function getWTObjectMeta(obj) {
    let meta = obj._wtm;
    if (meta && meta.text === obj.text && meta.epoch === wtLayoutEpoch) return meta;
    const str = String(obj.text ?? '');
    const hasNewline = str.indexOf('\n') !== -1;
    const lines = hasNewline ? str.split('\n') : null;
    let layout0 = null;
    let lineLayouts = null;
    let maxWidthEm = 0;
    if (!hasNewline) {
        layout0 = measureWTLineEm(str);
        maxWidthEm = layout0.totalEmWidth;
    } else {
        lineLayouts = new Array(lines.length);
        for (let li = 0; li < lines.length; li++) {
            const l = measureWTLineEm(lines[li]);
            lineLayouts[li] = l;
            if (l.totalEmWidth > maxWidthEm) maxWidthEm = l.totalEmWidth;
        }
    }
    const nextMeta = { epoch: wtLayoutEpoch, text: obj.text, str, hasNewline, lines, layout0, lineLayouts, maxWidthEm, lineCount: hasNewline ? lines.length : 1 };
    if (!meta) {
        Object.defineProperty(obj, '_wtm', { value: nextMeta, enumerable: false, writable: true, configurable: true });
    } else {
        obj._wtm = nextMeta;
    }
    return nextMeta;
}

function mapWTDisplayText(str) {
    return str.indexOf('\u2512') === -1 ? str : str.replace(/\u2512/g, '\u2577');
}

function measureWTLineEm(line) {
    let cached = wtLineLayoutCache.get(line);
    if (cached) return cached;

    const dispLine = mapWTDisplayText(line);
    const hasSymShift = dispLine.indexOf('\u2577') !== -1 || dispLine.indexOf('\u252A') !== -1;
    const chars = Array.from(dispLine);
    let result;
    ctx.save();
    ctx.font = '100px WTPTSans, WTSymbols, "PT Sans", sans-serif';
    if (SUPPORTS_CTX_LETTER_SPACING) ctx.letterSpacing = '0px';

    if (chars.length <= 1) {
        result = { dispLine, hasSymShift, chars, emAdvances: null, totalEmWidth: ctx.measureText(dispLine).width / 100 };
    } else {
        const emAdvances = new Array(chars.length);
        let sum = 0;
        for (let i = 0; i < chars.length; i++) {
            const ch = chars[i];
            let adv = wtCharEmCache.get(ch);
            if (adv === undefined) {
                adv = ctx.measureText(ch).width / 100;
                if (wtCharEmCache.size < 4096) wtCharEmCache.set(ch, adv);
            }
            emAdvances[i] = adv;
            sum += adv;
        }
        const totalEmWidth = sum + (chars.length - 1) * WT_TEXT_LETTER_SPACING_EM;
        result = { dispLine, hasSymShift, chars, emAdvances, totalEmWidth };
    }
    ctx.restore();

    if (wtLineLayoutCache.size >= WT_LINE_CACHE_LIMIT) {
        wtLineLayoutCache.clear();
    }
    wtLineLayoutCache.set(line, result);
    return result;
}

function measureWTLine(targetCtx, line, fontSizePx) {
    const layout = measureWTLineEm(line);
    if (layout.chars.length <= 1) {
        return { dispLine: layout.dispLine, hasSymShift: layout.hasSymShift, chars: layout.chars, advances: null, spacingPx: 0, totalWidth: layout.totalEmWidth * fontSizePx };
    }
    const spacingPx = fontSizePx * WT_TEXT_LETTER_SPACING_EM;
    return {
        dispLine: layout.dispLine,
        hasSymShift: layout.hasSymShift,
        chars: layout.chars,
        emAdvances: layout.emAdvances,
        spacingPx,
        totalWidth: layout.totalEmWidth * fontSizePx
    };
}

function getWTTextMetrics(textStr, sizeVal, alignVal, pos) {
    const safeSize = (typeof sizeVal === 'number' && sizeVal > 0) ? sizeVal : 10;
    const fontSizeSight = safeSize * WT_TEXT_SIZE_SCALE;
    const lineHeightSight = fontSizeSight * 1.15;
    const str = String(textStr ?? '');
    const lines = str.indexOf('\n') === -1 ? [str] : str.split('\n');

    let maxWidthEm = 0;
    for (let i = 0; i < lines.length; i++) {
        const w = measureWTLineEm(lines[i]).totalEmWidth;
        if (w > maxWidthEm) maxWidthEm = w;
    }

    const maxWidthSight = Math.max(fontSizeSight * 0.4, maxWidthEm * fontSizeSight);
    const halfMultiSpan = ((lines.length - 1) * lineHeightSight) / 2;
    const xOffSight = WT_TEXT_X_OFFSET_EM * fontSizeSight;

    let minX, maxX;
    if (alignVal === 1) {
        minX = pos.x + xOffSight;
        maxX = pos.x + xOffSight + maxWidthSight;
    } else if (alignVal === -1) {
        minX = pos.x + xOffSight - maxWidthSight;
        maxX = pos.x + xOffSight;
    } else {
        minX = pos.x + xOffSight - maxWidthSight / 2;
        maxX = pos.x + xOffSight + maxWidthSight / 2;
    }

    return {
        minX,
        maxX,
        minY: pos.y + (WT_TEXT_BASELINE_OFFSET - WT_TEXT_CAP_HEIGHT_EM) * fontSizeSight - halfMultiSpan,
        maxY: pos.y + WT_TEXT_BASELINE_OFFSET * fontSizeSight + halfMultiSpan,
        lines,
        fontSizeSight,
        lineHeightSight
    };
}

function getTextBoundingBox(obj) {
    return getWTTextMetrics(obj.text, obj.size, obj.align, obj.pos);
}

function getWTTextHitDistSqr(mouse, obj) {
    if (obj.text === '\u2512' || obj.text === '\u2577' || obj.text === '\u252A') {
        const safeSize = (typeof obj.size === 'number' && obj.size > 0) ? obj.size : 10;
        const fs = safeSize * WT_TEXT_SIZE_SCALE;
        const alignVal = obj.align || 0;
        const xAnchor = obj.pos.x + WT_TEXT_X_OFFSET_EM * fs;
        const wSight = measureWTLineEm(obj.text).totalEmWidth * fs;
        const x0 = alignVal === 1 ? xAnchor : (alignVal === -1 ? xAnchor - wSight : xAnchor - wSight * 0.5);
        const baselineY = obj.pos.y + WT_TEXT_BASELINE_OFFSET * fs;
        if (obj.text === '\u252A') {
            const minX = x0 + 0.09033 * fs, maxX = minX + 0.72363 * fs;
            const minY = baselineY - 0.48242 * fs, maxY = minY + 0.23291 * fs;
            const dx = Math.max(minX - mouse.x, 0, mouse.x - maxX);
            const dy = Math.max(minY - mouse.y, 0, mouse.y - maxY);
            return dx * dx + dy * dy;
        }
        const d = Math.hypot(mouse.x - (x0 + 0.49885 * fs), mouse.y - (baselineY - 0.35550 * fs)) - WT_SYMBOL_CIRCLE_RADIUS_EM * fs;
        return d <= 0 ? 0 : d * d;
    }
    const box = getTextBoundingBox(obj);
    const dx = Math.max(box.minX - mouse.x, 0, mouse.x - box.maxX);
    const dy = Math.max(box.minY - mouse.y, 0, mouse.y - box.maxY);
    return dx * dx + dy * dy;
}

function getWTTextPaddedBox(metrics) {
    const pad = metrics.fontSizeSight * 0.14;
    return {
        minX: metrics.minX - pad,
        minY: metrics.minY - pad,
        maxX: metrics.maxX + pad,
        maxY: metrics.maxY + pad
    };
}

function drawWTTextDashedBox(targetCtx, boxSight, strokeColor, lineWidthPx) {
    const tl = v2disposSight2v2canvas({ x: boxSight.minX, y: boxSight.minY });
    const br = v2disposSight2v2canvas({ x: boxSight.maxX, y: boxSight.maxY });
    targetCtx.save();
    targetCtx.strokeStyle = strokeColor;
    targetCtx.lineWidth = lineWidthPx;
    targetCtx.setLineDash([5, 5]);
    targetCtx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    targetCtx.setLineDash([]);
    targetCtx.restore();
}

function drawWTTextOnContext(targetCtx, textStr, sizeVal, alignVal, canvasPos, scalePxPerSight, fillStyle, outlineStyle = null, outlineWidth = 0) {
    const safeSize = (typeof sizeVal === 'number' && sizeVal > 0) ? sizeVal : 10;
    const fontSizePx = safeSize * WT_TEXT_SIZE_SCALE * scalePxPerSight;
    const lineHeightPx = fontSizePx * 1.15;
    const str = String(textStr ?? '');
    const lines = str.indexOf('\n') === -1 ? [str] : str.split('\n');

    targetCtx.save();
    targetCtx.font = `${fontSizePx}px WTPTSans, WTSymbols, "PT Sans", sans-serif`;
    targetCtx.textBaseline = 'alphabetic';
    targetCtx.textAlign = 'left';

    const startBaselineY = canvasPos.y + WT_TEXT_BASELINE_OFFSET * fontSizePx - ((lines.length - 1) * lineHeightPx) / 2;
    const baseCanvasX = canvasPos.x + WT_TEXT_X_OFFSET_EM * fontSizePx;
    for (let i = 0; i < lines.length; i++) {
        const y = startBaselineY + i * lineHeightPx;
        const measured = measureWTLine(targetCtx, lines[i], fontSizePx);
        let x = alignVal === 1 ? baseCanvasX : (alignVal === -1 ? baseCanvasX - measured.totalWidth : baseCanvasX - measured.totalWidth / 2);

        if (!measured.hasSymShift && (measured.chars.length <= 1 || SUPPORTS_CTX_LETTER_SPACING)) {
            if (SUPPORTS_CTX_LETTER_SPACING) {
                targetCtx.letterSpacing = measured.chars.length <= 1 ? '0px' : `${measured.spacingPx}px`;
            }
            if (outlineStyle) {
                targetCtx.strokeStyle = outlineStyle;
                targetCtx.lineWidth = outlineWidth;
                targetCtx.lineJoin = 'round';
                targetCtx.strokeText(measured.dispLine, x, y);
            }
            targetCtx.fillStyle = fillStyle;
            targetCtx.fillText(measured.dispLine, x, y);
        } else {
            if (SUPPORTS_CTX_LETTER_SPACING) targetCtx.letterSpacing = '0px';
            for (let j = 0; j < measured.chars.length; j++) {
                const ch = measured.chars[j];
                if (outlineStyle) {
                    targetCtx.strokeStyle = outlineStyle;
                    targetCtx.lineWidth = outlineWidth;
                    targetCtx.lineJoin = 'round';
                }
                targetCtx.fillStyle = fillStyle;
                if (ch === '\u2577') {
                    drawScaledWTCircle(targetCtx, x, y, fontSizePx, !!outlineStyle);
                } else if (ch === '\u252A') {
                    drawWTHorzBar(targetCtx, x, y, fontSizePx, !!outlineStyle);
                } else {
                    if (outlineStyle) targetCtx.strokeText(ch, x, y);
                    targetCtx.fillText(ch, x, y);
                }
                if (j + 1 < measured.chars.length) {
                    x += measured.emAdvances[j] * fontSizePx + measured.spacingPx;
                }
            }
        }
    }
    targetCtx.restore();
}

function isSelectionTextOnly() {
    if (selectedObjectsSet.size === 0) return false;
    for (const id of selectedObjectsSet) {
        const obj = objects.get(id);
        if (obj && obj.type !== 'text') return false;
    }
    return true;
}

function updateTransformBoxFromSelection() {
    if (selectedObjectsSet.size === 0) {
        transformState.box = null;
        transformState.selectedIdsHash = "";
        return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const id of selectedObjectsSet) {
        const obj = objects.get(id);
        if (!obj) continue;
        let pts;
        if (obj.type === 'line') {
            pts = [obj.start, obj.end];
        } else if (obj.type === 'text') {
            const tb = selectedObjectsSet.size === 1 ? getWTTextPaddedBox(getTextBoundingBox(obj)) : getTextBoundingBox(obj);
            pts = [{ x: tb.minX, y: tb.minY }, { x: tb.maxX, y: tb.maxY }];
        } else {
            pts = [obj.pos1, obj.pos2, obj.pos3, obj.pos4];
        }
        for (let p of pts) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
        }
    }
    const minDim = isSelectionTextOnly() ? 1e-5 : 0.01;
    const w = Math.max(maxX - minX, minDim);
    const h = Math.max(maxY - minY, minDim);

    transformState.box = {
        cx: (minX + maxX) / 2, cy: (minY + maxY) / 2,
        w: w, h: h, angle: 0
    };
    transformState.selectedIdsHash = Array.from(selectedObjectsSet).sort().join(',');
}

function getWTBoxFromTextObj(obj) {
    const tb = getWTTextPaddedBox(getTextBoundingBox(obj));
    const w = Math.max(tb.maxX - tb.minX, 1e-6);
    const h = Math.max(tb.maxY - tb.minY, 1e-6);
    return { cx: tb.minX + w / 2, cy: tb.minY + h / 2, w: w, h: h, angle: 0 };
}

function getTransformHandles(box, includeRotate = true, cornersOnly = false) {
    if (!box) return [];
    const { cx, cy, w, h, angle } = box;
    const cos = Math.cos(angle), sin = Math.sin(angle);

    const localPts = cornersOnly ? {
        scale_tl: { x: -w / 2, y: -h / 2 },
        scale_tr: { x: w / 2, y: -h / 2 },
        scale_br: { x: w / 2, y: h / 2 },
        scale_bl: { x: -w / 2, y: h / 2 }
    } : {
        scale_tl: { x: -w / 2, y: -h / 2 },
        scale_t: { x: 0, y: -h / 2 },
        scale_tr: { x: w / 2, y: -h / 2 },
        scale_r: { x: w / 2, y: 0 },
        scale_br: { x: w / 2, y: h / 2 },
        scale_b: { x: 0, y: h / 2 },
        scale_bl: { x: -w / 2, y: h / 2 },
        scale_l: { x: -w / 2, y: 0 }
    };
    if (includeRotate && !cornersOnly) {
        localPts.rotate = { x: 0, y: -h / 2 - 30 / screenZoom / getBaseScale() };
    }

    return Object.entries(localPts).map(([id, pt]) => ({
        id: id,
        p: { x: cx + pt.x * cos - pt.y * sin, y: cy + pt.x * sin + pt.y * cos }
    }));
}

function drawTransformHandleCircles(handles) {
    if (!handles || handles.length === 0) return;
    const normalRadius = getLineWidth(8);
    const rotateRadius = getLineWidth(12);
    ctx.save();
    ctx.strokeStyle = "rgba(0, 120, 215, 0.8)";
    ctx.fillStyle = "rgba(255, 255, 255, 1)";
    ctx.lineWidth = getLineWidth(1.5);
    for (const h of handles) {
        const canvasPos = v2disposSight2v2canvas(h.p);
        ctx.beginPath();
        ctx.arc(canvasPos.x, canvasPos.y, h.id === 'rotate' ? rotateRadius : normalRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
    }
    ctx.restore();
}

function findHitTransformHandle(handles, clickWorld) {
    const dpr = window.devicePixelRatio || 1;
    const hitRadius = (8 * dpr) / screenZoom / getBaseScale();
    return handles.find(h => {
        const radiusMod = h.id === 'rotate' ? 1.8 : 1.5;
        return Math.hypot(clickWorld.x - h.p.x, clickWorld.y - h.p.y) < hitRadius * radiusMod;
    });
}

function startSelectionTransform(actionId, box, clickWorld, ids) {
    transformState.active = true;
    transformState.action = actionId;
    transformState.box = box;
    transformState.initialBox = JSON.parse(JSON.stringify(box));
    transformState.initialMousePos = clickWorld;
    transformState.startAngle = Math.atan2(clickWorld.y - box.cy, clickWorld.x - box.cx);
    transformState.initialData = [];
    for (const id of ids) {
        const obj = objects.get(id);
        if (obj) {
            transformState.initialData.push({
                id: id,
                object: obj,
                startData: getObjectMoveData(obj),
                startUnpadded: obj.type === 'text' ? getTextBoundingBox(obj) : null
            });
        }
    }
}

let dragging = false;
let isDraggingSelected = false;
let dragStartPos = null;
let dragObjectsData = null;

let isPullingCenter = false;
let centerPullSource = null;
let centerPullStartData = null;

let isAnimatingDrawing = false;
let animatedObjectsList = [];
let animationProgress = 0;
let animationSpeed = 1;
let animationSpeedMultiplier = 1;

let gridSize = 0.1; // Size of grid cell in sight scale

let mousePos = { x: 0, y: 0 };
let mousePosWindow = { x: 0, y: 0 }
let lastMousePosCanvas = { x: 0, y: 0 };

let ctxBgColor = "#ffffff";
let drawGridEnabled = true;
let drawCrosshairEnabled = true;

function setOutlineCheckBox(val) {
    el("outlineCheckBox").checked = val;
    if (typeof saveAllSettings === 'function') saveAllSettings();
}


const colorPicker = el("canvasBgColor");
if (colorPicker) {
    colorPicker.value = ctxBgColor;
}

function setBgColorCanvas(clr) {
    ctxBgColor = clr;
    if (typeof saveAllSettings === 'function') saveAllSettings();
}

function toggleDrawGrid(show) {
    drawGridEnabled = show;
    el("drawGridCheckBox").checked = show;
    if (typeof saveAllSettings === 'function') saveAllSettings();
}

function toggleDrawCrosshair(show) {
    drawCrosshairEnabled = show;
    el("drawCrosshairCheckBox").checked = show;
    if (typeof saveAllSettings === 'function') saveAllSettings();
}

let globalVisualRotation = 0;

function updateVisualRotation() {
    const input = document.getElementById("visualRotationInput");
    if (input) {
        globalVisualRotation = parseFloat(input.value) || 0;
    }
}

function changeVisualRotation(delta) {
    const input = document.getElementById("visualRotationInput");
    if (input) {
        let current = parseFloat(input.value) || 0;
        current += delta;
        input.value = current;
        updateVisualRotation();
    }
}

function render() {
    ctx.fillStyle = ctxBgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    if (globalVisualRotation !== 0) {
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate(globalVisualRotation * Math.PI / 180);
        ctx.translate(-canvas.width / 2, -canvas.height / 2);
    }

    const refEditActive = (typeof isRefEditActive === 'function' && isRefEditActive());
    for (let i = 0; i < (typeof referenceArray !== 'undefined' ? referenceArray.length : 0); i++) {
        if (refEditActive && i === currentReference) continue;
        drawReference(i);
    }
    if (drawGridEnabled) {
        drawGrid();
    }
    if(drawCrosshairEnabled){
        drawCrosshair();
    }
    drawStuff();
    drawArrows();
    if (refEditActive) {
        drawVectorizePreview();
        drawReference(currentReference);
        if (typeof drawRefEditOverlay === 'function') drawRefEditOverlay();
    } else {
        drawGhost();
    }

    ctx.restore();
    requestAnimationFrame(render);
}

render();

function v2disposSight2v2sight(disposSight) {
    return { x: disposSight.x - screenPos.x, y: disposSight.y - screenPos.y };
}

function sight2pixel(sight) {
    return sight * screenZoom * getBaseScale();
}

function v2sight2v2pixel(sight) {
    return { x: sight.x * screenZoom * getBaseScale(), y: sight.y * screenZoom * getBaseScale() };
}

function v2pixel2v2canvas(pixel) {
    return { x: pixel.x + canvas.width / 2, y: pixel.y + canvas.height / 2 };
}

function v2pixel2v2sight(pixel) {
    return { x: pixel.x / screenZoom / getBaseScale(), y: pixel.y / screenZoom / getBaseScale() };
}

function v2disposSight2v2canvas(disposSight) {
    const scale = screenZoom * getBaseScale();
    return {
        x: (disposSight.x - screenPos.x) * scale + canvas.width / 2,
        y: (disposSight.y - screenPos.y) * scale + canvas.height / 2
    };
}

function v2canvas2v2pixel(canv) {
    return { x: canv.x - canvas.width / 2, y: canv.y - canvas.height / 2 };
}

function v2sight2v2disposSight(sight) {
    return { x: sight.x + screenPos.x, y: sight.y + screenPos.y };
}

function v2canvas2v2disposSight(canv) {
    const scale = screenZoom * getBaseScale();
    return {
        x: (canv.x - canvas.width / 2) / scale + screenPos.x,
        y: (canv.y - canvas.height / 2) / scale + screenPos.y
    };
}

function drawCrosshair() {
    const crossSightPos = { x: 0, y: 0 };
    const crossPixelPos = v2sight2v2pixel(v2disposSight2v2sight(crossSightPos));
    const crossCanvasPos = v2pixel2v2canvas(crossPixelPos);

    ctx.strokeStyle = "rgba(0, 0, 0, 0.5)";
    ctx.beginPath();

    const infinity = 10000;

    ctx.moveTo(crossCanvasPos.x - infinity, crossCanvasPos.y);
    ctx.lineTo(crossCanvasPos.x + infinity, crossCanvasPos.y);

    ctx.moveTo(crossCanvasPos.x, crossCanvasPos.y - infinity);
    ctx.lineTo(crossCanvasPos.x, crossCanvasPos.y + infinity);

    ctx.stroke();
}

function drawGrid() {
    ctx.lineWidth = getLineWidth(1);

    const gridHalfWidth = 9 * gridSize;
    const gridHalfHeight = 5 * gridSize;

    const scale = screenZoom * getBaseScale();
    const halfW = canvas.width * 0.5;
    const halfH = canvas.height * 0.5;
    const invScale = 1 / scale;
    let vMinX, vMaxX, vMinY, vMaxY;
    if (globalVisualRotation === 0) {
        vMinX = screenPos.x - halfW * invScale;
        vMaxX = screenPos.x + halfW * invScale;
        vMinY = screenPos.y - halfH * invScale;
        vMaxY = screenPos.y + halfH * invScale;
    } else {
        const diagR = Math.hypot(halfW, halfH) * invScale;
        vMinX = screenPos.x - diagR;
        vMaxX = screenPos.x + diagR;
        vMinY = screenPos.y - diagR;
        vMaxY = screenPos.y + diagR;
    }

    const visX0 = Math.max(-gridHalfWidth, vMinX);
    const visX1 = Math.min(gridHalfWidth, vMaxX);
    const visY0 = Math.max(-gridHalfHeight, vMinY);
    const visY1 = Math.min(gridHalfHeight, vMaxY);
    if (visX1 < visX0 || visY1 < visY0) return;

    const pxOriginX = halfW - screenPos.x * scale;
    const pxOriginY = halfH - screenPos.y * scale;
    const xFromPx = visX0 * scale + pxOriginX;
    const xToPx = visX1 * scale + pxOriginX;
    const yFromPx = visY0 * scale + pxOriginY;
    const yToPx = visY1 * scale + pxOriginY;

    for (let z = 1; (0.5 * Math.pow(10, z - 1) < screenZoom) || (z === 1); z++) {
        const alpha = 0.25 * Math.pow(0.7, z - 1);
        const gridStep = gridSize * Math.pow(0.1, z - 1);

        ctx.strokeStyle = "rgba(0, 0, 0, " + alpha.toString() + ")";
        ctx.beginPath();

        const stepsX = Math.round((gridHalfWidth * 2) / gridStep);
        const stepsY = Math.round((gridHalfHeight * 2) / gridStep);
        const minI = Math.max(0, Math.floor((visY0 + gridHalfHeight) / gridStep));
        const maxI = Math.min(stepsY, Math.ceil((visY1 + gridHalfHeight) / gridStep));
        const minJ = Math.max(0, Math.floor((visX0 + gridHalfWidth) / gridStep));
        const maxJ = Math.min(stepsX, Math.ceil((visX1 + gridHalfWidth) / gridStep));

        for (let i = minI; i <= maxI; i++) {
            const yPx = (-gridHalfHeight + i * gridStep) * scale + pxOriginY;
            ctx.moveTo(xFromPx, yPx);
            ctx.lineTo(xToPx, yPx);
        }

        for (let j = minJ; j <= maxJ; j++) {
            const xPx = (-gridHalfWidth + j * gridStep) * scale + pxOriginX;
            ctx.moveTo(xPx, yFromPx);
            ctx.lineTo(xPx, yToPx);
        }

        ctx.stroke();
    }
}

function massTransformPoint(point, x, y, r, sx, sy) {
    let newX = point.x;
    let newY = point.y;

    const tempX = newX * Math.cos(r) - newY * Math.sin(r);
    const tempY = newX * Math.sin(r) + newY * Math.cos(r);

    newX = tempX * sx + x;
    newY = tempY * sy + y;

    return { x: newX, y: newY };
}

function drawStuff() {
    if (wtAtlasNeedsReset) resetWTGlyphAtlas();
    const timeSin = ((Math.sin(Date.now() * 0.01)) * 0.25) + 0.75;

    const mass = getMassTransform();
    const drawMassGhost = (mass.x !== 0 || mass.y !== 0 || mass.r !== 0 || mass.sx !== 1 || mass.sy !== 1);
    const massBtn = el("massB");
    if (massBtn && massBtn.disabled === drawMassGhost) {
        massBtn.disabled = !drawMassGhost;
    }

    const outlineCheckBoxEl = el("outlineCheckBox");
    const outlineCheckBoxVal = outlineCheckBoxEl ? outlineCheckBoxEl.checked : false;
    const selectedColor = "rgba(0, 0, 255, " + timeSin.toString() + ")";
    const noTransform = (point) => point;

    const scale = screenZoom * getBaseScale();
    const halfW = canvas.width * 0.5;
    const halfH = canvas.height * 0.5;
    const pxOriginX = halfW - screenPos.x * scale;
    const pxOriginY = halfH - screenPos.y * scale;
    const invScale = 1 / scale;

    let viewMinX, viewMaxX, viewMinY, viewMaxY;
    if (globalVisualRotation === 0) {
        viewMinX = screenPos.x - halfW * invScale;
        viewMaxX = screenPos.x + halfW * invScale;
        viewMinY = screenPos.y - halfH * invScale;
        viewMaxY = screenPos.y + halfH * invScale;
    } else {
        const diagR = Math.hypot(halfW, halfH) * invScale;
        viewMinX = screenPos.x - diagR;
        viewMaxX = screenPos.x + diagR;
        viewMinY = screenPos.y - diagR;
        viewMaxY = screenPos.y + diagR;
    }

    const baseLineW1 = getLineWidth(1);
    const baseLineW2 = getLineWidth(2);
    const baseLineW3 = getLineWidth(3);
    const baseLineW4 = getLineWidth(4);
    const baseLineW15 = getLineWidth(1.5);

    const isActivelyZooming = performance.now() < zoomIdleUntil;

    function renderObjectList(targetCtx, items, transformationFunc, isMassGhost, filterFn, defaultOpacity = 1, useAtlasForText = false, viewBounds = null, passMask = 7) {
        const rOriginX = viewBounds ? viewBounds.pxOriginX : pxOriginX;
        const rOriginY = viewBounds ? viewBounds.pxOriginY : pxOriginY;
        const rMinX = viewBounds ? viewBounds.minX : viewMinX;
        const rMaxX = viewBounds ? viewBounds.maxX : viewMaxX;
        const rMinY = viewBounds ? viewBounds.minY : viewMinY;
        const rMaxY = viewBounds ? viewBounds.maxY : viewMaxY;

        let textBatchActive = false;
        let lastFont = "";
        let lastFill = "";
        let lastSpacing = "";
        let circleBatchColor = null;
        const defaultColor = "rgba(0, 0, 0, " + defaultOpacity + ")";
        const objOutlineColor = "rgba(255, 255, 255, " + defaultOpacity + ")";
        const hidePerTextBox = (tool === "select" && (selectedObjectsSet.size > 0 || isSelecting));
        const quantSelAlpha = selectedObjectsSet.size > 100 ? (Math.round(timeSin * 10) / 10) : timeSin;
        const selTextColor = `rgba(0, 0, 255, ${quantSelAlpha})`;

        function flushCircleBatch() {
            if (circleBatchColor !== null) {
                targetCtx.fillStyle = circleBatchColor;
                lastFill = circleBatchColor;
                targetCtx.fill();
                circleBatchColor = null;
            }
        }

        function endTextBatch() {
            flushCircleBatch();
            if (textBatchActive) {
                targetCtx.restore();
                textBatchActive = false;
                lastFont = "";
                lastFill = "";
                lastSpacing = "";
            }
        }

        function ensureTextBatch() {
            if (!textBatchActive) {
                targetCtx.save();
                targetCtx.textBaseline = 'alphabetic';
                targetCtx.textAlign = 'left';
                targetCtx.imageSmoothingEnabled = true;
                if (outlineCheckBoxVal) targetCtx.lineJoin = 'round';
                textBatchActive = true;
            }
        }

        const isDirect = transformationFunc === noTransform;

        for (let pass = 0; pass < 3; pass++) {
            if (!(passMask & (1 << pass))) continue;
            const passType = pass === 0 ? "line" : (pass === 1 ? "text" : "quad");
            if (pass !== 1) endTextBatch();
            for (let idx = 0; idx < items.length; idx++) {
                const object = items[idx];
                if (!object || object.type !== passType) continue;
                if (filterFn && !filterFn(object)) continue;

            const isSel = !isMassGhost && !!object.selected;
            const c = isMassGhost ? "rgba(0, 128, 0, 0.5)" : (isSel ? selectedColor : defaultColor);

            if (object.type === "line") {
                endTextBatch();
                const p1 = isDirect ? object.start : transformationFunc(object.start, mass.x, mass.y, mass.r, mass.sx, mass.sy);
                const p2 = isDirect ? object.end : transformationFunc(object.end, mass.x, mass.y, mass.r, mass.sx, mass.sy);

                if (isDirect) {
                    const minX = p1.x < p2.x ? p1.x : p2.x;
                    const maxX = p1.x > p2.x ? p1.x : p2.x;
                    const minY = p1.y < p2.y ? p1.y : p2.y;
                    const maxY = p1.y > p2.y ? p1.y : p2.y;
                    if (maxX < rMinX || minX > rMaxX || maxY < rMinY || minY > rMaxY) continue;
                }

                const fx = p1.x * scale + rOriginX;
                const fy = p1.y * scale + rOriginY;
                const tx = p2.x * scale + rOriginX;
                const ty = p2.y * scale + rOriginY;

                if (outlineCheckBoxVal) {
                    targetCtx.beginPath();
                    targetCtx.moveTo(fx, fy);
                    targetCtx.lineTo(tx, ty);
                    targetCtx.strokeStyle = objOutlineColor;
                    targetCtx.lineWidth = isSel ? baseLineW4 : baseLineW2;
                    targetCtx.stroke();
                }

                targetCtx.beginPath();
                targetCtx.moveTo(fx, fy);
                targetCtx.lineTo(tx, ty);
                targetCtx.strokeStyle = c;
                targetCtx.lineWidth = isSel ? baseLineW3 : baseLineW1;
                targetCtx.stroke();
            } else if (object.type === "quad") {
                endTextBatch();
                const q1 = isDirect ? object.pos1 : transformationFunc(object.pos1, mass.x, mass.y, mass.r, mass.sx, mass.sy);
                const q2 = isDirect ? object.pos2 : transformationFunc(object.pos2, mass.x, mass.y, mass.r, mass.sx, mass.sy);
                const q3 = isDirect ? object.pos3 : transformationFunc(object.pos3, mass.x, mass.y, mass.r, mass.sx, mass.sy);
                const q4 = isDirect ? object.pos4 : transformationFunc(object.pos4, mass.x, mass.y, mass.r, mass.sx, mass.sy);

                if (isDirect) {
                    const minX = Math.min(q1.x, q2.x, q3.x, q4.x);
                    const maxX = Math.max(q1.x, q2.x, q3.x, q4.x);
                    const minY = Math.min(q1.y, q2.y, q3.y, q4.y);
                    const maxY = Math.max(q1.y, q2.y, q3.y, q4.y);
                    if (maxX < rMinX || minX > rMaxX || maxY < rMinY || minY > rMaxY) continue;
                }

                const x1 = q1.x * scale + rOriginX, y1 = q1.y * scale + rOriginY;
                const x2 = q2.x * scale + rOriginX, y2 = q2.y * scale + rOriginY;
                const x3 = q3.x * scale + rOriginX, y3 = q3.y * scale + rOriginY;
                const x4 = q4.x * scale + rOriginX, y4 = q4.y * scale + rOriginY;

                targetCtx.beginPath();
                targetCtx.moveTo(x1, y1);
                targetCtx.lineTo(x2, y2);
                targetCtx.lineTo(x3, y3);
                targetCtx.lineTo(x4, y4);
                targetCtx.closePath();

                if (outlineCheckBoxVal) {
                    targetCtx.strokeStyle = objOutlineColor;
                    targetCtx.lineWidth = isSel ? baseLineW4 : baseLineW2;
                    targetCtx.stroke();
                }

                targetCtx.fillStyle = c;
                targetCtx.fill();
            } else if (object.type === "text") {
                const posWorld = isDirect ? object.pos : transformationFunc(object.pos, mass.x, mass.y, mass.r, mass.sx, mass.sy);
                const safeSize = (typeof object.size === 'number' && object.size > 0) ? object.size : 10;
                const fontSizeSight = safeSize * WT_TEXT_SIZE_SCALE;
                const wtm = getWTObjectMeta(object);
                const maxWidthSight = Math.max(fontSizeSight * 0.4, wtm.maxWidthEm * fontSizeSight);
                const lineCount = wtm.lineCount;
                const halfMultiSpan = ((lineCount - 1) * fontSizeSight * 1.15) * 0.5;
                const padCull = outlineCheckBoxVal ? fontSizeSight * 0.15 : 0;

                const alignVal = object.align || 0;
                const xOffSight = WT_TEXT_X_OFFSET_EM * fontSizeSight;
                const xAnchor = posWorld.x + xOffSight;
                const minX = (alignVal === 1 ? xAnchor : (alignVal === -1 ? xAnchor - maxWidthSight : xAnchor - maxWidthSight * 0.5)) - padCull;
                const maxX = (alignVal === 1 ? xAnchor + maxWidthSight : (alignVal === -1 ? xAnchor : xAnchor + maxWidthSight * 0.5)) + padCull;
                const minY = posWorld.y + (WT_TEXT_BASELINE_OFFSET - WT_TEXT_CAP_HEIGHT_EM) * fontSizeSight - halfMultiSpan - padCull;
                const maxY = posWorld.y + WT_TEXT_BASELINE_OFFSET * fontSizeSight + halfMultiSpan + padCull;

                if (maxX < rMinX || minX > rMaxX || maxY < rMinY || minY > rMaxY) continue;

                ensureTextBatch();

                const fontSizePx = fontSizeSight * scale;
                const fillCol = isMassGhost ? c : (isSel ? selTextColor : getCachedWTColor(object, defaultOpacity));
                let outlineCol = null;
                if (outlineCheckBoxVal) {
                    const tc = object.color || { r: 0, g: 0, b: 0 };
                    const lum = 0.299 * tc.r + 0.587 * tc.g + 0.114 * tc.b;
                    outlineCol = lum > 140 ? `rgba(0, 0, 0, ${defaultOpacity})` : `rgba(255, 255, 255, ${defaultOpacity})`;
                    targetCtx.strokeStyle = outlineCol;
                    targetCtx.lineWidth = baseLineW2;
                }

                const cxPx = (posWorld.x + xOffSight) * scale + rOriginX;
                const cyPx = posWorld.y * scale + rOriginY;
                const lineHeightPx = fontSizePx * 1.15;
                const startBaselineY = cyPx + WT_TEXT_BASELINE_OFFSET * fontSizePx - ((lineCount - 1) * lineHeightPx) * 0.5;

                let handledSolo = false;
                if (!wtm.hasNewline && wtm.layout0.chars.length === 1 && !outlineCol) {
                    const ch0 = wtm.layout0.chars[0];
                    if (ch0 === '\u2577' || ch0 === '\u252A') {
                        const x0 = alignVal === 1 ? cxPx : (alignVal === -1 ? cxPx - wtm.layout0.totalEmWidth * fontSizePx : cxPx - wtm.layout0.totalEmWidth * fontSizePx * 0.5);
                        if (ch0 === '\u2577') {
                            const arcX = x0 + 0.49885 * fontSizePx;
                            const arcY = startBaselineY - 0.35550 * fontSizePx;
                            const arcR = WT_SYMBOL_CIRCLE_RADIUS_EM * fontSizePx;
                            if (circleBatchColor !== fillCol) {
                                flushCircleBatch();
                                circleBatchColor = fillCol;
                                targetCtx.beginPath();
                            }
                            targetCtx.moveTo(arcX + arcR, arcY);
                            targetCtx.arc(arcX, arcY, arcR, 0, Math.PI * 2);
                        } else {
                            flushCircleBatch();
                            if (lastFill !== fillCol) { targetCtx.fillStyle = fillCol; lastFill = fillCol; }
                            drawWTHorzBar(targetCtx, x0, startBaselineY, fontSizePx, false);
                        }
                        handledSolo = true;
                    }
                }
                if (!handledSolo) {
                    flushCircleBatch();
                    const mipPx = useAtlasForText ? getWTGlyphAtlasMip(fontSizePx) : 0;

                    if (mipPx > 0 && !outlineCol) {
                        const invMip = fontSizePx / mipPx;
                        const spPx = fontSizePx * WT_TEXT_LETTER_SPACING_EM;
                        for (let li = 0; li < lineCount; li++) {
                            const y = startBaselineY + li * lineHeightPx;
                            const layout = wtm.hasNewline ? wtm.lineLayouts[li] : wtm.layout0;
                            const totalW = layout.totalEmWidth * fontSizePx;
                            let x = alignVal === 1 ? cxPx : (alignVal === -1 ? cxPx - totalW : cxPx - totalW * 0.5);
                            const charCount = layout.chars.length;

                            for (let j = 0; j < charCount; j++) {
                                const ch = layout.chars[j];
                                if (ch === '\u2577') {
                                    if (lastFill !== fillCol) { targetCtx.fillStyle = fillCol; lastFill = fillCol; }
                                    drawScaledWTCircle(targetCtx, x, y, fontSizePx, false);
                                } else if (ch === '\u252A') {
                                    if (lastFill !== fillCol) { targetCtx.fillStyle = fillCol; lastFill = fillCol; }
                                    drawWTHorzBar(targetCtx, x, y, fontSizePx, false);
                                } else {
                                    const entry = getWTGlyphAtlasEntry(ch, mipPx, fillCol);
                                    if (entry) {
                                        targetCtx.drawImage(
                                            entry.canvas,
                                            entry.x, entry.y, entry.w, entry.h,
                                            x - entry.ox * invMip, y - entry.oy * invMip,
                                            entry.w * invMip, entry.h * invMip
                                        );
                                    } else if (entry === undefined) {
                                        const fontStr = getWTFontStr(fontSizePx);
                                        if (lastFont !== fontStr) {
                                            targetCtx.font = fontStr;
                                            lastFont = fontStr;
                                        }
                                        if (lastFill !== fillCol) {
                                            targetCtx.fillStyle = fillCol;
                                            lastFill = fillCol;
                                        }
                                        if (SUPPORTS_CTX_LETTER_SPACING && lastSpacing !== '0px') {
                                            targetCtx.letterSpacing = '0px';
                                            lastSpacing = '0px';
                                        }
                                        targetCtx.fillText(ch, x, y);
                                    }
                                }
                                if (j + 1 < charCount) {
                                    x += layout.emAdvances[j] * fontSizePx + spPx;
                                }
                            }
                        }
                    } else {
                        const fontStr = getWTFontStr(fontSizePx);
                        if (lastFont !== fontStr) {
                            targetCtx.font = fontStr;
                            lastFont = fontStr;
                        }
                        if (lastFill !== fillCol) {
                            targetCtx.fillStyle = fillCol;
                            lastFill = fillCol;
                        }

                        for (let li = 0; li < lineCount; li++) {
                            const y = startBaselineY + li * lineHeightPx;
                            const layout = wtm.hasNewline ? wtm.lineLayouts[li] : wtm.layout0;
                            const totalW = layout.totalEmWidth * fontSizePx;
                            let x = alignVal === 1 ? cxPx : (alignVal === -1 ? cxPx - totalW : cxPx - totalW * 0.5);

                            if (!layout.hasSymShift && (layout.chars.length <= 1 || SUPPORTS_CTX_LETTER_SPACING)) {
                                if (SUPPORTS_CTX_LETTER_SPACING) {
                                    const sp = layout.chars.length <= 1 ? '0px' : getWTSpacingStr(fontSizePx * WT_TEXT_LETTER_SPACING_EM);
                                    if (lastSpacing !== sp) {
                                        targetCtx.letterSpacing = sp;
                                        lastSpacing = sp;
                                    }
                                }
                                if (outlineCol) targetCtx.strokeText(layout.dispLine, x, y);
                                targetCtx.fillText(layout.dispLine, x, y);
                            } else {
                                if (SUPPORTS_CTX_LETTER_SPACING && lastSpacing !== '0px') {
                                    targetCtx.letterSpacing = '0px';
                                    lastSpacing = '0px';
                                }
                                const spPx = fontSizePx * WT_TEXT_LETTER_SPACING_EM;
                                for (let j = 0; j < layout.chars.length; j++) {
                                    const ch = layout.chars[j];
                                    if (ch === '\u2577') {
                                        drawScaledWTCircle(targetCtx, x, y, fontSizePx, !!outlineCol);
                                    } else if (ch === '\u252A') {
                                        drawWTHorzBar(targetCtx, x, y, fontSizePx, !!outlineCol);
                                    } else {
                                        if (outlineCol) targetCtx.strokeText(ch, x, y);
                                        targetCtx.fillText(ch, x, y);
                                    }
                                    if (j + 1 < layout.chars.length) {
                                        x += layout.emAdvances[j] * fontSizePx + spPx;
                                    }
                                }
                            }
                        }
                    }
                }

                if (isSel && !hidePerTextBox) {
                    endTextBatch();
                    const pad = fontSizeSight * 0.14;
                    drawWTTextDashedBox(targetCtx, {
                        minX: minX + padCull - pad,
                        minY: minY + padCull - pad,
                        maxX: maxX - padCull + pad,
                        maxY: maxY - padCull + pad
                    }, "rgba(0, 120, 215, 0.8)", baseLineW15);
                }
            }
            }
        }
        endTextBatch();
    }

    if (isAnimatingDrawing) {
        const limit = Math.min(animatedObjectsList.length, Math.floor(animationProgress) + 1);
        const visibleItems = [];
        const visCache = new Map();
        for (let i = 0; i < limit; i++) {
            const obj = animatedObjectsList[i];
            if (!obj) continue;
            const lid = obj.layer || 1;
            let vis = visCache.get(lid);
            if (vis === undefined) {
                vis = typeof isLayerVisible !== 'function' || isLayerVisible(lid);
                visCache.set(lid, vis);
            }
            if (vis) visibleItems.push(obj);
        }
        const op = (typeof getLayerOpacity === 'function') ? getLayerOpacity(1) : 1;
        renderObjectList(ctx, visibleItems, noTransform, false, null, op);

        animationProgress += animationSpeed;
        if (animationProgress >= animatedObjectsList.length + (60 * animationSpeed)) {
            stopDrawingAnimation();
        }
    } else {
        const curLayers = (typeof getLayers === 'function') ? getLayers() : null;
        const layerOpacity = (typeof getLayerOpacity === 'function') ? getLayerOpacity(1) : 1;

        let layersSig = String(layerOpacity);
        if (curLayers && curLayers.length > 1) {
            for (let i = 0; i < curLayers.length; i++) {
                const l = curLayers[i];
                layersSig += ',' + l.id + ':' + (l.visible ? 1 : 0);
            }
        } else {
            const singleLayerId = (curLayers && curLayers[0]) ? curLayers[0].id : 1;
            const singleVis = typeof isLayerVisible !== 'function' || isLayerVisible(singleLayerId);
            layersSig += ',' + singleLayerId + ':' + (singleVis ? 1 : 0);
        }

        const padX = globalVisualRotation === 0 ? Math.min(480, Math.round(canvas.width * 0.35)) : 0;
        const padY = globalVisualRotation === 0 ? Math.min(320, Math.round(canvas.height * 0.35)) : 0;
        const baseKey = `${canvas.width}x${canvas.height}|${globalVisualRotation}|${outlineCheckBoxVal ? 1 : 0}|${staticSceneVersion}|${layersSig}`;
        const ordSig = `${staticSceneVersion}|${layersSig}`;

        let orderedObjects;
        if (cachedOrderedObjects && cachedOrderedSig === ordSig) {
            orderedObjects = cachedOrderedObjects;
        } else {
            orderedObjects = [];
            if (curLayers && curLayers.length > 1) {
                const layerMap = new Map();
                for (let i = 0; i < curLayers.length; i++) {
                    const l = curLayers[i];
                    if (l.visible) layerMap.set(l.id, []);
                }
                const fallbackObjs = [];
                for (const object of objects.values()) {
                    const lId = object.layer || 1;
                    const bucket = layerMap.get(lId);
                    if (bucket) {
                        bucket.push(object);
                    } else if (typeof isLayerVisible !== 'function' || isLayerVisible(lId)) {
                        fallbackObjs.push(object);
                    }
                }
                for (let i = 0; i < fallbackObjs.length; i++) orderedObjects.push(fallbackObjs[i]);
                for (let i = curLayers.length - 1; i >= 0; i--) {
                    const bucket = layerMap.get(curLayers[i].id);
                    if (bucket) {
                        for (let j = 0; j < bucket.length; j++) orderedObjects.push(bucket[j]);
                    }
                }
            } else {
                const singleLayerId = (curLayers && curLayers[0]) ? curLayers[0].id : 1;
                const singleVis = typeof isLayerVisible !== 'function' || isLayerVisible(singleLayerId);
                if (singleVis) {
                    for (const object of objects.values()) {
                        const lid = object.layer || 1;
                        if (lid === singleLayerId || typeof isLayerVisible !== 'function' || isLayerVisible(lid)) {
                            orderedObjects.push(object);
                        }
                    }
                }
            }
            let hLines = false, hText = false, hQuads = false;
            for (let i = 0; i < orderedObjects.length; i++) {
                const t = orderedObjects[i] && orderedObjects[i].type;
                if (t === "line") hLines = true;
                else if (t === "text") hText = true;
                else if (t === "quad") hQuads = true;
                if (hLines && hText && hQuads) break;
            }
            cachedHasLines = hLines;
            cachedHasText = hText;
            cachedHasQuads = hQuads;
            cachedOrderedSig = ordSig;
            cachedOrderedObjects = orderedObjects;
        }

        if (!cachedHasText) {
            renderObjectList(ctx, orderedObjects, noTransform, false, null, layerOpacity, false, null, 5);
        } else {
            if (cachedHasLines) {
                renderObjectList(ctx, orderedObjects, noTransform, false, null, layerOpacity, false, null, 1);
            }

            const allowStaticDuringZoomOut = isActivelyZooming && !dragging && globalVisualRotation === 0 && staticSceneCanvas && staticCacheBaseKey === baseKey && staticCacheScale > scale;
            let staticHit = false;
            let blitX = 0, blitY = 0, blitW = 0, blitH = 0;

            if (!isSelecting && !isDraggingSelected && !transformState.active && staticSceneCanvas && staticCacheBaseKey === baseKey) {
                if (scale === staticCacheScale && (!isActivelyZooming || dragging)) {
                    if (globalVisualRotation === 0) {
                        const shiftX = (staticCacheScreenPos.x - screenPos.x) * scale;
                        const shiftY = (staticCacheScreenPos.y - screenPos.y) * scale;
                        if (Math.abs(shiftX) <= staticCachePadX + 0.5 && Math.abs(shiftY) <= staticCachePadY + 0.5) {
                            staticHit = true;
                            blitX = shiftX - staticCachePadX;
                            blitY = shiftY - staticCachePadY;
                            blitW = staticSceneCanvas.width;
                            blitH = staticSceneCanvas.height;
                        }
                    } else if (screenPos.x === staticCacheScreenPos.x && screenPos.y === staticCacheScreenPos.y) {
                        staticHit = true;
                        blitX = 0; blitY = 0;
                        blitW = staticSceneCanvas.width;
                        blitH = staticSceneCanvas.height;
                    }
                } else if (allowStaticDuringZoomOut) {
                    const drawRatio = scale / staticCacheScale;
                    if (drawRatio >= 0.45 && drawRatio < 1.0) {
                        const dx = halfW + (staticCacheScreenPos.x - screenPos.x) * scale - (halfW + staticCachePadX) * drawRatio;
                        const dy = halfH + (staticCacheScreenPos.y - screenPos.y) * scale - (halfH + staticCachePadY) * drawRatio;
                        const dw = staticSceneCanvas.width * drawRatio;
                        const dh = staticSceneCanvas.height * drawRatio;
                        if (dx <= 0.5 && dy <= 0.5 && (dx + dw) >= canvas.width - 0.5 && (dy + dh) >= canvas.height - 0.5) {
                            staticHit = true;
                            blitX = dx; blitY = dy; blitW = dw; blitH = dh;
                        }
                    }
                }
            }

            if (staticHit) {
                ctx.save();
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.imageSmoothingEnabled = true;
                ctx.drawImage(staticSceneCanvas, blitX, blitY, blitW, blitH);
                ctx.restore();

                if (selectedId !== null || selectedObjectsSet.size > 0) {
                    const selItems = [];
                    if (selectedObjectsSet.size > 0) {
                        for (const id of selectedObjectsSet) {
                            const o = objects.get(id);
                            if (o && o.type === "text" && (typeof isLayerVisible !== 'function' || isLayerVisible(o.layer || 1))) selItems.push(o);
                        }
                    } else if (selectedId !== null) {
                        const o = objects.get(selectedId);
                        if (o && o.type === "text" && (typeof isLayerVisible !== 'function' || isLayerVisible(o.layer || 1))) selItems.push(o);
                    }
                    if (selItems.length > 0) {
                        renderObjectList(ctx, selItems, noTransform, false, null, layerOpacity, false, null, 2);
                    }
                }
            } else {
                const rebuildStaticForPan = dragging && globalVisualRotation === 0 && orderedObjects.length > 120;
                const canBuildStaticCache = (!dragging && !isSelecting && !isActivelyZooming && !isDraggingSelected && !transformState.active) || rebuildStaticForPan;
                const useAtlasForText = (isActivelyZooming || isSelecting || isDraggingSelected || transformState.active) && !outlineCheckBoxVal && orderedObjects.length > 120;

                if (canBuildStaticCache) {
                    const cacheW = canvas.width + padX * 2;
                    const cacheH = canvas.height + padY * 2;
                    if (!staticSceneCanvas) {
                        staticSceneCanvas = document.createElement('canvas');
                        staticSceneCtx = staticSceneCanvas.getContext('2d');
                    }
                    if (staticSceneCanvas.width !== cacheW) staticSceneCanvas.width = cacheW;
                    if (staticSceneCanvas.height !== cacheH) staticSceneCanvas.height = cacheH;
                    staticSceneCtx.setTransform(1, 0, 0, 1, 0, 0);
                    staticSceneCtx.clearRect(0, 0, cacheW, cacheH);
                    if (globalVisualRotation !== 0) {
                        staticSceneCtx.translate(halfW, halfH);
                        staticSceneCtx.rotate(globalVisualRotation * Math.PI / 180);
                        staticSceneCtx.translate(-halfW, -halfH);
                    }
                    const cacheBounds = padX > 0 || padY > 0 ? {
                        pxOriginX: (halfW + padX) - screenPos.x * scale,
                        pxOriginY: (halfH + padY) - screenPos.y * scale,
                        minX: screenPos.x - (halfW + padX) * invScale,
                        maxX: screenPos.x + (halfW + padX) * invScale,
                        minY: screenPos.y - (halfH + padY) * invScale,
                        maxY: screenPos.y + (halfH + padY) * invScale
                    } : null;

                    renderObjectList(staticSceneCtx, orderedObjects, noTransform, false, (o) => !o.selected, layerOpacity, false, cacheBounds, 2);
                    staticCacheBaseKey = baseKey;
                    staticCacheScale = scale;
                    staticCacheScreenPos = { x: screenPos.x, y: screenPos.y };
                    staticCachePadX = padX;
                    staticCachePadY = padY;

                    ctx.save();
                    ctx.setTransform(1, 0, 0, 1, 0, 0);
                    ctx.drawImage(staticSceneCanvas, -padX, -padY);
                    ctx.restore();

                    if (selectedId !== null || selectedObjectsSet.size > 0) {
                        renderObjectList(ctx, orderedObjects, noTransform, false, (o) => !!o.selected, layerOpacity, false, null, 2);
                    }
                } else {
                    renderObjectList(ctx, orderedObjects, noTransform, false, null, layerOpacity, useAtlasForText, null, 2);
                }
            }

            if (cachedHasQuads) {
                renderObjectList(ctx, orderedObjects, noTransform, false, null, layerOpacity, false, null, 4);
            }
        }
    }

    if (drawMassGhost) {
        const allObjs = Array.from(objects.values());
        renderObjectList(ctx, allObjs, massTransformPoint, true, null, 1);
    }

    ctx.lineWidth = baseLineW1;
}

function getMousePos(offsetX, offsetY) {
    let rawX = offsetX * (canvas.width / canvas.clientWidth);
    let rawY = offsetY * (canvas.height / canvas.clientHeight);

    if (globalVisualRotation !== 0) {
        const rad = -globalVisualRotation * Math.PI / 180;
        const cx = canvas.width / 2;
        const cy = canvas.height / 2;

        const dx = rawX - cx;
        const dy = rawY - cy;

        return {
            x: dx * Math.cos(rad) - dy * Math.sin(rad) + cx,
            y: dx * Math.sin(rad) + dy * Math.cos(rad) + cy
        };
    }

    return { x: rawX, y: rawY };
}

function drawVectorizePreview() {
    if (window.vectorizeTempLines && window.vectorizeTempLines.length > 0) {
        ctx.save();
        ctx.globalAlpha = 0.7;
        ctx.strokeStyle = "rgba(100, 200, 100, 0.9)";
        ctx.lineWidth = getLineWidth(1.5);

        for (const line of window.vectorizeTempLines) {
            const from = v2disposSight2v2canvas(line.start);
            const to = v2disposSight2v2canvas(line.end);
            ctx.beginPath();
            ctx.moveTo(from.x, from.y);
            ctx.lineTo(to.x, to.y);
            ctx.stroke();
        }

        ctx.restore();
    }
    if (window.vectorizeTempQuads && window.vectorizeTempQuads.length > 0) {
        ctx.save();
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = "rgba(100, 200, 100, 0.9)";

        for (const q of window.vectorizeTempQuads) {
            const p1 = v2disposSight2v2canvas(q.pos1);
            const p2 = v2disposSight2v2canvas(q.pos2);
            const p3 = v2disposSight2v2canvas(q.pos3);
            const p4 = v2disposSight2v2canvas(q.pos4);
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.lineTo(p3.x, p3.y);
            ctx.lineTo(p4.x, p4.y);
            ctx.closePath();
            ctx.fill();
        }

        ctx.restore();
    }
    if (window.vectorizeTempTextColor && window.vectorizeTempTextColor.length > 0) {
        ctx.save();
        const dotScale = screenZoom * getBaseScale();
        const rCoeff = (dotScale * 0.004423) / 0.70;
        let minPx = Infinity, minPy = Infinity, maxPx = -Infinity, maxPy = -Infinity;
        for (const dot of window.vectorizeTempTextColor) {
            const p = v2disposSight2v2canvas(dot.pos);
            const r = Math.max(0.5, dot.size * rCoeff);
            if (!window.vectorizeTempTextColorBounds) {
                if (p.x - r < minPx) minPx = p.x - r;
                if (p.y - r < minPy) minPy = p.y - r;
                if (p.x + r > maxPx) maxPx = p.x + r;
                if (p.y + r > maxPy) maxPy = p.y + r;
            }
            ctx.fillStyle = `rgb(${dot.color.r}, ${dot.color.g}, ${dot.color.b})`;
            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.strokeStyle = "rgba(0, 120, 215, 0.95)";
        ctx.lineWidth = getLineWidth(2);
        ctx.setLineDash([8, 6]);
        if (window.vectorizeTempTextColorBounds && window.vectorizeTempTextColorBounds.length === 4) {
            const corners = window.vectorizeTempTextColorBounds.map(pt => v2disposSight2v2canvas(pt));
            ctx.beginPath();
            ctx.moveTo(corners[0].x, corners[0].y);
            ctx.lineTo(corners[1].x, corners[1].y);
            ctx.lineTo(corners[2].x, corners[2].y);
            ctx.lineTo(corners[3].x, corners[3].y);
            ctx.closePath();
            ctx.stroke();
        } else if (Number.isFinite(minPx)) {
            ctx.strokeRect(minPx, minPy, maxPx - minPx, maxPy - minPy);
        }
        ctx.setLineDash([]);
        ctx.restore();
    }
}

function drawGhost() {
    drawVectorizePreview();
    if (typeof mousePos === "undefined") return;

    let mousePosCanvas;
    let trueMousePosCanvas;

    if (!snapping) {
        trueMousePosCanvas = mousePosCanvas = v2disposSight2v2canvas(mousePos);
    }
    else {
        trueMousePosCanvas = v2disposSight2v2canvas(mousePos);

        const snapPos = snappingPos(mousePos);
        if (snapPos != null)
            mousePosCanvas = v2disposSight2v2canvas(snapPos);
        else
            mousePosCanvas = trueMousePosCanvas;
    }

    ctx.lineWidth = getLineWidth(1);

    ctx.strokeStyle = "rgba(0, 0, 0, 0.1)";
    ctx.fillStyle = "rgba(0, 0, 0, 0.1)";

    function drawCircle(x, y, r) {
        ctx.beginPath();
        ctx.arc(x, y, getLineWidth(r), 0, 2 * Math.PI, false);
        ctx.closePath();
        ctx.fill();
    }

    function drawLine(x1, y1, x2, y2) {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.closePath();
        ctx.stroke();
    }

    function drawQuad(coords) {
        ctx.beginPath();
        ctx.moveTo(coords[0].x, coords[0].y);
        for (let i = 1; i < coords.length; i++) ctx.lineTo(coords[i].x, coords[i].y);
        ctx.closePath();
        ctx.fill();
    }

    if (typeof isRefEditActive === 'function' && isRefEditActive()) {
        if (typeof drawRefEditOverlay === 'function') drawRefEditOverlay();
        return;
    }

    switch (tool) {
        case "lines":
            if (drawing) {
                const from = v2disposSight2v2canvas(startPos);
                const to = trueMousePosCanvas;

                const outlineCheckBoxVal = el("outlineCheckBox").checked;

                if (outlineCheckBoxVal) {
                    ctx.beginPath();
                    ctx.moveTo(from.x, from.y);
                    ctx.lineTo(to.x, to.y);
                    ctx.strokeStyle = "rgba(255, 255, 255, 0.5)";
                    ctx.lineWidth = getLineWidth(1);
                    ctx.stroke();
                }

                drawLine(from.x, from.y, to.x, to.y);
            }

            if (snapping) {
                drawCircle(mousePosCanvas.x, mousePosCanvas.y, 20);
            }

            break;

        case "quads":
            if (snapping) {
                drawCircle(mousePosCanvas.x, mousePosCanvas.y, 20);
            }

            if (quadPos.length === 0) {
                if (drawing && !snapping) {
                    drawCircle(mousePosCanvas.x, mousePosCanvas.y, 20);
                }
            }
            else if (quadPos.length === 1) {
                const qp0 = v2disposSight2v2canvas(quadPos[0]);
                if (!drawing) {
                    drawCircle(qp0.x, qp0.y, 10);
                }

                drawLine(qp0.x, qp0.y, mousePosCanvas.x, mousePosCanvas.y);
            }
            else if (quadPos.length === 2) {
                const qp0 = v2disposSight2v2canvas(quadPos[0]);
                const qp1 = v2disposSight2v2canvas(quadPos[1]);
                if (!drawing) {
                    drawLine(qp0.x, qp0.y, qp1.x, qp1.y);
                }
                else {
                    drawQuad([qp0, qp1, mousePosCanvas]);
                }

                drawLine(qp1.x, qp1.y, mousePosCanvas.x, mousePosCanvas.y);
            }
            else if (quadPos.length === 3) {
                const qp0 = v2disposSight2v2canvas(quadPos[0]);
                const qp1 = v2disposSight2v2canvas(quadPos[1]);
                const qp2 = v2disposSight2v2canvas(quadPos[2]);
                drawQuad([qp0, qp1, qp2, mousePosCanvas]);
            }

            break;
        case "hatch":
            if (typeof hatchBrushEnabled !== 'undefined' && hatchBrushEnabled) {
                const hbInput = el("hatchBrushThicknessInput");
                const hbVal = hbInput ? parseFloat(hbInput.value) : 10;
                const hbRadiusSight = (hbVal * 0.001) / 2;
                const hbRadiusPixel = sight2pixel(hbRadiusSight);

                if (typeof isDrawingHatchBrush !== 'undefined' && isDrawingHatchBrush && typeof hatchBrushPoints !== 'undefined' && hatchBrushPoints.length > 0) {
                    ctx.beginPath();
                    const startCanvas = v2disposSight2v2canvas(hatchBrushPoints[0]);
                    ctx.moveTo(startCanvas.x, startCanvas.y);
                    for (let i = 1; i < hatchBrushPoints.length; i++) {
                        const ptCanvas = v2disposSight2v2canvas(hatchBrushPoints[i]);
                        ctx.lineTo(ptCanvas.x, ptCanvas.y);
                    }
                    const curCanvas = v2disposSight2v2canvas(mousePos);
                    ctx.lineTo(curCanvas.x, curCanvas.y);

                    ctx.strokeStyle = "rgba(100, 200, 100, 0.35)";
                    ctx.lineWidth = hbRadiusPixel * 2;
                    ctx.lineCap = "round";
                    ctx.lineJoin = "round";
                    ctx.stroke();

                    ctx.lineCap = "butt";
                    ctx.lineJoin = "miter";
                    ctx.lineWidth = getLineWidth(1);
                }

                if (canvasHover || (typeof isDrawingHatchBrush !== 'undefined' && isDrawingHatchBrush)) {
                    ctx.beginPath();
                    ctx.arc(mousePosCanvas.x, mousePosCanvas.y, hbRadiusPixel, 0, 2 * Math.PI, false);
                    ctx.fillStyle = "rgba(100, 200, 100, 0.15)";
                    ctx.fill();
                    ctx.strokeStyle = "rgba(100, 200, 100, 0.8)";
                    ctx.lineWidth = getLineWidth(1.5);
                    ctx.stroke();
                }

                if (typeof previewHatchBrushLines !== 'undefined' && previewHatchBrushLines && previewHatchBrushLines.length > 0) {
                    ctx.save();
                    ctx.globalAlpha = 0.8;
                    ctx.strokeStyle = "rgba(100, 200, 100, 0.9)";
                    ctx.fillStyle = "rgba(100, 200, 100, 0.5)";
                    ctx.lineWidth = getLineWidth(2);

                    for (const item of previewHatchBrushLines) {
                        if (item.type === 'line' || !item.type) {
                            const from = v2disposSight2v2canvas(item.start);
                            const to = v2disposSight2v2canvas(item.end);
                            ctx.beginPath();
                            ctx.moveTo(from.x, from.y);
                            ctx.lineTo(to.x, to.y);
                            ctx.stroke();
                        } else if (item.type === 'quad') {
                            const p1 = v2disposSight2v2canvas(item.pos1);
                            const p2 = v2disposSight2v2canvas(item.pos2);
                            const p3 = v2disposSight2v2canvas(item.pos3);
                            const p4 = v2disposSight2v2canvas(item.pos4);
                            ctx.beginPath();
                            ctx.moveTo(p1.x, p1.y);
                            ctx.lineTo(p2.x, p2.y);
                            ctx.lineTo(p3.x, p3.y);
                            ctx.lineTo(p4.x, p4.y);
                            ctx.closePath();
                            ctx.fill();
                            ctx.stroke();
                        }
                    }
                    ctx.restore();
                }
                break;
            }

            let hRegions = (typeof isMultiRegionMode !== 'undefined' && isMultiRegionMode) ? hatchRegions : [hatchPoints];
            if (!hRegions) hRegions = [];

            for (let rIdx = 0; rIdx < hRegions.length; rIdx++) {
                const rPoints = hRegions[rIdx];
                if (!rPoints || rPoints.length === 0) continue;

                const isActive = (rIdx === (typeof currentHatchRegionIndex !== 'undefined' ? currentHatchRegionIndex : 0));

                ctx.strokeStyle = isActive ? "rgba(100, 200, 100, 0.4)" : "rgba(100, 200, 100, 0.8)";

                for (let i = 0; i < rPoints.length; i++) {
                    if (i > 0) {
                        const prevCanvas = v2disposSight2v2canvas(rPoints[i - 1]);
                        const pointCanvas = v2disposSight2v2canvas(rPoints[i]);
                        drawLine(prevCanvas.x, prevCanvas.y, pointCanvas.x, pointCanvas.y);
                    }
                }

                if (rPoints.length >= 3) {
                    const firstCanvas = v2disposSight2v2canvas(rPoints[0]);
                    const lastCanvas = v2disposSight2v2canvas(rPoints[rPoints.length - 1]);
                    drawLine(lastCanvas.x, lastCanvas.y, firstCanvas.x, firstCanvas.y);
                }

                if (isActive) {
                    let pointRadius = (window.innerWidth <= 950 || ('ontouchstart' in window)) ? 12 : 6;
                    for (let i = 0; i < rPoints.length; i++) {
                        const pointCanvas = v2disposSight2v2canvas(rPoints[i]);
                        const isBeingDragged = (typeof hatchVertexDragIndex !== 'undefined' && hatchVertexDragIndex === i);
                        drawCircle(pointCanvas.x, pointCanvas.y, isBeingDragged ? pointRadius * 1.6 : pointRadius);
                    }
                }
            }

            if (typeof previewHatchLines !== 'undefined' && previewHatchLines && previewHatchLines.length > 0) {
                ctx.save();
                ctx.globalAlpha = 0.6;
                ctx.strokeStyle = "rgba(100, 200, 100, 0.8)";
                ctx.fillStyle = "rgba(100, 200, 100, 0.4)";
                ctx.lineWidth = getLineWidth(2);

                for (const item of previewHatchLines) {
                    if (item.type === 'line' || !item.type) {
                        const from = v2disposSight2v2canvas(item.start);
                        const to = v2disposSight2v2canvas(item.end);
                        ctx.beginPath();
                        ctx.moveTo(from.x, from.y);
                        ctx.lineTo(to.x, to.y);
                        ctx.stroke();
                    } else if (item.type === 'quad') {
                        const p1 = v2disposSight2v2canvas(item.pos1);
                        const p2 = v2disposSight2v2canvas(item.pos2);
                        const p3 = v2disposSight2v2canvas(item.pos3);
                        const p4 = v2disposSight2v2canvas(item.pos4);
                        ctx.beginPath();
                        ctx.moveTo(p1.x, p1.y);
                        ctx.lineTo(p2.x, p2.y);
                        ctx.lineTo(p3.x, p3.y);
                        ctx.lineTo(p4.x, p4.y);
                        ctx.closePath();
                        ctx.fill();
                        ctx.stroke();
                    }
                }
                ctx.setLineDash([]);
                ctx.restore();
            }

            if (snapping) {
                drawCircle(mousePosCanvas.x, mousePosCanvas.y, 20);
            }
            break;
        case "curve":
            if (isDrawingCurve && curvePoints.length > 0) {
                ctx.beginPath();
                const startCanvas = v2disposSight2v2canvas(curvePoints[0]);
                ctx.moveTo(startCanvas.x, startCanvas.y);

                let limit = snapping ? curvePoints.length - 1 : curvePoints.length;

                for (let i = 1; i < limit; i++) {
                    const ptCanvas = v2disposSight2v2canvas(curvePoints[i]);
                    ctx.lineTo(ptCanvas.x, ptCanvas.y);
                }
                if (snapping) {
                    let snapP = snappingPos(mousePos);
                    let targetPos = snapP != null ? snapP : mousePos;
                    const targetCanvas = v2disposSight2v2canvas(targetPos);
                    ctx.lineTo(targetCanvas.x, targetCanvas.y);
                }

                ctx.strokeStyle = el("outlineCheckBox").checked ? "rgba(255,255,255,0.8)" : "rgba(0,0,0,0.5)";
                ctx.lineWidth = getLineWidth(1);
                ctx.stroke();
            }
            if (snapping) {
                drawCircle(mousePosCanvas.x, mousePosCanvas.y, 20);
            }
            break;
        case "text":
            if (textToolState.active) {
                if (typeof isWTTextMode === 'function' && isWTTextMode()) {
                    const txt = document.getElementById('textInputContent')?.value || '';
                    const sz = parseFloat(document.getElementById('textFontSize')?.value) || 10;
                    const wtColor = typeof getWTTextColor === 'function' ? getWTTextColor() : { r: 0, g: 0, b: 0, a: 255 };
                    const posSight = { x: textToolState.rect.x, y: textToolState.rect.y };
                    const metrics = getWTTextMetrics(txt, sz, 0, posSight);
                    const paddedBox = getWTTextPaddedBox(metrics);

                    drawWTTextDashedBox(ctx, paddedBox, "rgba(0, 0, 0, 0.8)", getLineWidth(1));

                    if (txt) {
                        const posCanvas = v2disposSight2v2canvas(posSight);
                        let outlineCol = null;
                        if (el("outlineCheckBox")?.checked) {
                            const lum = 0.299 * wtColor.r + 0.587 * wtColor.g + 0.114 * wtColor.b;
                            outlineCol = lum > 140 ? "rgba(0, 0, 0, 0.8)" : "rgba(255, 255, 255, 0.8)";
                        }
                        drawWTTextOnContext(ctx, txt, sz, 0, posCanvas, screenZoom * getBaseScale(), formatWTTextColor(wtColor, 1), outlineCol, getLineWidth(2));
                    }
                    break;
                }
                const rectCanvas = {
                    tl: v2disposSight2v2canvas({ x: textToolState.rect.x, y: textToolState.rect.y }),
                    br: v2disposSight2v2canvas({ x: textToolState.rect.x + textToolState.rect.w, y: textToolState.rect.y + textToolState.rect.h }),
                    tr: v2disposSight2v2canvas({ x: textToolState.rect.x + textToolState.rect.w, y: textToolState.rect.y }),
                    bl: v2disposSight2v2canvas({ x: textToolState.rect.x, y: textToolState.rect.y + textToolState.rect.h })
                };

                ctx.save();
                ctx.strokeStyle = "rgba(0, 0, 0, 0.8)";
                ctx.lineWidth = getLineWidth(1);
                ctx.setLineDash([5, 5]);
                ctx.strokeRect(rectCanvas.tl.x, rectCanvas.tl.y, rectCanvas.br.x - rectCanvas.tl.x, rectCanvas.br.y - rectCanvas.tl.y);
                ctx.setLineDash([]);

                ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
                drawCircle(rectCanvas.tl.x, rectCanvas.tl.y, 8);
                drawCircle(rectCanvas.tr.x, rectCanvas.tr.y, 8);
                drawCircle(rectCanvas.bl.x, rectCanvas.bl.y, 8);
                drawCircle(rectCanvas.br.x, rectCanvas.br.y, 8);

                ctx.strokeStyle = el("outlineCheckBox").checked ? "rgba(255,255,255,0.8)" : "rgba(0,0,0,0.8)";
                ctx.lineWidth = getLineWidth(1);

                const isFilled = document.getElementById('textFillCheckbox') && document.getElementById('textFillCheckbox').checked;

                if (isFilled && typeof previewTextQuads !== 'undefined' && previewTextQuads.length > 0) {
                    ctx.fillStyle = "rgba(0, 0, 0, 0.5)";
                    for (const q of previewTextQuads) {
                        const p1 = v2disposSight2v2canvas(q[0]), p2 = v2disposSight2v2canvas(q[1]);
                        const p3 = v2disposSight2v2canvas(q[2]), p4 = v2disposSight2v2canvas(q[3]);
                        ctx.beginPath();
                        ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y);
                        ctx.lineTo(p3.x, p3.y); ctx.lineTo(p4.x, p4.y);
                        ctx.closePath();
                        ctx.fill();
                        ctx.stroke();
                    }
                } else {
                    previewTextLines.forEach(line => {
                        const from = v2disposSight2v2canvas(line.start);
                        const to = v2disposSight2v2canvas(line.end);
                        drawLine(from.x, from.y, to.x, to.y);
                    });
                }

                ctx.restore();
            }
            break;
        case "brush":
            let brushThicknessVal = typeof getBrushThickness === 'function' ? getBrushThickness() : 10;
            let brushRadiusSight = (brushThicknessVal * 0.001) / 2;
            let brushRadiusPixel = sight2pixel(brushRadiusSight);

            if (isDrawingBrush && brushPoints.length > 0) {
                if (typeof isBrushStraightLinesEnabled === 'function' && isBrushStraightLinesEnabled()) {
                    let p1 = brushPoints[0];
                    let targetPos = mousePos;
                    if (snapping || mobileSnappingActive) {
                        let snapRad = (mobileSnappingActive && !snapping) ? 40 : Infinity;
                        let snapP = snappingPos(mousePos, snapRad);
                        if (snapP != null) targetPos = snapP;
                    }
                    let dx = targetPos.x - p1.x;
                    let dy = targetPos.y - p1.y;
                    let len = Math.hypot(dx, dy);
                    if (len > 0.000001) {
                        const isRoundCap = (typeof brushMode !== 'undefined' ? brushMode : 'flat') === 'round';
                        const outlineCheckBoxVal = el("outlineCheckBox").checked;

                        if (isRoundCap) {
                            const startCanvas = v2disposSight2v2canvas(p1);
                            const targetCanvas = v2disposSight2v2canvas(targetPos);
                            ctx.beginPath();
                            ctx.moveTo(startCanvas.x, startCanvas.y);
                            ctx.lineTo(targetCanvas.x, targetCanvas.y);
                            ctx.strokeStyle = outlineCheckBoxVal ? "rgba(255, 255, 255, 0.8)" : "rgba(0, 0, 0, 0.5)";
                            ctx.lineWidth = brushRadiusPixel * 2;
                            ctx.lineCap = "round";
                            ctx.stroke();
                            ctx.lineCap = "butt";
                        } else {
                            let nx = -dy / len;
                            let ny = dx / len;
                            let halfThick = brushRadiusSight;
                            let q1 = v2disposSight2v2canvas({ x: p1.x + nx * halfThick, y: p1.y + ny * halfThick });
                            let q2 = v2disposSight2v2canvas({ x: targetPos.x + nx * halfThick, y: targetPos.y + ny * halfThick });
                            let q3 = v2disposSight2v2canvas({ x: targetPos.x - nx * halfThick, y: targetPos.y - ny * halfThick });
                            let q4 = v2disposSight2v2canvas({ x: p1.x - nx * halfThick, y: p1.y - ny * halfThick });

                            if (outlineCheckBoxVal) {
                                ctx.beginPath();
                                ctx.moveTo(q1.x, q1.y);
                                ctx.lineTo(q2.x, q2.y);
                                ctx.lineTo(q3.x, q3.y);
                                ctx.lineTo(q4.x, q4.y);
                                ctx.closePath();
                                ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
                                ctx.lineWidth = getLineWidth(1);
                                ctx.stroke();
                            }

                            ctx.beginPath();
                            ctx.moveTo(q1.x, q1.y);
                            ctx.lineTo(q2.x, q2.y);
                            ctx.lineTo(q3.x, q3.y);
                            ctx.lineTo(q4.x, q4.y);
                            ctx.closePath();
                            ctx.fillStyle = outlineCheckBoxVal ? "rgba(255, 255, 255, 0.8)" : "rgba(0, 0, 0, 0.5)";
                            ctx.fill();
                        }
                    } else {
                        const startCanvas = v2disposSight2v2canvas(p1);
                        ctx.beginPath();
                        ctx.arc(startCanvas.x, startCanvas.y, brushRadiusPixel, 0, 2 * Math.PI, false);
                        ctx.fillStyle = el("outlineCheckBox").checked ? "rgba(255, 255, 255, 0.8)" : "rgba(0, 0, 0, 0.5)";
                        ctx.fill();
                    }
                } else {
                    ctx.beginPath();
                    const startCanvas = v2disposSight2v2canvas(brushPoints[0]);
                    ctx.moveTo(startCanvas.x, startCanvas.y);

                    let limit = snapping ? brushPoints.length - 1 : brushPoints.length;

                    for (let i = 1; i < limit; i++) {
                        const ptCanvas = v2disposSight2v2canvas(brushPoints[i]);
                        ctx.lineTo(ptCanvas.x, ptCanvas.y);
                    }
                    if (snapping) {
                        let snapP = snappingPos(mousePos);
                        let targetPos = snapP != null ? snapP : mousePos;
                        const targetCanvas = v2disposSight2v2canvas(targetPos);
                        ctx.lineTo(targetCanvas.x, targetCanvas.y);
                    }

                    ctx.strokeStyle = el("outlineCheckBox").checked ? "rgba(255,255,255,0.8)" : "rgba(0,0,0,0.5)";
                    ctx.lineWidth = brushRadiusPixel * 2;
                    ctx.lineCap = "round";
                    ctx.lineJoin = "round";
                    ctx.stroke();

                    ctx.lineCap = "butt";
                    ctx.lineJoin = "miter";
                    ctx.lineWidth = getLineWidth(1);
                }
            }

            if (!isDrawingBrush) {
                ctx.beginPath();
                ctx.arc(mousePosCanvas.x, mousePosCanvas.y, brushRadiusPixel, 0, 2 * Math.PI, false);
                ctx.strokeStyle = "rgba(0, 0, 0, 0.5)";
                ctx.lineWidth = getLineWidth(1);
                ctx.stroke();
            }

            if (snapping) {
                drawCircle(mousePosCanvas.x, mousePosCanvas.y, 20);
            }
            break;
        case "eraser":
            let eraserThicknessInput = el("eraserThicknessInput");
            let eraserThicknessVal = eraserThicknessInput ? parseFloat(eraserThicknessInput.value) : 10;
            let eraserRadiusSight = (eraserThicknessVal * 0.001) / 2;
            let eraserRadiusPixel = sight2pixel(eraserRadiusSight);

            if (isDrawingEraser && eraserPoints.length > 0) {
                ctx.beginPath();
                const startCanvas = v2disposSight2v2canvas(eraserPoints[0]);
                ctx.moveTo(startCanvas.x, startCanvas.y);

                for (let i = 1; i < eraserPoints.length; i++) {
                    const ptCanvas = v2disposSight2v2canvas(eraserPoints[i]);
                    ctx.lineTo(ptCanvas.x, ptCanvas.y);
                }
                const curCanvas = v2disposSight2v2canvas(mousePos);
                ctx.lineTo(curCanvas.x, curCanvas.y);

                ctx.strokeStyle = "rgba(235, 59, 59, 0.4)";
                ctx.lineWidth = eraserRadiusPixel * 2;
                ctx.lineCap = "round";
                ctx.lineJoin = "round";
                ctx.stroke();

                ctx.lineCap = "butt";
                ctx.lineJoin = "miter";
                ctx.lineWidth = getLineWidth(1);
            }

            ctx.beginPath();
            ctx.arc(mousePosCanvas.x, mousePosCanvas.y, eraserRadiusPixel, 0, 2 * Math.PI, false);
            ctx.strokeStyle = "rgba(235, 59, 59, 0.8)";
            ctx.lineWidth = getLineWidth(1.5);
            ctx.stroke();
            break;
        case "fill":
            let fRegions = (typeof isFillMultiRegionMode !== 'undefined' && isFillMultiRegionMode) ? fillRegions : [fillPoints];
            if (!fRegions) fRegions = [];

            for (let rIdx = 0; rIdx < fRegions.length; rIdx++) {
                const rPoints = fRegions[rIdx];
                if (!rPoints || rPoints.length === 0) continue;

                const isActive = (rIdx === (typeof currentFillRegionIndex !== 'undefined' ? currentFillRegionIndex : 0));

                ctx.strokeStyle = isActive ? "rgba(100, 150, 255, 0.4)" : "rgba(100, 150, 255, 0.8)";

                for (let i = 0; i < rPoints.length; i++) {
                    if (i > 0) {
                        const prevCanvas = v2disposSight2v2canvas(rPoints[i - 1]);
                        const pointCanvas = v2disposSight2v2canvas(rPoints[i]);
                        drawLine(prevCanvas.x, prevCanvas.y, pointCanvas.x, pointCanvas.y);
                    }
                }

                if (rPoints.length >= 3) {
                    const firstCanvas = v2disposSight2v2canvas(rPoints[0]);
                    const lastCanvas = v2disposSight2v2canvas(rPoints[rPoints.length - 1]);
                    drawLine(lastCanvas.x, lastCanvas.y, firstCanvas.x, firstCanvas.y);
                }

                if (isActive) {
                    let pointRadius = (window.innerWidth <= 950 || ('ontouchstart' in window)) ? 12 : 6;
                    for (let i = 0; i < rPoints.length; i++) {
                        const pointCanvas = v2disposSight2v2canvas(rPoints[i]);
                        const isBeingDragged = (typeof fillVertexDragIndex !== 'undefined' && fillVertexDragIndex === i);
                        drawCircle(pointCanvas.x, pointCanvas.y, isBeingDragged ? pointRadius * 1.6 : pointRadius);
                    }
                }
            }

            if (previewFillQuads && previewFillQuads.length > 0) {
                ctx.save();

                const fillOpInput = document.getElementById("fillOpacityInput");
                const fillOp = fillOpInput ? parseFloat(fillOpInput.value) : 0.4;

                ctx.globalAlpha = 1;
                ctx.fillStyle = `rgba(100, 150, 255, ${fillOp})`;
                ctx.strokeStyle = `rgba(100, 150, 255, ${Math.min(1, fillOp * 2)})`;
                for (const q of previewFillQuads) {
                    const p1 = v2disposSight2v2canvas(q[0]), p2 = v2disposSight2v2canvas(q[1]);
                    const p3 = v2disposSight2v2canvas(q[2]), p4 = v2disposSight2v2canvas(q[3]);
                    ctx.beginPath();
                    ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y);
                    ctx.lineTo(p3.x, p3.y); ctx.lineTo(p4.x, p4.y);
                    ctx.closePath();
                    ctx.fill(); ctx.stroke();
                }
                ctx.restore();
            }
            if (snapping) drawCircle(mousePosCanvas.x, mousePosCanvas.y, 20);
            break;
        case "shapes":
            if (freeShapeState.active && freeShapeState.points.length > 0) {
                ctx.save();
                ctx.strokeStyle = el("outlineCheckBox").checked ? "rgba(255,255,255,0.8)" : "rgba(80, 130, 255, 0.9)";
                ctx.lineWidth = getLineWidth(1.5);
                ctx.lineCap = "round";
                ctx.lineJoin = "round";

                ctx.beginPath();
                const startCanvas = v2disposSight2v2canvas(freeShapeState.points[0]);
                ctx.moveTo(startCanvas.x, startCanvas.y);
                for (let i = 1; i < freeShapeState.points.length; i++) {
                    const ptCanvas = v2disposSight2v2canvas(freeShapeState.points[i]);
                    ctx.lineTo(ptCanvas.x, ptCanvas.y);
                }
                ctx.stroke();

                ctx.setLineDash([4, 4]);
                ctx.beginPath();
                const lastCanvas = v2disposSight2v2canvas(freeShapeState.points[freeShapeState.points.length - 1]);
                ctx.moveTo(lastCanvas.x, lastCanvas.y);
                ctx.lineTo(mousePosCanvas.x, mousePosCanvas.y);
                ctx.lineTo(startCanvas.x, startCanvas.y);
                ctx.stroke();
                ctx.setLineDash([]);

                ctx.lineCap = "butt";
                ctx.lineJoin = "miter";
                ctx.restore();
            }
            if (shapesToolState.active && shapesToolState.box) {
                const box = shapesToolState.box;

                ctx.save();
                ctx.strokeStyle = el("outlineCheckBox").checked ? "rgba(124, 124, 124, 0.8)" : "rgba(0,0,0,0.8)";
                ctx.lineWidth = getLineWidth(1);
                previewShapeLines.forEach(line => {
                    const from = v2disposSight2v2canvas(line.start);
                    const to = v2disposSight2v2canvas(line.end);
                    drawLine(from.x, from.y, to.x, to.y);
                });
                ctx.restore();
                ctx.save();
                ctx.strokeStyle = "rgba(0, 0, 0, 0.8)";
                ctx.fillStyle = "rgba(255, 255, 255, 1)";
                ctx.lineWidth = getLineWidth(2);

                const cos = Math.cos(box.angle), sin = Math.sin(box.angle);
                const corners = [
                    { x: -box.w / 2, y: -box.h / 2 }, { x: box.w / 2, y: -box.h / 2 },
                    { x: box.w / 2, y: box.h / 2 }, { x: -box.w / 2, y: box.h / 2 }
                ].map(pt => v2disposSight2v2canvas({
                    x: box.cx + pt.x * cos - pt.y * sin,
                    y: box.cy + pt.x * sin + pt.y * cos
                }));

                ctx.setLineDash([5, 5]);
                ctx.beginPath();
                ctx.moveTo(corners[0].x, corners[0].y);
                corners.forEach(c => ctx.lineTo(c.x, c.y));
                ctx.closePath();
                ctx.stroke();
                ctx.setLineDash([]);

                const handles = getShapesTransformHandles(box);
                const tHandle = handles.find(h => h.id === 'scale_t').p;
                const rotHandle = handles.find(h => h.id === 'rotate').p;

                const tScreen = v2disposSight2v2canvas(tHandle);
                const rotScreen = v2disposSight2v2canvas(rotHandle);
                ctx.beginPath();
                ctx.moveTo(tScreen.x, tScreen.y);
                ctx.lineTo(rotScreen.x, rotScreen.y);
                ctx.stroke();

                handles.forEach(h => {
                    const canvasPos = v2disposSight2v2canvas(h.p);
                    ctx.beginPath();
                    ctx.arc(canvasPos.x, canvasPos.y, h.id === 'rotate' ? getLineWidth(12) : getLineWidth(8), 0, Math.PI * 2);
                    ctx.fill(); ctx.stroke();
                });

                ctx.restore();
            }
            break;
    }
    if (typeof currentActiveTabId !== 'undefined' && currentActiveTabId === 'reference' && typeof isRefFreeMove !== 'undefined' && isRefFreeMove) {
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

            ctx.strokeStyle = "rgba(0, 0, 0, 0.8)";
            ctx.setLineDash([5, 5]);
            ctx.stroke();

            ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
            ctx.lineDashOffset = 5;
            ctx.stroke();

            ctx.setLineDash([]);
            ctx.lineDashOffset = 0;

            ctx.strokeStyle = "rgba(0, 0, 0, 0.8)";
            ctx.fillStyle = "rgba(255, 255, 255, 1)";
            const handles = getTransformHandles(box, !isSelectionTextOnly());
            const tHandle = handles.find(h => h.id === 'scale_t')?.p;
            const rotHandle = handles.find(h => h.id === 'rotate')?.p;

            if (tHandle && rotHandle) {
                const tScreen = v2disposSight2v2canvas(tHandle);
                const rotScreen = v2disposSight2v2canvas(rotHandle);
                ctx.beginPath();
                ctx.moveTo(tScreen.x, tScreen.y);
                ctx.lineTo(rotScreen.x, rotScreen.y);
                ctx.stroke();
            }

            handles.forEach(h => {
                const canvasPos = v2disposSight2v2canvas(h.p);
                ctx.beginPath();
                ctx.arc(canvasPos.x, canvasPos.y, h.id === 'rotate' ? getLineWidth(12) : getLineWidth(8), 0, Math.PI * 2);
                ctx.fill(); ctx.stroke();
            });

            ctx.restore();
        }
    }
    if (tool === "select" && isSelecting) {
        if (selectionShapeMode === 'rect' && selectionRect) {
            const from = v2disposSight2v2canvas({ x: selectionRect.startX, y: selectionRect.startY });
            const to = v2disposSight2v2canvas({ x: selectionRect.endX, y: selectionRect.endY });

            ctx.save();
            ctx.globalAlpha = 0.3;
            ctx.fillStyle = "rgba(0, 59, 185, 0.3)";
            ctx.fillRect(from.x, from.y, to.x - from.x, to.y - from.y);
            ctx.strokeStyle = "rgba(149, 183, 255, 0.8)";
            ctx.lineWidth = getLineWidth(2);
            ctx.strokeRect(from.x, from.y, to.x - from.x, to.y - from.y);
            ctx.restore();
        }
        else if (selectionShapeMode === 'lasso' && lassoPoints.length > 0) {
            ctx.save();
            ctx.beginPath();
            const startCanvas = v2disposSight2v2canvas(lassoPoints[0]);
            ctx.moveTo(startCanvas.x, startCanvas.y);

            for (let i = 1; i < lassoPoints.length; i++) {
                const pt = v2disposSight2v2canvas(lassoPoints[i]);
                ctx.lineTo(pt.x, pt.y);
            }
            ctx.closePath();

            ctx.globalAlpha = 0.3;
            ctx.fillStyle = "rgba(0, 59, 185, 0.3)";
            ctx.fill("evenodd");
            ctx.strokeStyle = "rgba(149, 183, 255, 0.8)";
            ctx.lineWidth = getLineWidth(2);
            ctx.stroke();
            ctx.restore();
        }
    }
    if (tool === "select" && selectedObjectsSet.size > 0 && !selectionRect && !isSelecting) {
        const currentHash = Array.from(selectedObjectsSet).sort().join(',');

        if (!transformState.box || transformState.selectedIdsHash !== currentHash) {
            if (!transformState.active && !isDraggingSelected) updateTransformBoxFromSelection();
        }

        const box = transformState.box;
        if (box) {
            ctx.save();
            ctx.strokeStyle = "rgba(0, 120, 215, 0.8)";
            ctx.fillStyle = "rgba(255, 255, 255, 1)";
            ctx.lineWidth = getLineWidth(1.5);

            const cos = Math.cos(box.angle), sin = Math.sin(box.angle);

            const corners = [
                { x: -box.w / 2, y: -box.h / 2 }, { x: box.w / 2, y: -box.h / 2 },
                { x: box.w / 2, y: box.h / 2 }, { x: -box.w / 2, y: box.h / 2 }
            ].map(pt => v2disposSight2v2canvas({
                x: box.cx + pt.x * cos - pt.y * sin,
                y: box.cy + pt.x * sin + pt.y * cos
            }));

            ctx.setLineDash([5, 5]);
            ctx.beginPath();
            ctx.moveTo(corners[0].x, corners[0].y);
            corners.forEach(c => ctx.lineTo(c.x, c.y));
            ctx.closePath();
            ctx.stroke();
            ctx.setLineDash([]);

            const handles = getTransformHandles(box, !isSelectionTextOnly(), selectedObjectsSet.size === 1 && isSelectionTextOnly());
            const tHandle = handles.find(h => h.id === 'scale_t')?.p;
            const rotHandle = handles.find(h => h.id === 'rotate')?.p;

            if (tHandle && rotHandle) {
                const tScreen = v2disposSight2v2canvas(tHandle);
                const rotScreen = v2disposSight2v2canvas(rotHandle);
                ctx.beginPath();
                ctx.moveTo(tScreen.x, tScreen.y);
                ctx.lineTo(rotScreen.x, rotScreen.y);
                ctx.stroke();
            }

            ctx.restore();
            drawTransformHandleCircles(handles);
        }
    } else if (selectedObjectsSet.size === 0) {
        if (!transformState.active) transformState.box = null;
        if (selectedId !== null) {
            const selObj = objects.get(selectedId);
            if (selObj && selObj.type === 'text' && (typeof isLayerVisible !== 'function' || isLayerVisible(selObj.layer || 1))) {
                drawTransformHandleCircles(getTransformHandles(getWTBoxFromTextObj(selObj), false, true));
            }
        }
    }

}

function drawReference(index) {
    if (typeof referenceArray === 'undefined') return;
    const ref = referenceArray[index];

    if (!ref || ref.obj == null) return;

    const refAspectRatio = ref.obj.width / ref.obj.height;

    const centerX = ref.x;
    const centerY = ref.y;
    const halfWidth = (ref.size / 2) * refAspectRatio;
    const halfHeight = ref.size / 2;

    const centerCanvas = v2disposSight2v2canvas({ x: centerX, y: centerY });

    ctx.save();
    ctx.translate(centerCanvas.x, centerCanvas.y);
    ctx.rotate(ref.rotation * Math.PI / 180);

    ctx.globalAlpha = (typeof isRefEditActive === 'function' && isRefEditActive() && index === currentReference)
        ? 1
        : ref.opacity;

    try {
        const pixelWidth = (halfWidth * 2) * screenZoom * getBaseScale();
        const pixelHeight = (halfHeight * 2) * screenZoom * getBaseScale();

        ctx.drawImage(ref.obj, -pixelWidth / 2, -pixelHeight / 2, pixelWidth, pixelHeight);
        if (typeof isRefEditRestorePreview === 'function' && isRefEditRestorePreview(index) && typeof getRefRestoreGhostCanvas === 'function') {
            const ghostCanvas = getRefRestoreGhostCanvas(ref);
            if (ghostCanvas) {
                ctx.drawImage(ghostCanvas, -pixelWidth / 2, -pixelHeight / 2, pixelWidth, pixelHeight);
            }
        }
    }
    catch (e) {
        ref.obj = null;
        alert(lang === ru ? "Картинка не найдена/не подходит!" : "Image not found/not applicable!");
    }

    ctx.restore();
    ctx.globalAlpha = 1;
}

function getArrowSources(object) {
    const arrowSources = [];

    switch (object.type) {
        case "line":
            arrowSources.push(v2disposSight2v2canvas(object.start));
            arrowSources.push(v2disposSight2v2canvas(object.end));

            break;

        case "quad":
            arrowSources.push(v2disposSight2v2canvas(object.pos1));
            arrowSources.push(v2disposSight2v2canvas(object.pos2));
            arrowSources.push(v2disposSight2v2canvas(object.pos3));
            arrowSources.push(v2disposSight2v2canvas(object.pos4));

            break;

        case "text":
            arrowSources.push(v2disposSight2v2canvas(object.pos));

            break;
    }

    return arrowSources;
}

let hoveredArrowHitbox = null;

function drawArrows() {
    if (selectedId == null) return;
    const object = objects.get(selectedId);
    if (!object) return;

    ctx.globalAlpha = 0.5;

    const arrowSources = getArrowSources(object);
    const arrowHitboxes = getArrowHitboxes(arrowSources);

    hoveredArrowHitbox = null;

    for (let i = 0; i < arrowHitboxes.length; i++) {
        const hitbox = arrowHitboxes[i];
        if (hitbox.type === 'rect') {
            if (mousePosWindow.x > hitbox.x1 && mousePosWindow.y > hitbox.y1 &&
                mousePosWindow.x < hitbox.x2 && mousePosWindow.y < hitbox.y2) {
                hoveredArrowHitbox = i;
            }
        } else if (hitbox.type === 'circle') {
            const dist = Math.hypot(mousePosWindow.x - hitbox.x, mousePosWindow.y - hitbox.y);
            if (dist <= hitbox.r) {
                hoveredArrowHitbox = i;
            }
        }
    }

    let hoveredSource = null;
    let hoveredAxis = null;

    if (hoveredArrowHitbox != null) {
        hoveredSource = Math.floor(hoveredArrowHitbox / 3);
        hoveredAxis = hoveredArrowHitbox % 3;
    }

    let mobileMult = (window.innerWidth <= 950 || ('ontouchstart' in window)) ? 2 : 1;

    for (let i = 0; i < arrowSources.length; i++) {
        const pos = arrowSources[i];

        ctx.lineWidth = getLineWidth(5 * mobileMult);
        const size100 = getLineWidth(100 * mobileMult);
        const size80 = getLineWidth(80 * mobileMult);
        const size10 = getLineWidth(10 * mobileMult);
        const size15 = getLineWidth(15 * mobileMult);

        // Центральный кружок
        ctx.fillStyle = (hoveredSource === i && hoveredAxis === 2) ? "rgba(0, 0, 0, 0.8)" : "rgba(0, 0, 0, 0.4)";
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, size15, 0, Math.PI * 2);
        ctx.fill();

        // X
        ctx.strokeStyle = (hoveredSource === i && hoveredAxis === 0) ? "rgb(128, 0, 0, 1)" : "rgb(255, 0, 0, 1)";
        ctx.beginPath();
        ctx.moveTo(pos.x + size15, pos.y)
        ctx.lineTo(pos.x + size100, pos.y);
        ctx.moveTo(pos.x + size80, pos.y - size10);
        ctx.lineTo(pos.x + size100, pos.y);
        ctx.lineTo(pos.x + size80, pos.y + size10);
        ctx.stroke();

        // Y
        ctx.strokeStyle = (hoveredSource === i && hoveredAxis === 1) ? "rgb(0, 128, 0, 1)" : "rgb(0, 255, 0, 1)";
        ctx.beginPath();
        ctx.moveTo(pos.x, pos.y - size15);
        ctx.lineTo(pos.x, pos.y - size100);
        ctx.moveTo(pos.x - size10, pos.y - size80);
        ctx.lineTo(pos.x, pos.y - size100);
        ctx.lineTo(pos.x + size10, pos.y - size80);
        ctx.stroke();
    }

    ctx.globalAlpha = 1;
}

function getArrowHitboxes(cachedArrowSources) {
    if (selectedId == null) return [];
    const object = objects.get(selectedId);
    if (!object) return [];
    const arrowSources = cachedArrowSources || getArrowSources(object);
    const arrowHitboxes = [];

    const isTouch = ('ontouchstart' in window);

    const hitboxSize = isTouch ? 45 : 10;

    let size100 = getLineWidth(100);
    if (isTouch) {
        size100 *= 1.4;
    }

    for (const src of arrowSources) {
        arrowHitboxes.push({
            type: 'rect',
            x1: src.x - hitboxSize,
            y1: src.y - hitboxSize,
            x2: src.x + size100 + hitboxSize,
            y2: src.y + hitboxSize
        });
        arrowHitboxes.push({
            type: 'rect',
            x1: src.x - hitboxSize,
            y1: src.y - size100 - hitboxSize,
            x2: src.x + hitboxSize,
            y2: src.y + hitboxSize
        });
        arrowHitboxes.push({
            type: 'circle',
            x: src.x,
            y: src.y,
            r: getLineWidth(15) + hitboxSize
        });
    }
    return arrowHitboxes;
}

function isLineIntersectsRect(lineStart, lineEnd, rectMinX, rectMinY, rectMaxX, rectMaxY) {
    const startInside = (lineStart.x >= rectMinX && lineStart.x <= rectMaxX &&
        lineStart.y >= rectMinY && lineStart.y <= rectMaxY);
    const endInside = (lineEnd.x >= rectMinX && lineEnd.x <= rectMaxX &&
        lineEnd.y >= rectMinY && lineEnd.y <= rectMaxY);

    if (startInside || endInside) return true;

    const p1 = lineStart, p2 = lineEnd;

    if ((p1.x - rectMinX) * (p2.x - rectMinX) < 0) {
        const t = (rectMinX - p1.x) / (p2.x - p1.x);
        const y = p1.y + (p2.y - p1.y) * t;
        if (y >= rectMinY && y <= rectMaxY) return true;
    }
    if ((p1.x - rectMaxX) * (p2.x - rectMaxX) < 0) {
        const t = (rectMaxX - p1.x) / (p2.x - p1.x);
        const y = p1.y + (p2.y - p1.y) * t;
        if (y >= rectMinY && y <= rectMaxY) return true;
    }
    if ((p1.y - rectMinY) * (p2.y - rectMinY) < 0) {
        const t = (rectMinY - p1.y) / (p2.y - p1.y);
        const x = p1.x + (p2.x - p1.x) * t;
        if (x >= rectMinX && x <= rectMaxX) return true;
    }
    if ((p1.y - rectMaxY) * (p2.y - rectMaxY) < 0) {
        const t = (rectMaxY - p1.y) / (p2.y - p1.y);
        const x = p1.x + (p2.x - p1.x) * t;
        if (x >= rectMinX && x <= rectMaxX) return true;
    }

    return false;
}

function isQuadIntersectsRect(quad, rectMinX, rectMinY, rectMaxX, rectMaxY) {
    const points = [quad.pos1, quad.pos2, quad.pos3, quad.pos4];

    for (const p of points) {
        if (p.x >= rectMinX && p.x <= rectMaxX && p.y >= rectMinY && p.y <= rectMaxY) {
            return true;
        }
    }

    const edges = [
        [quad.pos1, quad.pos2], [quad.pos2, quad.pos3],
        [quad.pos3, quad.pos4], [quad.pos4, quad.pos1]
    ];

    for (const [p1, p2] of edges) {
        if (isLineIntersectsRect(p1, p2, rectMinX, rectMinY, rectMaxX, rectMaxY)) {
            return true;
        }
    }

    return false;
}

function isPointInPolygon(point, polygon) {
    let x = point.x, y = point.y;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        let xi = polygon[i].x, yi = polygon[i].y;
        let xj = polygon[j].x, yj = polygon[j].y;
        let intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
        if (intersect) inside = !inside;
    }
    return inside;
}

function doLineSegmentsIntersect(p1, p2, p3, p4) {
    const ccw = (A, B, C) => (C.y - A.y) * (B.x - A.x) > (B.y - A.y) * (C.x - A.x);
    return (ccw(p1, p3, p4) !== ccw(p2, p3, p4)) && (ccw(p1, p2, p3) !== ccw(p1, p2, p4));
}

function isLineIntersectingPolygon(lineStart, lineEnd, polygon) {
    if (isPointInPolygon(lineStart, polygon) || isPointInPolygon(lineEnd, polygon)) return true;
    for (let i = 0; i < polygon.length; i++) {
        let next = (i + 1) % polygon.length;
        if (doLineSegmentsIntersect(lineStart, lineEnd, polygon[i], polygon[next])) return true;
    }
    return false;
}

function isQuadIntersectingPolygon(quad, polygon) {
    const points = [quad.pos1, quad.pos2, quad.pos3, quad.pos4];
    for (let p of points) {
        if (isPointInPolygon(p, polygon)) return true;
    }
    const edges = [[points[0], points[1]], [points[1], points[2]], [points[2], points[3]], [points[3], points[0]]];
    for (let edge of edges) {
        if (isLineIntersectingPolygon(edge[0], edge[1], polygon)) return true;
    }
    if (polygon.length > 0 && isPointInQuad(polygon[0], quad)) return true;
    return false;
}

let _wtTextHitCanvas = null;

function _isPointInScaledPolygons(x, y, polygons, coordScale) {
    let inside = false;
    for (let p = 0; p < polygons.length; p++) {
        const path = polygons[p];
        if (!path || path.length < 3) continue;
        for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
            const xi = (path[i].x !== undefined ? path[i].x : path[i].X) / coordScale;
            const yi = (path[i].y !== undefined ? path[i].y : path[i].Y) / coordScale;
            const xj = (path[j].x !== undefined ? path[j].x : path[j].X) / coordScale;
            const yj = (path[j].y !== undefined ? path[j].y : path[j].Y) / coordScale;
            if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) {
                inside = !inside;
            }
        }
    }
    return inside;
}

function isPolygonsTouchingText(obj, polygons, sightMinX, sightMinY, sightMaxX, sightMaxY, coordScale = 1, fillRule = 'nonzero', isAxisRect = false) {
    if (!obj || obj.type !== 'text' || !polygons || polygons.length === 0) return false;

    const tb = getTextBoundingBox(obj);
    const fontSizeSight = tb.fontSizeSight || ((typeof obj.size === 'number' && obj.size > 0 ? obj.size : 10) * WT_TEXT_SIZE_SCALE);

    if (obj.text === '\u2577' || obj.text === '\u2512') {
        const fs = fontSizeSight;
        const alignVal = obj.align || 0;
        const xAnchor = obj.pos.x + WT_TEXT_X_OFFSET_EM * fs;
        const wSight = measureWTLineEm(obj.text).totalEmWidth * fs;
        const x0 = alignVal === 1 ? xAnchor : (alignVal === -1 ? xAnchor - wSight : xAnchor - wSight * 0.5);
        const baselineY = obj.pos.y + WT_TEXT_BASELINE_OFFSET * fs;
        const cx = x0 + 0.49885 * fs;
        const cy = baselineY - 0.35550 * fs;
        const r = WT_SYMBOL_CIRCLE_RADIUS_EM * fs;
        if (cx + r < sightMinX || cx - r > sightMaxX || cy + r < sightMinY || cy - r > sightMaxY) return false;
        if (_isPointInScaledPolygons(cx, cy, polygons, coordScale)) return true;
        const rSq = r * r;
        for (let p = 0; p < polygons.length; p++) {
            const path = polygons[p];
            if (!path || path.length < 3) continue;
            for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
                const ax = (path[j].x !== undefined ? path[j].x : path[j].X) / coordScale;
                const ay = (path[j].y !== undefined ? path[j].y : path[j].Y) / coordScale;
                const bx = (path[i].x !== undefined ? path[i].x : path[i].X) / coordScale;
                const by = (path[i].y !== undefined ? path[i].y : path[i].Y) / coordScale;
                const dx = bx - ax, dy = by - ay;
                const lenSq = dx * dx + dy * dy;
                let t = lenSq > 0 ? ((cx - ax) * dx + (cy - ay) * dy) / lenSq : 0;
                if (t < 0) t = 0; else if (t > 1) t = 1;
                const px = ax + t * dx - cx, py = ay + t * dy - cy;
                if (px * px + py * py <= rSq) return true;
            }
        }
        return false;
    }

    if (obj.text === '\u252A' && polygons.length === 1) {
        const fs = fontSizeSight;
        const alignVal = obj.align || 0;
        const xAnchor = obj.pos.x + WT_TEXT_X_OFFSET_EM * fs;
        const wSight = measureWTLineEm(obj.text).totalEmWidth * fs;
        const x0 = alignVal === 1 ? xAnchor : (alignVal === -1 ? xAnchor - wSight : xAnchor - wSight * 0.5);
        const baselineY = obj.pos.y + WT_TEXT_BASELINE_OFFSET * fs;
        const bMinX = x0 + 0.09033 * fs, bMaxX = bMinX + 0.72363 * fs;
        const bMinY = baselineY - 0.48242 * fs, bMaxY = bMinY + 0.23291 * fs;
        if (bMaxX < sightMinX || bMinX > sightMaxX || bMaxY < sightMinY || bMinY > sightMaxY) return false;
        if (isAxisRect) return true;
        const ptsSight = coordScale === 1 && polygons[0][0].x !== undefined
            ? polygons[0]
            : polygons[0].map(pt => ({
                x: (pt.x !== undefined ? pt.x : pt.X) / coordScale,
                y: (pt.y !== undefined ? pt.y : pt.Y) / coordScale
            }));
        return isQuadIntersectingPolygon({
            pos1: { x: bMinX, y: bMinY },
            pos2: { x: bMaxX, y: bMinY },
            pos3: { x: bMaxX, y: bMaxY },
            pos4: { x: bMinX, y: bMaxY }
        }, ptsSight);
    }

    const pad = fontSizeSight * 0.45;
    const ix0 = Math.max(tb.minX - pad, sightMinX);
    const iy0 = Math.max(tb.minY - pad, sightMinY);
    const ix1 = Math.min(tb.maxX + pad, sightMaxX);
    const iy1 = Math.min(tb.maxY + pad, sightMaxY);
    if (ix1 <= ix0 || iy1 <= iy0) return false;

    if (isAxisRect && sightMinX <= tb.minX && sightMaxX >= tb.maxX && sightMinY <= tb.minY && sightMaxY >= tb.maxY) {
        if (String(obj.text || '').trim().length > 0) return true;
    }

    const spanW = ix1 - ix0;
    const spanH = iy1 - iy0;
    const maxDim = 224;
    const desiredScale = maxDim / Math.max(spanW, spanH, 1e-6);
    const bw = Math.max(4, Math.min(maxDim, Math.ceil(spanW * desiredScale)));
    const bh = Math.max(4, Math.min(maxDim, Math.ceil(spanH * desiredScale)));

    if (!_wtTextHitCanvas) _wtTextHitCanvas = document.createElement('canvas');
    if (_wtTextHitCanvas.width !== bw) _wtTextHitCanvas.width = bw;
    if (_wtTextHitCanvas.height !== bh) _wtTextHitCanvas.height = bh;
    const hitCtx = _wtTextHitCanvas.getContext('2d', { willReadFrequently: true });
    if (!hitCtx) return false;

    hitCtx.globalCompositeOperation = 'source-over';
    hitCtx.clearRect(0, 0, bw, bh);
    hitCtx.fillStyle = '#ffffff';
    hitCtx.beginPath();
    for (let p = 0; p < polygons.length; p++) {
        const path = polygons[p];
        if (!path || path.length < 3) continue;
        const x0 = (path[0].x !== undefined ? path[0].x : path[0].X) / coordScale;
        const y0 = (path[0].y !== undefined ? path[0].y : path[0].Y) / coordScale;
        hitCtx.moveTo((x0 - ix0) * desiredScale, (y0 - iy0) * desiredScale);
        for (let k = 1; k < path.length; k++) {
            const xk = (path[k].x !== undefined ? path[k].x : path[k].X) / coordScale;
            const yk = (path[k].y !== undefined ? path[k].y : path[k].Y) / coordScale;
            hitCtx.lineTo((xk - ix0) * desiredScale, (yk - iy0) * desiredScale);
        }
        hitCtx.closePath();
    }
    hitCtx.fill(fillRule);

    const renderScale = Math.min(desiredScale, 400 / Math.max(1e-6, fontSizeSight));
    const ctxZoom = desiredScale / renderScale;

    hitCtx.save();
    hitCtx.globalCompositeOperation = 'source-in';
    hitCtx.translate(-ix0 * desiredScale, -iy0 * desiredScale);
    hitCtx.scale(ctxZoom, ctxZoom);
    drawWTTextOnContext(
        hitCtx,
        obj.text,
        obj.size,
        obj.align || 0,
        { x: obj.pos.x * renderScale, y: obj.pos.y * renderScale },
        renderScale,
        '#ffffff'
    );
    hitCtx.restore();

    const hitData = hitCtx.getImageData(0, 0, bw, bh).data;
    for (let i = 3; i < hitData.length; i += 4) {
        if (hitData[i] > 16) return true;
    }
    return false;
}

function updateSelectionFromLasso() {
    if (lassoPoints.length < 3) return;

    let lassoMinX = Infinity, lassoMinY = Infinity, lassoMaxX = -Infinity, lassoMaxY = -Infinity;
    for (let i = 0; i < lassoPoints.length; i++) {
        const pt = lassoPoints[i];
        if (pt.x < lassoMinX) lassoMinX = pt.x;
        if (pt.y < lassoMinY) lassoMinY = pt.y;
        if (pt.x > lassoMaxX) lassoMaxX = pt.x;
        if (pt.y > lassoMaxY) lassoMaxY = pt.y;
    }
    const lassoPolys = [lassoPoints];

    selectedObjectsSet.clear();

    for (const [id, obj] of objects) {
        const layerId = obj.layer || 1;
        if (typeof isLayerVisible === 'function' && !isLayerVisible(layerId)) {
            obj.selected = false;
            continue;
        }
        if (typeof isLayerLocked === 'function' && isLayerLocked(layerId)) {
            obj.selected = false;
            continue;
        }

        let intersects = false;

        if (obj.type === "line" && (selectionFilterMode === 'all' || selectionFilterMode === 'lines')) {
            intersects = isLineIntersectingPolygon(obj.start, obj.end, lassoPoints);
        } else if (obj.type === "quad" && (selectionFilterMode === 'all' || selectionFilterMode === 'quads')) {
            intersects = isQuadIntersectingPolygon(obj, lassoPoints);
        } else if (obj.type === "text" && (selectionFilterMode === 'all' || selectionFilterMode === 'text')) {
            intersects = isPolygonsTouchingText(obj, lassoPolys, lassoMinX, lassoMinY, lassoMaxX, lassoMaxY, 1, 'evenodd', false);
        }

        if (intersects) {
            selectedObjectsSet.add(id);
            obj.selected = true;
        } else {
            obj.selected = false;
        }
    }
    updateSelectionInfo();
    if (!isSelecting && typeof refreshObjectsList === 'function') refreshObjectsList();
}

function updateSelectionFromRect() {
    if (!selectionRect) return;

    const minX = Math.min(selectionRect.startX, selectionRect.endX);
    const maxX = Math.max(selectionRect.startX, selectionRect.endX);
    const minY = Math.min(selectionRect.startY, selectionRect.endY);
    const maxY = Math.max(selectionRect.startY, selectionRect.endY);
    const rectPolys = [[
        { x: minX, y: minY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
        { x: minX, y: maxY }
    ]];

    selectedObjectsSet.clear();

    for (const [id, obj] of objects) {
        const layerId = obj.layer || 1;
        if (typeof isLayerVisible === 'function' && !isLayerVisible(layerId)) {
            obj.selected = false;
            continue;
        }
        if (typeof isLayerLocked === 'function' && isLayerLocked(layerId)) {
            obj.selected = false;
            continue;
        }

        let intersects = false;

        if (obj.type === "line" && (selectionFilterMode === 'all' || selectionFilterMode === 'lines')) {
            intersects = isLineIntersectsRect(obj.start, obj.end, minX, minY, maxX, maxY);
        } else if (obj.type === "quad" && (selectionFilterMode === 'all' || selectionFilterMode === 'quads')) {
            intersects = isQuadIntersectsRect(obj, minX, minY, maxX, maxY);
        } else if (obj.type === "text" && (selectionFilterMode === 'all' || selectionFilterMode === 'text')) {
            intersects = isPolygonsTouchingText(obj, rectPolys, minX, minY, maxX, maxY, 1, 'nonzero', true);
        }

        if (intersects) {
            selectedObjectsSet.add(id);
            obj.selected = true;
        } else {
            obj.selected = false;
        }
    }

    updateSelectionInfo();
    if (!isSelecting && typeof refreshObjectsList === 'function') refreshObjectsList();
    if (typeof invalidateStaticSceneCache === 'function') invalidateStaticSceneCache();
}

let selectionFilterMode = 'all';

function setSelectionMode(mode) {
    selectionFilterMode = mode;

    const btnAll = document.getElementById('selModeAll');
    const btnLines = document.getElementById('selModeLines');
    const btnQuads = document.getElementById('selModeQuads');
    const btnText = document.getElementById('selModeText');

    const buttons = [btnAll, btnLines, btnQuads].filter(Boolean);
    if (btnText) buttons.push(btnText);

    buttons.forEach(btn => {
        btn.style.background = 'transparent';
        btn.style.color = 'inherit';
        btn.style.border = '1px solid var(--border-col)';

        btn.onmouseover = () => {
            if (selectionFilterMode !== btn.id.replace('selMode', '').toLowerCase()) {
                btn.style.background = 'rgba(128, 128, 128, 0.3)';
            }
        };
        btn.onmouseout = () => {
            if (selectionFilterMode !== btn.id.replace('selMode', '').toLowerCase()) {
                btn.style.background = 'transparent';
            }
        };
    });

    let activeBtn;
    if (mode === 'all') activeBtn = btnAll;
    else if (mode === 'lines') activeBtn = btnLines;
    else if (mode === 'quads') activeBtn = btnQuads;
    else if (mode === 'text') activeBtn = btnText;

    if (activeBtn) {
        activeBtn.style.background = 'var(--input-bg)';
        activeBtn.style.color = 'var(--text-white)';
        activeBtn.onmouseover = null;
        activeBtn.onmouseout = null;
    }

    updateSelectionFromRect();
}
setSelectionMode('all');

function setSelectionShape(shape) {
    selectionShapeMode = shape;

    const btnRect = document.getElementById('selShapeRect');
    const btnLasso = document.getElementById('selShapeLasso');

    [btnRect, btnLasso].forEach(btn => {
        if (!btn) return;
        btn.style.background = 'transparent';
        btn.style.color = 'inherit';
        btn.style.border = '1px solid var(--border-col)';
    });

    let activeBtn = shape === 'rect' ? btnRect : btnLasso;
    if (activeBtn) {
        activeBtn.style.background = 'var(--input-bg)';
        activeBtn.style.color = 'var(--text-white)';
    }

    clearSelection();
    updateSelectionInfo();
}
setSelectionShape('rect');

function clearSelection() {
    for (const [id, obj] of objects) {
        obj.selected = false;
    }

    selectedObjectsSet.clear();
    selectionRect = null;
    lassoPoints = [];
    isSelecting = false;

    if (typeof transformState !== 'undefined') {
        transformState.box = null;
        transformState.active = false;
        transformState.action = null;
        transformState.selectedIdsHash = "";
    }

    if (selectedId !== null) {
        selectedId = null;
        showInfo(null);
    }
    updateSelectionInfo();
    if (typeof refreshObjectsList === 'function') refreshObjectsList();
    invalidateStaticSceneCache();
}

function selectObjectsByIds(ids) {
    if (selectedId !== null && objects.has(selectedId)) {
        objects.get(selectedId).selected = false;
    }
    selectedId = null;

    for (const [id, obj] of objects) {
        obj.selected = false;
    }

    selectedObjectsSet.clear();
    selectionRect = null;
    lassoPoints = [];
    isSelecting = false;

    const uniqueIds = Array.from(new Set(ids)).filter(id => {
        if (!objects.has(id)) return false;
        const obj = objects.get(id);
        const layerId = obj.layer || 1;
        if (typeof isLayerVisible === 'function' && !isLayerVisible(layerId)) return false;
        if (typeof isLayerLocked === 'function' && isLayerLocked(layerId)) return false;
        return true;
    });

    if (uniqueIds.length === 1) {
        refreshObjectsList();
        showInfo(uniqueIds[0]);
        return;
    }

    for (const id of uniqueIds) {
        const obj = objects.get(id);
        obj.selected = true;
        selectedObjectsSet.add(id);
    }

    if (typeof updateTransformBoxFromSelection === 'function') {
        updateTransformBoxFromSelection();
    }

    updateSelectionInfo();
    refreshObjectsList();
    invalidateStaticSceneCache();
}

function updateSelectionInfo() {
    const count = selectedObjectsSet.size;
    const infoMenu = el("infoMenu");
    const title = el("selObjectTitle");
    const table = el("infoTable");
    const deleteBtn = el("infoDeleteButton");

    if (count > 0) {
        show(infoMenu);
        title.textContent = `${lang.selectedObjectsCount}: ${count}`;
        table.innerHTML = `
            <tr>
                <td colspan="2" style="text-align: center; padding: 4px;">
                    <span style="font-size: 11px; color: #777777;">${lang.selectedObjectsHint}</span>
                </td>
            </tr>
        `;
        show(deleteBtn);
        deleteBtn.textContent = `${lang.deleteAllButton} ${count}`;
        deleteBtn.onclick = () => {
            deleteSelectedObjects();
        };
    } else if (selectedId !== null) {
        const obj = objects.get(selectedId);
        if (obj) {
            showInfo(selectedId);
        } else {
            hide(infoMenu);
            title.innerHTML = lang.selObjectTitle;
            table.innerHTML = "";
            hide(deleteBtn);
        }
    } else {
        hide(infoMenu);
        title.innerHTML = lang.selObjectTitle;
        table.innerHTML = "";
        hide(deleteBtn);
    }
}


function deleteSelectedObjects() {
    const idsToDelete = Array.from(selectedObjectsSet);

    if (idsToDelete.length === 0) return;

    let deletedObjects = [];
    let hadLocked = false;

    for (const id of idsToDelete) {
        const obj = objects.get(id);
        if (obj) {
            const layerId = obj.layer || 1;
            if (typeof isLayerLocked === 'function' && isLayerLocked(layerId)) {
                hadLocked = true;
                continue;
            }
            deletedObjects.push({ id: id, object: obj });
        }
    }

    if (deletedObjects.length > 0) {
        if (typeof captureDeleteAnchors === 'function') captureDeleteAnchors(deletedObjects, objects);
        for (let i = 0; i < deletedObjects.length; i++) {
            objects.delete(deletedObjects[i].id);
        }
        pushEvent("delete_multiple", deletedObjects);
    }
    if (hadLocked && typeof notifyLayerLocked === 'function') {
        notifyLayerLocked();
    }

    selectedObjectsSet.clear();
    selectionRect = null;
    selectedId = null;

    refreshObjectsList();
    updateSelectionInfo();
    showInfo(null);
}

function deleteCurrentSelection() {
    if (selectedObjectsSet.size > 0) {
        deleteSelectedObjects();
        return;
    }

    if (selectedId !== null) {
        const obj = objects.get(selectedId);
        if (obj) {
            const layerId = obj.layer || 1;
            if (typeof isLayerLocked === 'function' && isLayerLocked(layerId)) {
                if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
                return;
            }
            const delItem = { id: selectedId, object: obj };
            if (typeof captureDeleteAnchors === 'function') captureDeleteAnchors([delItem], objects);
            pushEvent("delete", delItem);
            deleteObject(selectedId);
            refreshObjectsList();
        }
    }
}

function distanceToLine(point, lineStart, lineEnd) {
    const dx = lineEnd.x - lineStart.x;
    const dy = lineEnd.y - lineStart.y;
    const lengthSq = dx * dx + dy * dy;

    if (lengthSq === 0) {
        return Math.sqrt((point.x - lineStart.x) ** 2 + (point.y - lineStart.y) ** 2);
    }

    let t = ((point.x - lineStart.x) * dx + (point.y - lineStart.y) * dy) / lengthSq;
    t = Math.max(0, Math.min(1, t));

    const projX = lineStart.x + t * dx;
    const projY = lineStart.y + t * dy;

    return Math.sqrt((point.x - projX) ** 2 + (point.y - projY) ** 2);
}

function isPointInQuad(point, quad) {
    const corners = [quad.pos1, quad.pos2, quad.pos3, quad.pos4];
    let inside = false;

    for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
        const xi = corners[i].x, yi = corners[i].y;
        const xj = corners[j].x, yj = corners[j].y;

        const intersect = ((yi > point.y) !== (yj > point.y)) &&
            (point.x < (xj - xi) * (point.y - yi) / (yj - yi) + xi);

        if (intersect) inside = !inside;
    }

    return inside;
}

function getObjectMoveData(obj) {
    if (obj.type === "line") {
        return {
            type: "line",
            start: { x: obj.start.x, y: obj.start.y },
            end: { x: obj.end.x, y: obj.end.y }
        };
    } else if (obj.type === "quad") {
        return {
            type: "quad",
            pos1: { x: obj.pos1.x, y: obj.pos1.y },
            pos2: { x: obj.pos2.x, y: obj.pos2.y },
            pos3: { x: obj.pos3.x, y: obj.pos3.y },
            pos4: { x: obj.pos4.x, y: obj.pos4.y }
        };
    } else if (obj.type === "text") {
        return {
            type: "text",
            pos: { x: obj.pos.x, y: obj.pos.y },
            size: obj.size
        };
    }
    return null;
}

function moveObject(obj, delta) {
    if (obj.type === "line") {
        obj.start.x = rnd(obj.start.x + delta.x);
        obj.start.y = rnd(obj.start.y + delta.y);
        obj.end.x = rnd(obj.end.x + delta.x);
        obj.end.y = rnd(obj.end.y + delta.y);
    } else if (obj.type === "quad") {
        obj.pos1.x = rnd(obj.pos1.x + delta.x);
        obj.pos1.y = rnd(obj.pos1.y + delta.y);
        obj.pos2.x = rnd(obj.pos2.x + delta.x);
        obj.pos2.y = rnd(obj.pos2.y + delta.y);
        obj.pos3.x = rnd(obj.pos3.x + delta.x);
        obj.pos3.y = rnd(obj.pos3.y + delta.y);
        obj.pos4.x = rnd(obj.pos4.x + delta.x);
        obj.pos4.y = rnd(obj.pos4.y + delta.y);
    } else if (obj.type === "text") {
        obj.pos.x = rnd(obj.pos.x + delta.x);
        obj.pos.y = rnd(obj.pos.y + delta.y);
    }
}

function toggleDrawingAnimation() {
    const btn = document.getElementById("playAnimationBtn");

    if (isAnimatingDrawing) {
        stopDrawingAnimation();
        return;
    }

    if (objects.size === 0) return;

    unselectAnyObjects();

    isAnimatingDrawing = true;
    animatedObjectsList = Array.from(objects.values());
    animationProgress = 0;

    animationSpeed = animationSpeedMultiplier;

    if (btn) {
        btn.innerHTML = lang.stopAnimationBtn;
        btn.style.background = "#eb3b3b";
    }
}

function stopDrawingAnimation() {
    isAnimatingDrawing = false;
    animatedObjectsList = [];
    const btn = document.getElementById("playAnimationBtn");
    if (btn) {
        btn.innerHTML = lang.playAnimationBtn;
        btn.style.background = "var(--input-bg)";
    }
}

// Canvas interaction

let canvasHover = false;

canvas.onpointerover = (e) => {
    canvasHover = true;
};

canvas.onpointerleave = (e) => {
    canvasHover = false;
    isHatchDragging = false;
    isFillDragging = false;
    if (typeof isDrawingHatchBrush !== 'undefined') isDrawingHatchBrush = false;
    if (typeof hatchBrushPoints !== 'undefined') hatchBrushPoints = [];
    if (typeof previewHatchBrushLines !== 'undefined') previewHatchBrushLines = [];
    if (tool !== "hatch" && tool !== "fill") {
        clearDrawing();
    }
};

canvas.oncontextmenu = (e) => {
    e.preventDefault();
};

// Canvas interaction variables declared above render()

let arrowPulling = false;
let posPulled = null;

let activeTouches = new Map();
let longPressTimeout = null;
let isTouchGesturing = false;
let initialPinchDist = 0;
let initialPinchAngle = undefined;
let initialVisualRotation = 0;
let lastPinchCenter = null;
let lastTouchZoom = 1;

canvas.onpointerdown = (e) => {

    if (window.isAnimatingDrawing && e.button !== 2) return;

    lastMousePosCanvas = getMousePos(e.offsetX, e.offsetY);

    if (e.pointerType === 'touch') {
        activeTouches.set(e.pointerId, {
            startX: e.clientX, startY: e.clientY,
            offsetX: e.offsetX, offsetY: e.offsetY,
            clientX: e.clientX, clientY: e.clientY
        });

        if (activeTouches.size === 1) {
            isTouchGesturing = false;
            longPressTimeout = setTimeout(() => {
                if (!isTouchGesturing) {
                    const mousePos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));

                    const prevSelectedId = typeof selectedId !== 'undefined' ? selectedId : null;
                    const wasInMultiSelect = typeof selectedObjectsSet !== 'undefined' && prevSelectedId !== null ? selectedObjectsSet.has(prevSelectedId) : false;

                    clearSelection();
                    selectNearest(mousePos);

                    if (selectedId !== null) {
                        if (prevSelectedId === selectedId || wasInMultiSelect) {
                            clearSelection();
                            showInfo(null);
                        }

                        if (navigator.vibrate) navigator.vibrate(50);
                    } else {
                        showInfo(null);
                    }

                    updateSelectionInfo();
                    refreshObjectsList();

                    isTouchGesturing = true;
                }
            }, 500);
        } else if (activeTouches.size === 2) {
            isTouchGesturing = true;
            clearTimeout(longPressTimeout);

            if (tool === "hatch" && typeof hatchPoints !== 'undefined' && lastAddedHatchPointTime) {
                if (Date.now() - lastAddedHatchPointTime < 300) {
                    if (lastHatchAction === 'add') {
                        hatchPoints.pop();
                    } else if (lastHatchAction === 'remove') {
                        hatchPoints.splice(lastHatchRemovedIndex, 0, lastHatchRemovedPoint);
                    } else if (lastHatchAction === 'start') {
                        if (typeof cancelHatch === 'function') cancelHatch();
                    }
                    if (isDrawingHatch && typeof updateHatchPreview === 'function') updateHatchPreview();
                }
            }

            if (tool === "fill" && typeof fillPoints !== 'undefined' && lastAddedFillPointTime) {
                if (Date.now() - lastAddedFillPointTime < 300) {
                    if (lastFillAction === 'add') {
                        fillPoints.pop();
                    } else if (lastFillAction === 'remove') {
                        fillPoints.splice(lastFillRemovedIndex, 0, lastFillRemovedPoint);
                    } else if (lastFillAction === 'start') {
                        if (typeof cancelFill === 'function') cancelFill();
                    }
                    if (isDrawingFill && typeof updateFillPreview === 'function') updateFillPreview();
                }
            }

            if (drawing && typeof clearDrawing === 'function') clearDrawing();
            if (typeof cancelRefEditStroke === 'function') cancelRefEditStroke();
            if (typeof isHatchDragging !== 'undefined') isHatchDragging = false;
            if (typeof isFillDragging !== 'undefined') isFillDragging = false;
            if (typeof hatchVertexDragIndex !== 'undefined') hatchVertexDragIndex = -1;
            if (typeof hatchVertexDragMoved !== 'undefined') hatchVertexDragMoved = false;
            if (typeof hatchVertexDragIsNew !== 'undefined') hatchVertexDragIsNew = false;
            if (typeof fillVertexDragIndex !== 'undefined') fillVertexDragIndex = -1;
            if (typeof fillVertexDragMoved !== 'undefined') fillVertexDragMoved = false;
            if (typeof fillVertexDragIsNew !== 'undefined') fillVertexDragIsNew = false;

            isPullingCenter = false;
            arrowPulling = false;
            isDraggingSelected = false;
            dragStartPos = null;

            const touches = Array.from(activeTouches.values());
            const dx = touches[0].clientX - touches[1].clientX;
            const dy = touches[0].clientY - touches[1].clientY;
            initialPinchDist = Math.sqrt(dx * dx + dy * dy);

            initialPinchAngle = Math.atan2(dy, dx);
            initialVisualRotation = globalVisualRotation;

            lastPinchCenter = getMousePos(
                (touches[0].offsetX + touches[1].offsetX) / 2,
                (touches[0].offsetY + touches[1].offsetY) / 2
            );
            lastTouchZoom = screenZoom;
            return;
        } else {
            return;
        }

        if (isTouchGesturing) return;
    }

    if (e.button === 2) {
        dragging = true;
        //console.log("drag start");
    }

    if (e.button === 1) {
        e.preventDefault();
        selectNearest(v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY)));
    }

    if (e.button === 0) {
        if (typeof isRefEditActive === 'function' && isRefEditActive()) {
            clearTimeout(longPressTimeout);
            const clickPos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
            if (typeof onRefEditPointerDown === 'function') onRefEditPointerDown(clickPos, e.pointerId);
            return;
        }
        if (typeof currentActiveTabId !== 'undefined' && currentActiveTabId === 'reference' && typeof isRefFreeMove !== 'undefined' && isRefFreeMove) {
            const clickCanvas = getMousePos(e.offsetX, e.offsetY);
            let clickPos = v2canvas2v2disposSight(clickCanvas);
            const box = typeof getRefTransformBox === 'function' ? getRefTransformBox() : null;

            if (box) {
                const handles = getTransformHandles(box);
                const hitRadius = 12 / screenZoom / getBaseScale();
                const dist = (p1, p2) => Math.sqrt((p1.x - p2.x) ** 2 + (p1.y - p2.y) ** 2);

                let hitHandle = handles.find(h => {
                    const radiusMod = h.id === 'rotate' ? 1.8 : 1.5;
                    return dist(clickPos, h.p) < hitRadius * radiusMod;
                });

                if (hitHandle) {
                    refTransformState.action = hitHandle.id;
                    refTransformState.startRef = JSON.parse(JSON.stringify(referenceArray[currentReference]));
                    refTransformState.startRef.obj = referenceArray[currentReference].obj;
                    refTransformState.startMouse = clickPos;
                    refTransformState.startAngle = Math.atan2(clickPos.y - box.cy, clickPos.x - box.cx);
                    return;
                } else {
                    const dx = clickPos.x - box.cx;
                    const dy = clickPos.y - box.cy;
                    const localX = dx * Math.cos(box.angle) + dy * Math.sin(box.angle);
                    const localY = -dx * Math.sin(box.angle) + dy * Math.cos(box.angle);

                    if (Math.abs(localX) < box.w / 2 && Math.abs(localY) < box.h / 2) {
                        refTransformState.action = 'move';
                        refTransformState.offsetX = dx;
                        refTransformState.offsetY = dy;
                        return;
                    }
                }
            }
        }
        mousePos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
        mousePosWindow = getMousePos(e.offsetX, e.offsetY);

        if (selectedId != null) {
            if (selectedObjectsSet.size === 0) {
                const selObj = objects.get(selectedId);
                if (selObj && selObj.type === 'text' && (typeof isLayerVisible !== 'function' || isLayerVisible(selObj.layer || 1))) {
                    const selBox = getWTBoxFromTextObj(selObj);
                    const hitHandle = findHitTransformHandle(getTransformHandles(selBox, false, true), mousePos);
                    if (hitHandle) {
                        if (typeof isLayerLocked === 'function' && isLayerLocked(selObj.layer || 1)) {
                            if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
                            return;
                        }
                        startSelectionTransform(hitHandle.id, selBox, mousePos, [selectedId]);
                        return;
                    }
                }
            }
            const arrowHitboxes = getArrowHitboxes();
            hoveredArrowHitbox = null;
            for (let i = 0; i < arrowHitboxes.length; i++) {
                const hitbox = arrowHitboxes[i];
                if (hitbox.type === 'rect') {
                    if (mousePosWindow.x > hitbox.x1 && mousePosWindow.y > hitbox.y1 &&
                        mousePosWindow.x < hitbox.x2 && mousePosWindow.y < hitbox.y2) {
                        hoveredArrowHitbox = i;
                    }
                } else if (hitbox.type === 'circle') {
                    const dist = Math.hypot(mousePosWindow.x - hitbox.x, mousePosWindow.y - hitbox.y);
                    if (dist <= hitbox.r) {
                        hoveredArrowHitbox = i;
                    }
                }
            }
        }

        if (selectedId != null && hoveredArrowHitbox != null) // Arrow pulling
        {
            const hSource = Math.floor(hoveredArrowHitbox / 3);
            const hAxis = hoveredArrowHitbox % 3;

            if (hAxis === 2) {
                isPullingCenter = true;
                centerPullSource = hSource;
                const object = objects.get(selectedId);
                centerPullStartData = getObjectMoveData(object);
            }
            else {
                arrowPulling = true;
                posPulled = hSource * 2 + hAxis;

                const object = objects.get(selectedId);
                let prevValue;

                switch (object.type) {
                    case "line":
                        switch (posPulled) {
                            case 0: prevValue = object.start.x; break;
                            case 1: prevValue = object.start.y; break;
                            case 2: prevValue = object.end.x; break;
                            case 3: prevValue = object.end.y; break;
                        }
                        break;
                    case "quad":
                        switch (posPulled) {
                            case 0: prevValue = object.pos1.x; break;
                            case 1: prevValue = object.pos1.y; break;
                            case 2: prevValue = object.pos2.x; break;
                            case 3: prevValue = object.pos2.y; break;
                            case 4: prevValue = object.pos3.x; break;
                            case 5: prevValue = object.pos3.y; break;
                            case 6: prevValue = object.pos4.x; break;
                            case 7: prevValue = object.pos4.y; break;
                        }
                        break;
                    case "text":
                        prevValue = posPulled === 0 ? object.pos.x : object.pos.y;
                        break;
                }
                pushEvent("move", { id: selectedId, posPulled: posPulled, prevValue: prevValue });
            }
        } else if (tool === "text") {
            const clickCanvas = getMousePos(e.offsetX, e.offsetY);
            let clickPos = v2canvas2v2disposSight(clickCanvas);
            const isWT = typeof isWTTextMode === 'function' && isWTTextMode();

            if (!textToolState.active) {
                textToolState.active = true;
                textToolState.rect.x = clickPos.x;
                textToolState.rect.y = clickPos.y;

                const fontSize = parseFloat(document.getElementById('textFontSize').value) || 4;

                textToolState.rect.w = fontSize * 0.05; // Ширина
                textToolState.rect.h = fontSize * 0.012; // Высота
                textToolState.manualHeight = 0;

                document.getElementById('textInputContent').focus();
                updateTextPreview();
            } else if (isWT) {
                const txt = document.getElementById('textInputContent')?.value || '';
                const sz = parseFloat(document.getElementById('textFontSize')?.value) || 10;
                const padded = getWTTextPaddedBox(getWTTextMetrics(txt, sz, 0, textToolState.rect));
                if (clickPos.x >= padded.minX && clickPos.x <= padded.maxX &&
                    clickPos.y >= padded.minY && clickPos.y <= padded.maxY) {
                    textToolState.action = 'move';
                    textToolState.offsetX = clickPos.x - textToolState.rect.x;
                    textToolState.offsetY = clickPos.y - textToolState.rect.y;
                } else {
                    textToolState.rect.x = clickPos.x;
                    textToolState.rect.y = clickPos.y;
                    document.getElementById('textInputContent').focus();
                    updateTextPreview();
                }
            } else {
                const hitRadius = 20 / screenZoom / getBaseScale();

                const dist = (p1, p2) => Math.sqrt((p1.x - p2.x) ** 2 + (p1.y - p2.y) ** 2);

                const tl = { x: textToolState.rect.x, y: textToolState.rect.y };
                const tr = { x: textToolState.rect.x + textToolState.rect.w, y: textToolState.rect.y };
                const bl = { x: textToolState.rect.x, y: textToolState.rect.y + textToolState.rect.h };
                const br = { x: textToolState.rect.x + textToolState.rect.w, y: textToolState.rect.y + textToolState.rect.h };

                if (dist(clickPos, br) < hitRadius) textToolState.action = 'resize_br';
                else if (dist(clickPos, tr) < hitRadius) textToolState.action = 'resize_tr';
                else if (dist(clickPos, bl) < hitRadius) textToolState.action = 'resize_bl';
                else if (dist(clickPos, tl) < hitRadius) textToolState.action = 'resize_tl';
                else if (clickPos.x > tl.x && clickPos.x < br.x && clickPos.y > tl.y && clickPos.y < br.y) {
                    textToolState.action = 'move';
                    textToolState.offsetX = clickPos.x - textToolState.rect.x;
                    textToolState.offsetY = clickPos.y - textToolState.rect.y;
                } else {
                    textToolState.rect.x = clickPos.x;
                    textToolState.rect.y = clickPos.y;
                    document.getElementById('textInputContent').focus();
                    updateTextPreview();
                }
            }
        } else if (tool === "shapes") {
            const clickCanvas = getMousePos(e.offsetX, e.offsetY);
            let clickPos = v2canvas2v2disposSight(clickCanvas);

            if (freeShapeState.active) {
                freeShapeState.points = [clickPos];
            } else if (!shapesToolState.active) {
                shapesToolState.active = true;
                shapesToolState.box.cx = clickPos.x;
                shapesToolState.box.cy = clickPos.y;
                shapesToolState.box.w = 0.1;
                shapesToolState.box.h = 0.1;
                shapesToolState.box.angle = 0;
                updateShapesPreview();
            } else {
                const handles = getShapesTransformHandles(shapesToolState.box);
                const hitRadius = 12 / screenZoom / getBaseScale();
                const dist = (p1, p2) => Math.sqrt((p1.x - p2.x) ** 2 + (p1.y - p2.y) ** 2);

                let hitHandle = handles.find(h => {
                    const radiusMod = h.id === 'rotate' ? 1.8 : 1.5;
                    return dist(clickPos, h.p) < hitRadius * radiusMod;
                });

                if (hitHandle) {
                    shapesToolState.action = hitHandle.id;
                    shapesToolState.startBox = JSON.parse(JSON.stringify(shapesToolState.box));
                    shapesToolState.startMouse = clickPos;
                    shapesToolState.startAngle = Math.atan2(clickPos.y - shapesToolState.box.cy, clickPos.x - shapesToolState.box.cx);
                } else if (Math.abs(clickPos.x - shapesToolState.box.cx) < shapesToolState.box.w / 2 &&
                    Math.abs(clickPos.y - shapesToolState.box.cy) < shapesToolState.box.h / 2) {
                    shapesToolState.action = 'move';
                    shapesToolState.offsetX = clickPos.x - shapesToolState.box.cx;
                    shapesToolState.offsetY = clickPos.y - shapesToolState.box.cy;
                } else {
                    shapesToolState.box.cx = clickPos.x;
                    shapesToolState.box.cy = clickPos.y;
                    updateShapesPreview();
                }
            }
        } else if (tool === "select") {
            const clickCanvas = getMousePos(e.offsetX, e.offsetY);
            const clickWorld = v2canvas2v2disposSight(clickCanvas);

            if (selectedObjectsSet.size > 0 && !selectionRect && transformState.box) {
                const handles = getTransformHandles(transformState.box, !isSelectionTextOnly(), selectedObjectsSet.size === 1 && isSelectionTextOnly());
                const hitHandle = findHitTransformHandle(handles, clickWorld);

                if (hitHandle) {
                    startSelectionTransform(hitHandle.id, transformState.box, clickWorld, selectedObjectsSet);
                    return;
                }
            }

            if (selectedObjectsSet.size > 0) {
                let clickedOnSelected = false;

                for (const id of selectedObjectsSet) {
                    const obj = objects.get(id);
                    if (obj) {
                        if (obj.type === "line") {
                            const dist = distanceToLine(clickWorld, obj.start, obj.end);
                            const hitRadius = ('ontouchstart' in window ? 35 : 15) / screenZoom / getBaseScale();
                            if (dist < hitRadius) {
                                clickedOnSelected = true;
                                break;
                            }
                        } else if (obj.type === "quad") {
                            if (isPointInQuad(clickWorld, obj)) {
                                clickedOnSelected = true;
                                break;
                            }
                        } else if (obj.type === "text") {
                            const tb = selectedObjectsSet.size === 1 ? getWTTextPaddedBox(getTextBoundingBox(obj)) : getTextBoundingBox(obj);
                            if (clickWorld.x >= tb.minX && clickWorld.x <= tb.maxX &&
                                clickWorld.y >= tb.minY && clickWorld.y <= tb.maxY) {
                                clickedOnSelected = true;
                                break;
                            }
                        }
                    }
                }

                if (clickedOnSelected) {
                    isDraggingSelected = true;
                    dragStartPos = clickWorld;

                    if (transformState.box) {
                        transformState.boxStartCx = transformState.box.cx;
                        transformState.boxStartCy = transformState.box.cy;
                    }

                    dragObjectsData = [];
                    for (const id of selectedObjectsSet) {
                        const obj = objects.get(id);
                        if (obj) {
                            dragObjectsData.push({
                                id: id,
                                object: obj,
                                startData: getObjectMoveData(obj)
                            });
                        }
                    }
                    return;
                }
            }

            isSelecting = true;
            if (selectionShapeMode === 'rect') {
                selectionRect = {
                    startX: clickWorld.x, startY: clickWorld.y,
                    endX: clickWorld.x, endY: clickWorld.y
                };
            } else {
                lassoPoints = [clickWorld];
            }

            for (const [id, obj] of objects) {
                obj.selected = false;
            }

            if (selectedId !== null) {
                selectedId = null;
                showInfo(null);
            }

            selectedObjectsSet.clear();
            updateSelectionInfo();
        }
        else {
            if (tool !== "view") {
                if (typeof isLayerLocked === 'function' && isLayerLocked(getActiveLayerId())) {
                    if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
                    return;
                }
            }
            let snapRad = (mobileSnappingActive && !snapping) ? 40 : Infinity;

            if (tool === "hatch") {
                if (typeof hatchBrushEnabled !== 'undefined' && hatchBrushEnabled) {
                    const clickCanvas = getMousePos(e.offsetX, e.offsetY);
                    let clickPos = v2canvas2v2disposSight(clickCanvas);
                    isDrawingHatchBrush = true;
                    hatchBrushPoints = [clickPos];
                    if (typeof updateHatchBrushPreview === 'function') updateHatchBrushPreview();
                } else {
                    const clickCanvas = getMousePos(e.offsetX, e.offsetY);
                    let clickPos = v2canvas2v2disposSight(clickCanvas);

                    if (typeof hatchInputMode !== 'undefined' && hatchInputMode === 'wand') {
                        executeMagicWand(clickPos);
                    } else {
                        const hitVertexIndex = (typeof hitTestHatchVertex === 'function') ? hitTestHatchVertex(clickPos) : -1;

                        if (hitVertexIndex !== -1) {
                            startHatchVertexDrag(hitVertexIndex);
                        } else {
                            const hitEdge = (typeof hitTestHatchEdge === 'function') ? hitTestHatchEdge(clickPos) : null;

                            if (hitEdge !== null) {
                                const insertedIndex = insertHatchPointAfter(hitEdge.afterIndex, hitEdge.pos);
                                startHatchVertexDrag(insertedIndex, true);
                            } else {
                                if (snapping || mobileSnappingActive) {
                                    const snapPos = snappingPos(clickPos, snapRad);
                                    if (snapPos != null) clickPos = snapPos;
                                }
                                if (!isDrawingHatch) startHatchDrawing(clickPos);
                                else addHatchPoint(clickPos, false);
                                isHatchDragging = true;
                            }
                        }
                    }
                }
            }
            else if (tool === "fill") {
                const clickCanvas = getMousePos(e.offsetX, e.offsetY);
                let clickPos = v2canvas2v2disposSight(clickCanvas);

                if (typeof fillInputMode !== 'undefined' && fillInputMode === 'wand') {
                    executeFillMagicWand(clickPos);
                } else {
                    const hitVertexIndex = hitTestFillVertex(clickPos);

                    if (hitVertexIndex !== -1) {
                        startFillVertexDrag(hitVertexIndex);
                    } else {
                        const hitEdge = hitTestFillEdge(clickPos);

                        if (hitEdge !== null) {
                            const insertedIndex = insertFillPointAfter(hitEdge.afterIndex, hitEdge.pos);
                            startFillVertexDrag(insertedIndex, true);
                        } else {
                            if (snapping || mobileSnappingActive) {
                                const snapPos = snappingPos(clickPos, snapRad);
                                if (snapPos != null) clickPos = snapPos;
                            }
                            if (!isDrawingFill) startFillDrawing(clickPos);
                            else addFillPoint(clickPos, false);
                            isFillDragging = true;
                        }
                    }
                }
            }
            else if (tool === "curve") {
                const clickCanvas = getMousePos(e.offsetX, e.offsetY);
                let clickPos = v2canvas2v2disposSight(clickCanvas);

                isDrawingCurve = true;
                curvePoints = [];

                if (snapping || mobileSnappingActive) {
                    const snapPos = snappingPos(clickPos, snapRad);
                    if (snapPos != null) {
                        curvePoints.push(snapPos);
                    }
                }
                curvePoints.push(clickPos);
            } else if (tool === "brush") {
                const clickCanvas = getMousePos(e.offsetX, e.offsetY);
                let clickPos = v2canvas2v2disposSight(clickCanvas);

                isDrawingBrush = true;
                brushPoints = [];

                if (typeof isBrushStraightLinesEnabled === 'function' && isBrushStraightLinesEnabled()) {
                    let startPoint = clickPos;
                    if (snapping || mobileSnappingActive) {
                        const snapPos = snappingPos(clickPos, snapRad);
                        if (snapPos != null) {
                            startPoint = snapPos;
                            brushStartSnapInfo = snapPos.snapInfo || null;
                        }
                    }
                    brushPoints.push(startPoint);
                } else {
                    if (snapping || mobileSnappingActive) {
                        const snapPos = snappingPos(clickPos, snapRad);
                        if (snapPos) {
                            brushPoints.push({ x: snapPos.x, y: snapPos.y });
                            brushStartSnapInfo = snapPos.snapInfo || null;
                        }
                        if (snapPos != null) {
                            brushPoints.push(snapPos);
                        }
                    }
                    brushPoints.push(clickPos);
                }
            } else if (tool === "eraser") {
                const clickCanvas = getMousePos(e.offsetX, e.offsetY);
                let clickPos = v2canvas2v2disposSight(clickCanvas);
                isDrawingEraser = true;
                eraserPoints = [clickPos];
            }
            else {
                if (!(snapping || mobileSnappingActive))
                    startDrawing(mousePos);
                else {
                    const snapPos = snappingPos(mousePos, snapRad);
                    if (snapPos != null)
                        startDrawing(snapPos);
                    else
                        startDrawing(mousePos);
                }
            }
        }

        //const pixelPos = v2canvas2v2pixel(pos);
        //const sightPos = v2pixel2v2sight(pixelPos);
        //const disposSightPos = v2sight2v2disposSight(sightPos);
        //console.log(pos);
        //console.log(pixelPos);
        //console.log(sightPos);
        //console.log(disposSightPos);
        //console.log("drawing start");
    }
};

// let canvasDragSensitivity = 2;
// let canvasPullSensitivity = 1.5;

canvas.onpointermove = (e) => {
    if (e.pointerType === 'touch') {
        if (activeTouches.has(e.pointerId)) {
            const touchData = activeTouches.get(e.pointerId);
            touchData.offsetX = e.offsetX;
            touchData.offsetY = e.offsetY;
            touchData.clientX = e.clientX;
            touchData.clientY = e.clientY;

            if (activeTouches.size === 1 && !isTouchGesturing) {
                const dist = Math.hypot(e.clientX - touchData.startX, e.clientY - touchData.startY);
                if (dist > 10) clearTimeout(longPressTimeout);
            }
        }

        if (activeTouches.size === 2) {
            const touches = Array.from(activeTouches.values());
            const dx = touches[0].clientX - touches[1].clientX;
            const dy = touches[0].clientY - touches[1].clientY;
            const dist = Math.sqrt(dx * dx + dy * dy);

            if (initialPinchAngle !== undefined) {
                const currentAngle = Math.atan2(dy, dx);
                let angleDiff = currentAngle - initialPinchAngle;
                let degDiff = angleDiff * 180 / Math.PI;

                if (degDiff > 180) degDiff -= 360;
                if (degDiff < -180) degDiff += 360;

                const rotationSensitivity = 0.8;
                globalVisualRotation = initialVisualRotation + (degDiff * rotationSensitivity);
                const visualInput = document.getElementById("visualRotationInput");
                if (visualInput) visualInput.value = Math.round(globalVisualRotation);
            }

            const centerOffsetX = (touches[0].offsetX + touches[1].offsetX) / 2;
            const centerOffsetY = (touches[0].offsetY + touches[1].offsetY) / 2;
            const currentCenter = getMousePos(centerOffsetX, centerOffsetY);

            if (initialPinchDist > 0) {
                const zoomFactor = dist / initialPinchDist;
                screenZoom = Math.max(0.1, lastTouchZoom * zoomFactor);
                markZoomActivity();
            }

            if (lastPinchCenter) {
                const exactMovement = {
                    x: currentCenter.x - lastPinchCenter.x,
                    y: currentCenter.y - lastPinchCenter.y
                };
                const sightMovement = v2pixel2v2sight(exactMovement);
                screenPos = v2add(screenPos, v2inv(sightMovement));
            }

            lastPinchCenter = currentCenter;
            lastMousePosCanvas = currentCenter;
            return;
        }

        if (isTouchGesturing) return;
    }

    const currentMousePosCanvas = getMousePos(e.offsetX, e.offsetY);

    const exactMovement = {
        x: currentMousePosCanvas.x - lastMousePosCanvas.x,
        y: currentMousePosCanvas.y - lastMousePosCanvas.y
    };

    lastMousePosCanvas = currentMousePosCanvas;

    mousePos = v2canvas2v2disposSight(currentMousePosCanvas);
    mousePosWindow = currentMousePosCanvas;

    if (typeof isRefEditActive === 'function' && isRefEditActive()) {
        if (!dragging && typeof isRefEditStrokeActive === 'function' && isRefEditStrokeActive()) {
            if (e.pointerType !== 'touch' && (e.buttons & 1) === 0) {
                if (typeof onRefEditPointerUp === 'function') onRefEditPointerUp();
            } else {
                if (typeof onRefEditPointerMove === 'function') onRefEditPointerMove(mousePos);
                return;
            }
        }
    }

    if (typeof currentActiveTabId !== 'undefined' && currentActiveTabId === 'reference' && typeof isRefFreeMove !== 'undefined' && isRefFreeMove && typeof refTransformState !== 'undefined' && refTransformState.action) {
        const ref = referenceArray[currentReference];

        if (refTransformState.action === 'move') {
            ref.x = mousePos.x - refTransformState.offsetX;
            ref.y = mousePos.y - refTransformState.offsetY;
        } else {
            const initialRef = refTransformState.startRef;
            if (!initialRef || !initialRef.obj) return;

            const aspectRatio = initialRef.obj.width / initialRef.obj.height;
            const initialBox = {
                cx: initialRef.x, cy: initialRef.y,
                w: initialRef.size * aspectRatio, h: initialRef.size,
                angle: initialRef.rotation * Math.PI / 180
            };

            if (refTransformState.action === 'rotate') {
                const currentAngle = Math.atan2(mousePos.y - initialBox.cy, mousePos.x - initialBox.cx);
                let deltaAngle = currentAngle - refTransformState.startAngle;
                if (e.shiftKey) {
                    const step = Math.PI / 12;
                    deltaAngle = Math.round(deltaAngle / step) * step;
                }
                ref.rotation = initialRef.rotation + (deltaAngle * 180 / Math.PI);
            } else {
                const dx = mousePos.x - initialBox.cx, dy = mousePos.y - initialBox.cy;
                const localX = dx * Math.cos(initialBox.angle) + dy * Math.sin(initialBox.angle);
                const localY = -dx * Math.sin(initialBox.angle) + dy * Math.cos(initialBox.angle);

                const dir = refTransformState.action.split('_')[1] || '';
                const isLeft = dir.includes('l'), isRight = dir.includes('r');
                const isTop = dir.includes('t'), isBottom = dir.includes('b');
                const isCorner = ['tl', 'tr', 'bl', 'br'].includes(dir);

                const signX = isRight ? 1 : (isLeft ? -1 : 0);
                const signY = isBottom ? 1 : (isTop ? -1 : 0);
                const isCenterScale = e.shiftKey && !isCorner;

                let originLocalX = signX === 1 ? -initialBox.w / 2 : (signX === -1 ? initialBox.w / 2 : 0);
                let originLocalY = signY === 1 ? -initialBox.h / 2 : (signY === -1 ? initialBox.h / 2 : 0);

                let newW = initialBox.w, newH = initialBox.h;

                if (isCenterScale) {
                    if (signX !== 0) newW = Math.max(0.01, localX * signX * 2);
                    if (signY !== 0) newH = Math.max(0.01, localY * signY * 2);
                } else {
                    if (signX !== 0) newW = Math.max(0.01, (localX - originLocalX) * signX);
                    if (signY !== 0) newH = Math.max(0.01, (localY - originLocalY) * signY);
                }

                let scaleFactor = 1;
                if (signX !== 0 && signY !== 0) {
                    scaleFactor = Math.max(newW / initialBox.w, newH / initialBox.h);
                } else if (signX !== 0) {
                    scaleFactor = newW / initialBox.w;
                } else if (signY !== 0) {
                    scaleFactor = newH / initialBox.h;
                }

                newW = initialBox.w * scaleFactor;
                newH = initialBox.h * scaleFactor;
                ref.size = newH;

                let newLocalCx = 0, newLocalCy = 0;
                if (isCenterScale) {
                    newLocalCx = 0;
                    newLocalCy = 0;
                } else {
                    newLocalCx = originLocalX + (signX !== 0 ? (newW / 2) * signX : 0);
                    newLocalCy = originLocalY + (signY !== 0 ? (newH / 2) * signY : 0);
                }

                ref.x = initialBox.cx + newLocalCx * Math.cos(initialBox.angle) - newLocalCy * Math.sin(initialBox.angle);
                ref.y = initialBox.cy + newLocalCx * Math.sin(initialBox.angle) + newLocalCy * Math.cos(initialBox.angle);
            }
        }

        if (typeof setReferenceMenu === 'function') setReferenceMenu();
        return;
    }

    if (tool === "curve" && isDrawingCurve) {
        let mousePos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));

        let lastPoint = curvePoints[curvePoints.length - 1];
        if (v2sqrmag(mousePos, lastPoint) > 0.00000005) {
            curvePoints.push(mousePos);
        }
    }
    if (tool === "hatch" && (typeof hatchBrushEnabled === 'undefined' || !hatchBrushEnabled)) {
        if (isDrawingHatch && hatchVertexDragIndex !== -1) {
            dragHatchVertex(mousePos);
        }
        if (isDrawingHatch && isHatchDragging && hatchVertexDragIndex === -1 && snapping) {
            const snapPos = snappingPos(mousePos, 40);
            if (snapPos != null) {
                addHatchPoint(snapPos, true);
            }
        }
    }
    if (tool === "fill" && isDrawingFill && fillVertexDragIndex !== -1) {
        dragFillVertex(mousePos);
    }
    if (tool === "fill" && isDrawingFill && isFillDragging && fillVertexDragIndex === -1 && snapping) {
        const snapPos = snappingPos(mousePos, 40);
        if (snapPos != null) addFillPoint(snapPos, true);
    }
    const sightMovement = v2pixel2v2sight(exactMovement);
    const pullMovement = v2pixel2v2sight(exactMovement);
    if (tool === "text" && textToolState.action) {
        if (textToolState.action === 'move') {
            textToolState.rect.x = mousePos.x - textToolState.offsetX;
            textToolState.rect.y = mousePos.y - textToolState.offsetY;
        }
        else if (textToolState.action === 'resize_br') {
            textToolState.rect.w = Math.max(0.025, mousePos.x - textToolState.rect.x);
            const newH = Math.max(0.025, mousePos.y - textToolState.rect.y);
            textToolState.manualHeight = (newH > (textToolState.lastRequiredHeight || 0) + 0.005) ? newH : 0;
        }
        else if (textToolState.action === 'resize_tr') {
            textToolState.rect.w = Math.max(0.025, mousePos.x - textToolState.rect.x);
            const bottom = textToolState.rect.y + textToolState.rect.h;
            const newH = Math.max(0.025, bottom - mousePos.y);
            textToolState.manualHeight = (newH > (textToolState.lastRequiredHeight || 0) + 0.005) ? newH : 0;
            textToolState.rect.y = bottom - Math.max(newH, textToolState.lastRequiredHeight || 0);
        }
        else if (textToolState.action === 'resize_bl') {
            const right = textToolState.rect.x + textToolState.rect.w;
            textToolState.rect.w = Math.max(0.025, right - mousePos.x);
            textToolState.rect.x = right - textToolState.rect.w;
            const newH = Math.max(0.025, mousePos.y - textToolState.rect.y);
            textToolState.manualHeight = (newH > (textToolState.lastRequiredHeight || 0) + 0.005) ? newH : 0;
        }
        else if (textToolState.action === 'resize_tl') {
            const right = textToolState.rect.x + textToolState.rect.w;
            const bottom = textToolState.rect.y + textToolState.rect.h;
            textToolState.rect.w = Math.max(0.025, right - mousePos.x);
            textToolState.rect.x = right - textToolState.rect.w;
            const newH = Math.max(0.025, bottom - mousePos.y);
            textToolState.manualHeight = (newH > (textToolState.lastRequiredHeight || 0) + 0.005) ? newH : 0;
            textToolState.rect.y = bottom - Math.max(newH, textToolState.lastRequiredHeight || 0);
        }
        updateTextPreview();
    }
    if (tool === "shapes" && shapesToolState.action) {
        if (shapesToolState.action === 'move') {
            shapesToolState.box.cx = mousePos.x - shapesToolState.offsetX;
            shapesToolState.box.cy = mousePos.y - shapesToolState.offsetY;
        } else if (shapesToolState.action === 'rotate') {
            const currentAngle = Math.atan2(mousePos.y - shapesToolState.startBox.cy, mousePos.x - shapesToolState.startBox.cx);
            let deltaAngle = currentAngle - shapesToolState.startAngle;
            if (e.shiftKey) {
                const step = Math.PI / 12;
                deltaAngle = Math.round(deltaAngle / step) * step;
            }
            shapesToolState.box.angle = shapesToolState.startBox.angle + deltaAngle;
        } else {
            const action = shapesToolState.action;
            const initialBox = shapesToolState.startBox;

            const dx = mousePos.x - initialBox.cx, dy = mousePos.y - initialBox.cy;
            const localX = dx * Math.cos(initialBox.angle) + dy * Math.sin(initialBox.angle);
            const localY = -dx * Math.sin(initialBox.angle) + dy * Math.cos(initialBox.angle);

            const dir = action.split('_')[1] || '';
            const isLeft = dir.includes('l'), isRight = dir.includes('r');
            const isTop = dir.includes('t'), isBottom = dir.includes('b');
            const isCorner = ['tl', 'tr', 'bl', 'br'].includes(dir);

            const signX = isRight ? 1 : (isLeft ? -1 : 0);
            const signY = isBottom ? 1 : (isTop ? -1 : 0);

            const isCenterScale = e.shiftKey && !isCorner;

            let originLocalX = signX === 1 ? -initialBox.w / 2 : (signX === -1 ? initialBox.w / 2 : 0);
            let originLocalY = signY === 1 ? -initialBox.h / 2 : (signY === -1 ? initialBox.h / 2 : 0);

            let newW = initialBox.w, newH = initialBox.h;

            if (isCenterScale) {
                originLocalX = 0;
                originLocalY = 0;
                if (signX !== 0) newW = Math.max(0.01, localX * signX * 2);
                if (signY !== 0) newH = Math.max(0.01, localY * signY * 2);
            } else {
                if (signX !== 0) newW = Math.max(0.01, (localX - originLocalX) * signX);
                if (signY !== 0) newH = Math.max(0.01, (localY - originLocalY) * signY);
            }
            if (e.shiftKey && isCorner) {
                const s = Math.max(newW / initialBox.w, newH / initialBox.h);
                newW = initialBox.w * s;
                newH = initialBox.h * s;
            }

            shapesToolState.box.w = newW;
            shapesToolState.box.h = newH;

            let newLocalCx = 0, newLocalCy = 0;
            if (isCenterScale) {
                newLocalCx = 0;
                newLocalCy = 0;
            } else {
                newLocalCx = originLocalX + (signX !== 0 ? (newW / 2) * signX : 0);
                newLocalCy = originLocalY + (signY !== 0 ? (newH / 2) * signY : 0);
            }

            shapesToolState.box.cx = initialBox.cx + newLocalCx * Math.cos(initialBox.angle) - newLocalCy * Math.sin(initialBox.angle);
            shapesToolState.box.cy = initialBox.cy + newLocalCx * Math.sin(initialBox.angle) + newLocalCy * Math.cos(initialBox.angle);
        }
        updateShapesPreview();
    }
    if (transformState.active && transformState.action && transformState.initialBox) {

        if (!transformState.box) {
            transformState.active = false;
            transformState.action = null;
            return;
        }
        const action = transformState.action;
        const initialBox = transformState.initialBox;

        if (action === 'rotate') {
            const currentAngle = Math.atan2(mousePos.y - initialBox.cy, mousePos.x - initialBox.cx);
            let deltaAngle = currentAngle - transformState.startAngle;

            if (e.shiftKey) {
                const step = Math.PI / 12;
                deltaAngle = Math.round(deltaAngle / step) * step;
            }

            transformState.box.angle = initialBox.angle + deltaAngle;

            const cos = Math.cos(deltaAngle), sin = Math.sin(deltaAngle);

            for (const item of transformState.initialData) {
                const obj = item.object;
                if (obj.type === 'text') {
                    const rx = item.startData.pos.x - initialBox.cx, ry = item.startData.pos.y - initialBox.cy;
                    obj.pos.x = rnd(initialBox.cx + rx * cos - ry * sin);
                    obj.pos.y = rnd(initialBox.cy + rx * sin + ry * cos);
                    continue;
                }
                const initPts = item.startData.type === 'line' ? [item.startData.start, item.startData.end] : [item.startData.pos1, item.startData.pos2, item.startData.pos3, item.startData.pos4];

                const newPts = initPts.map(p => {
                    const rx = p.x - initialBox.cx, ry = p.y - initialBox.cy;
                    return { x: initialBox.cx + rx * cos - ry * sin, y: initialBox.cy + rx * sin + ry * cos };
                });

                if (obj.type === 'line') { obj.start.x = rnd(newPts[0].x); obj.start.y = rnd(newPts[0].y); obj.end.x = rnd(newPts[1].x); obj.end.y = rnd(newPts[1].y); }
                else { obj.pos1.x = rnd(newPts[0].x); obj.pos1.y = rnd(newPts[0].y); obj.pos2.x = rnd(newPts[1].x); obj.pos2.y = rnd(newPts[1].y); obj.pos3.x = rnd(newPts[2].x); obj.pos3.y = rnd(newPts[2].y); obj.pos4.x = rnd(newPts[3].x); obj.pos4.y = rnd(newPts[3].y); }
            }
        } else {
            const dx = mousePos.x - initialBox.cx, dy = mousePos.y - initialBox.cy;

            const localX = dx * Math.cos(initialBox.angle) + dy * Math.sin(initialBox.angle);
            const localY = -dx * Math.sin(initialBox.angle) + dy * Math.cos(initialBox.angle);

            const dir = action.split('_')[1] || '';

            const isLeft = dir.includes('l'), isRight = dir.includes('r');
            const isTop = dir.includes('t'), isBottom = dir.includes('b');
            const isCorner = ['tl', 'tr', 'bl', 'br'].includes(dir);

            const signX = isRight ? 1 : (isLeft ? -1 : 0);
            const signY = isBottom ? 1 : (isTop ? -1 : 0);

            if (isCorner && transformState.initialData.length === 1 && transformState.initialData[0].object.type === 'text') {
                const item = transformState.initialData[0];
                const obj = item.object;
                const basePos = item.startData.pos;
                const baseSize = (typeof item.startData.size === 'number' && item.startData.size > 0) ? item.startData.size : 10;
                const u0 = item.startUnpadded || getTextBoundingBox(obj);

                const isCenterScale = e.shiftKey;
                const originLocalX = isCenterScale ? 0 : (signX === 1 ? -initialBox.w / 2 : initialBox.w / 2);
                const originLocalY = isCenterScale ? 0 : (signY === 1 ? -initialBox.h / 2 : initialBox.h / 2);

                const rawW = Math.max(0, isCenterScale ? localX * signX * 2 : (localX - originLocalX) * signX);
                const rawH = Math.max(0, isCenterScale ? localY * signY * 2 : (localY - originLocalY) * signY);
                const uScale = rawW / initialBox.w;
                const vScale = rawH / initialBox.h;
                const rawScale = Math.abs(uScale - 1) >= Math.abs(vScale - 1) ? uScale : vScale;

                const newSize = Math.max(0.01, rnd(baseSize * rawScale));
                const actualScale = newSize / baseSize;
                obj.size = newSize;

                if (isCenterScale) {
                    obj.pos.x = rnd(initialBox.cx + (basePos.x - initialBox.cx) * actualScale);
                    obj.pos.y = rnd(initialBox.cy + (basePos.y - initialBox.cy) * actualScale);
                } else {
                    const newPad = newSize * WT_TEXT_SIZE_SCALE * 0.14;
                    const originX = initialBox.cx + originLocalX;
                    const originY = initialBox.cy + originLocalY;
                    const edgeRelX = (signX === 1 ? u0.minX : u0.maxX) - basePos.x;
                    const edgeRelY = (signY === 1 ? u0.minY : u0.maxY) - basePos.y;
                    obj.pos.x = rnd(originX + signX * newPad - edgeRelX * actualScale);
                    obj.pos.y = rnd(originY + signY * newPad - edgeRelY * actualScale);
                }

                transformState.box = getWTBoxFromTextObj(obj);
                return;
            }

            const isCenterScale = e.shiftKey && !isCorner;

            let originLocalX = signX === 1 ? -initialBox.w / 2 : (signX === -1 ? initialBox.w / 2 : 0);
            let originLocalY = signY === 1 ? -initialBox.h / 2 : (signY === -1 ? initialBox.h / 2 : 0);

            let newW = initialBox.w, newH = initialBox.h;

            if (isCenterScale) {
                originLocalX = 0;
                originLocalY = 0;
                if (signX !== 0) newW = Math.max(0.001, localX * signX * 2);
                if (signY !== 0) newH = Math.max(0.001, localY * signY * 2);
            } else {
                if (signX !== 0) newW = Math.max(0.001, (localX - originLocalX) * signX);
                if (signY !== 0) newH = Math.max(0.001, (localY - originLocalY) * signY);
            }

            if (e.shiftKey && isCorner) {
                const s = Math.max(newW / initialBox.w, newH / initialBox.h);
                newW = initialBox.w * s;
                newH = initialBox.h * s;
            }

            transformState.box.w = newW;
            transformState.box.h = newH;

            let newLocalCx = 0, newLocalCy = 0;
            if (isCenterScale) {
                newLocalCx = 0;
                newLocalCy = 0;
            } else {
                newLocalCx = originLocalX + (signX !== 0 ? (newW / 2) * signX : 0);
                newLocalCy = originLocalY + (signY !== 0 ? (newH / 2) * signY : 0);
            }

            transformState.box.cx = initialBox.cx + newLocalCx * Math.cos(initialBox.angle) - newLocalCy * Math.sin(initialBox.angle);
            transformState.box.cy = initialBox.cy + newLocalCx * Math.sin(initialBox.angle) + newLocalCy * Math.cos(initialBox.angle);

            const originWorldX = initialBox.cx + originLocalX * Math.cos(initialBox.angle) - originLocalY * Math.sin(initialBox.angle);
            const originWorldY = initialBox.cy + originLocalX * Math.sin(initialBox.angle) + originLocalY * Math.cos(initialBox.angle);

            const sxFactor = signX !== 0 ? (newW / initialBox.w) : 1;
            const syFactor = signY !== 0 ? (newH / initialBox.h) : 1;

            for (const item of transformState.initialData) {
                const obj = item.object;
                if (obj.type === 'text') {
                    const pdx = item.startData.pos.x - initialBox.cx, pdy = item.startData.pos.y - initialBox.cy;
                    const pLocalX = pdx * Math.cos(initialBox.angle) + pdy * Math.sin(initialBox.angle);
                    const pLocalY = -pdx * Math.sin(initialBox.angle) + pdy * Math.cos(initialBox.angle);
                    const scaledLocalX = (pLocalX - originLocalX) * sxFactor;
                    const scaledLocalY = (pLocalY - originLocalY) * syFactor;
                    obj.pos.x = rnd(originWorldX + scaledLocalX * Math.cos(initialBox.angle) - scaledLocalY * Math.sin(initialBox.angle));
                    obj.pos.y = rnd(originWorldY + scaledLocalX * Math.sin(initialBox.angle) + scaledLocalY * Math.cos(initialBox.angle));
                    const sizeFactor = (signX !== 0 && signY !== 0) ? (sxFactor + syFactor) / 2 : (signY !== 0 ? syFactor : sxFactor);
                    const baseSize = (typeof item.startData.size === 'number' && item.startData.size > 0) ? item.startData.size : 10;
                    obj.size = Math.max(0.0001, rnd(baseSize * sizeFactor));
                    continue;
                }
                const initPts = item.startData.type === 'line' ? [item.startData.start, item.startData.end] : [item.startData.pos1, item.startData.pos2, item.startData.pos3, item.startData.pos4];

                const newPts = initPts.map(p => {
                    const pdx = p.x - initialBox.cx, pdy = p.y - initialBox.cy;
                    const pLocalX = pdx * Math.cos(initialBox.angle) + pdy * Math.sin(initialBox.angle);
                    const pLocalY = -pdx * Math.sin(initialBox.angle) + pdy * Math.cos(initialBox.angle);

                    const scaledLocalX = (pLocalX - originLocalX) * sxFactor;
                    const scaledLocalY = (pLocalY - originLocalY) * syFactor;

                    return {
                        x: originWorldX + scaledLocalX * Math.cos(initialBox.angle) - scaledLocalY * Math.sin(initialBox.angle),
                        y: originWorldY + scaledLocalX * Math.sin(initialBox.angle) + scaledLocalY * Math.cos(initialBox.angle)
                    };
                });

                if (obj.type === 'line') { obj.start.x = rnd(newPts[0].x); obj.start.y = rnd(newPts[0].y); obj.end.x = rnd(newPts[1].x); obj.end.y = rnd(newPts[1].y); }
                else { obj.pos1.x = rnd(newPts[0].x); obj.pos1.y = rnd(newPts[0].y); obj.pos2.x = rnd(newPts[1].x); obj.pos2.y = rnd(newPts[1].y); obj.pos3.x = rnd(newPts[2].x); obj.pos3.y = rnd(newPts[2].y); obj.pos4.x = rnd(newPts[3].x); obj.pos4.y = rnd(newPts[3].y); }
            }
        }
        return;
    }
    if (dragging) {
        screenPos = v2add(screenPos, v2inv(sightMovement));
    }
    if (isPullingCenter && selectedId != null) {
        const object = objects.get(selectedId);

        if (!object) {
            isPullingCenter = false;
        } else if (snapping || mobileSnappingActive) {
            const snapP = snappingPos(mousePos, 100, selectedId);
            const targetPos = snapP != null ? snapP : mousePos;

            if (object.type === "line") {
                if (centerPullSource === 0) { object.start.x = rnd(targetPos.x); object.start.y = rnd(targetPos.y); }
                else if (centerPullSource === 1) { object.end.x = rnd(targetPos.x); object.end.y = rnd(targetPos.y); }
            } else if (object.type === "quad") {
                if (centerPullSource === 0) { object.pos1.x = rnd(targetPos.x); object.pos1.y = rnd(targetPos.y); }
                else if (centerPullSource === 1) { object.pos2.x = rnd(targetPos.x); object.pos2.y = rnd(targetPos.y); }
                else if (centerPullSource === 2) { object.pos3.x = rnd(targetPos.x); object.pos3.y = rnd(targetPos.y); }
                else if (centerPullSource === 3) { object.pos4.x = rnd(targetPos.x); object.pos4.y = rnd(targetPos.y); }
            } else if (object.type === "text") {
                object.pos.x = rnd(targetPos.x);
                object.pos.y = rnd(targetPos.y);
            }
        } else {
            if (object.type === "line") {
                if (centerPullSource === 0) { object.start.x = rnd(mousePos.x); object.start.y = rnd(mousePos.y); }
                else if (centerPullSource === 1) { object.end.x = rnd(mousePos.x); object.end.y = rnd(mousePos.y); }
            } else if (object.type === "quad") {
                if (centerPullSource === 0) { object.pos1.x = rnd(mousePos.x); object.pos1.y = rnd(mousePos.y); }
                else if (centerPullSource === 1) { object.pos2.x = rnd(mousePos.x); object.pos2.y = rnd(mousePos.y); }
                else if (centerPullSource === 2) { object.pos3.x = rnd(mousePos.x); object.pos3.y = rnd(mousePos.y); }
                else if (centerPullSource === 3) { object.pos4.x = rnd(mousePos.x); object.pos4.y = rnd(mousePos.y); }
            } else if (object.type === "text") {
                object.pos.x = rnd(mousePos.x);
                object.pos.y = rnd(mousePos.y);
            }
        }
    }
    if (arrowPulling) {
        if (selectedId == null) {
            arrowPulling = false;
        }
        else if (!objects.get(selectedId)) {
            arrowPulling = false;
        }
        else {
            const object = objects.get(selectedId);

            function pullPos(object, index) {
                switch (object.type) {
                    case "line":
                        switch (index) {
                            case 0: object.start.x = rnd(object.start.x + pullMovement.x); break;
                            case 1: object.start.y = rnd(object.start.y + pullMovement.y); break;
                            case 2: object.end.x = rnd(object.end.x + pullMovement.x); break;
                            case 3: object.end.y = rnd(object.end.y + pullMovement.y); break;
                        }

                        break;

                    case "quad":
                        switch (index) {
                            case 0: object.pos1.x = rnd(object.pos1.x + pullMovement.x); break;
                            case 1: object.pos1.y = rnd(object.pos1.y + pullMovement.y); break;
                            case 2: object.pos2.x = rnd(object.pos2.x + pullMovement.x); break;
                            case 3: object.pos2.y = rnd(object.pos2.y + pullMovement.y); break;
                            case 4: object.pos3.x = rnd(object.pos3.x + pullMovement.x); break;
                            case 5: object.pos3.y = rnd(object.pos3.y + pullMovement.y); break;
                            case 6: object.pos4.x = rnd(object.pos4.x + pullMovement.x); break;
                            case 7: object.pos4.y = rnd(object.pos4.y + pullMovement.y); break;
                        }

                        break;

                    case "text":
                        if (index === 0) object.pos.x = rnd(object.pos.x + pullMovement.x);
                        else if (index === 1) object.pos.y = rnd(object.pos.y + pullMovement.y);

                        break;
                }
            }

            pullPos(object, posPulled);
        }
    }
    if (isDraggingSelected && dragStartPos) {
        const currentWorld = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
        const delta = {
            x: currentWorld.x - dragStartPos.x,
            y: currentWorld.y - dragStartPos.y
        };
        dragStartPos = currentWorld;

        if (transformState.box && transformState.boxStartCx !== undefined) {
            transformState.boxStartCx += delta.x;
            transformState.boxStartCy += delta.y;
            transformState.box.cx = transformState.boxStartCx;
            transformState.box.cy = transformState.boxStartCy;
        }

        for (const item of dragObjectsData) {
            const obj = item.object;
            moveObject(obj, delta);
        }
        return;
    }
    if (tool === "select" && isSelecting) {
        const mouseWorld = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));

        if (selectionShapeMode === 'rect' && selectionRect) {
            selectionRect.endX = mouseWorld.x;
            selectionRect.endY = mouseWorld.y;
            updateSelectionFromRect();
        }
        else if (selectionShapeMode === 'lasso') {
            const lastPt = lassoPoints[lassoPoints.length - 1];
            if (v2sqrmag(mouseWorld, lastPt) > 0.0000001) {
                lassoPoints.push(mouseWorld);
                updateSelectionFromLasso();
            }
        }
    } if (tool === "brush" && isDrawingBrush) {
        let mousePos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
        if (typeof isBrushStraightLinesEnabled === 'function' && isBrushStraightLinesEnabled()) {
            brushPoints[1] = mousePos;
        } else {
            let lastPoint = brushPoints[brushPoints.length - 1];
            if (v2sqrmag(mousePos, lastPoint) > 0.0000001) {
                brushPoints.push(mousePos);
            }
        }
    } if (tool === "eraser" && isDrawingEraser) {
        let mousePos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
        let lastPoint = eraserPoints[eraserPoints.length - 1];
        if (!lastPoint || v2sqrmag(mousePos, lastPoint) > 0.0000001) {
            eraserPoints.push(mousePos);
        }
    } if (tool === "shapes" && freeShapeState.active && freeShapeState.points.length > 0) {
        let mousePos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
        let lastPoint = freeShapeState.points[freeShapeState.points.length - 1];
        if (v2sqrmag(mousePos, lastPoint) > 0.0000001) {
            freeShapeState.points.push(mousePos);
        }
    } if (tool === "hatch" && typeof hatchBrushEnabled !== 'undefined' && hatchBrushEnabled) {
        if (isDrawingHatchBrush) {
            let curMousePos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
            let lastPoint = hatchBrushPoints[hatchBrushPoints.length - 1];
            if (!lastPoint || v2sqrmag(curMousePos, lastPoint) > 0.0000001) {
                hatchBrushPoints.push(curMousePos);
            }
        }
        if (typeof updateHatchBrushPreview === 'function') updateHatchBrushPreview();
    }
};

canvas.onpointerup = (e) => {
    if (e.pointerType === 'touch') {
        activeTouches.delete(e.pointerId);
        clearTimeout(longPressTimeout);

        if (isTouchGesturing) {
            if (activeTouches.size === 0) {
                setTimeout(() => isTouchGesturing = false, 50);
            }
            return;
        }
    }

    if (e.button === 2) {
        dragging = false;
        //console.log("drag end");
    }

    if (e.button === 0) {
        if (typeof isRefEditStrokeActive === 'function' && isRefEditStrokeActive()) {
            if (typeof onRefEditPointerUp === 'function') onRefEditPointerUp();
            return;
        }

        if (typeof isRefFreeMove !== 'undefined' && isRefFreeMove && typeof refTransformState !== 'undefined' && refTransformState.action) {
            refTransformState.action = null;
            if (typeof scheduleSaveReferences === 'function') scheduleSaveReferences();
            return;
        }

        if (tool === "text" && textToolState.action) {
            textToolState.action = null;
        }
        if (tool === "shapes" && shapesToolState.action) {
            shapesToolState.action = null;
        }
        isHatchDragging = false;
        isFillDragging = false;

        if (tool === "hatch" && hatchVertexDragIndex !== -1) {
            const dragResult = endHatchVertexDrag();
            if (!dragResult.wasMoved) {
                if (!dragResult.isNew) {
                    const clickPos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
                    addHatchPoint(clickPos, false);
                }
            }
        }
        if (tool === "fill" && fillVertexDragIndex !== -1) {
            const dragResult = endFillVertexDrag();
            if (!dragResult.wasMoved && !dragResult.isNew) {
                const clickPos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
                addFillPoint(clickPos, false);
            }
        }
        if (arrowPulling === true) {
            arrowPulling = false;
            if (selectedId != null) showInfo(selectedId);
        } if (isPullingCenter) {
            isPullingCenter = false;
            const object = objects.get(selectedId);

            if (object) {
                pushEvent("move_multiple", {
                    objectsData: [{
                        id: selectedId,
                        prevData: centerPullStartData,
                        newData: getObjectMoveData(object)
                    }]
                });
                showInfo(selectedId);
            }
        } else if (arrowPulling === true) {
            arrowPulling = false;
            if (selectedId != null) showInfo(selectedId);
        } else if (tool === "curve" && isDrawingCurve) {
            isDrawingCurve = false;

            if (snapping || mobileSnappingActive) {
                let snapRad = (mobileSnappingActive && !snapping) ? 40 : Infinity;
                const snapP = snappingPos(mousePos, snapRad);
                if (snapP != null) {
                    curvePoints[curvePoints.length - 1] = snapP;
                }
            }

            finishCurve();
        } else if (tool === "brush" && isDrawingBrush) {
            isDrawingBrush = false;

            if (typeof isBrushStraightLinesEnabled === 'function' && isBrushStraightLinesEnabled()) {
                let endP = mousePos;
                if (snapping || mobileSnappingActive) {
                    let snapRad = (mobileSnappingActive && !snapping) ? 40 : Infinity;
                    const snapP = snappingPos(mousePos, snapRad);
                    if (snapP != null) endP = snapP;
                }
                brushPoints[1] = endP;
            } else {
                if (snapping || mobileSnappingActive) {
                    let snapRad = (mobileSnappingActive && !snapping) ? 40 : Infinity;
                    const snapP = snappingPos(mousePos, snapRad);
                    if (snapP != null) {
                        brushPoints[brushPoints.length - 1] = snapP;
                        if (snapP.snapInfo) {
                            brushEndSnapInfo = snapP.snapInfo;
                        }
                    }
                }
            }

            finishBrush();
        } else if (tool === "hatch" && typeof hatchBrushEnabled !== 'undefined' && hatchBrushEnabled && isDrawingHatchBrush) {
            isDrawingHatchBrush = false;
            if (typeof finishHatchBrush === 'function') finishHatchBrush();
        } else if (tool === "eraser" && isDrawingEraser) {
            isDrawingEraser = false;
            if (typeof finishEraser === 'function') finishEraser();
        } else if (tool === "shapes" && freeShapeState.active && freeShapeState.points.length > 0) {
            finishFreeShape();
        }
        else {
            if (!(snapping || mobileSnappingActive))
                endDrawing(v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY)));
            else {
                let snapRad = (mobileSnappingActive && !snapping) ? 40 : Infinity;
                const snapPos = snappingPos(v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY)), snapRad);
                if (snapPos != null)
                    endDrawing(snapPos);
                else
                    endDrawing(v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY)));
            }
        }
        if (isDraggingSelected) {
            const endPos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
            const totalDelta = {
                x: endPos.x - (dragStartPos ? dragStartPos.x : 0),
                y: endPos.y - (dragStartPos ? dragStartPos.y : 0)
            };

            if (dragObjectsData && dragObjectsData.length > 0) {
                pushEvent("move_multiple", {
                    objectsData: dragObjectsData.map(item => ({
                        id: item.id,
                        prevData: item.startData,
                        newData: getObjectMoveData(item.object)
                    }))
                });
            }

            isDraggingSelected = false;
            dragStartPos = null;
            dragObjectsData = null;
            return;
        }
        if (tool === "select" && isSelecting) {
            isSelecting = false;

            if (selectionShapeMode === 'rect') {
                if (selectionRect &&
                    Math.abs(selectionRect.endX - selectionRect.startX) < 0.002 &&
                    Math.abs(selectionRect.endY - selectionRect.startY) < 0.002) {
                    clearSelection();
                    updateSelectionInfo();
                }
                selectionRect = null;
            }
            else if (selectionShapeMode === 'lasso') {
                if (lassoPoints.length < 3) {
                    clearSelection();
                    updateSelectionInfo();
                } else {
                    updateSelectionFromLasso();
                }
                lassoPoints = [];
            }
            if (typeof refreshObjectsList === 'function') refreshObjectsList();
            invalidateStaticSceneCache();
        }
        if (transformState.active) {
            pushEvent("move_multiple", {
                objectsData: transformState.initialData.map(item => ({
                    id: item.id,
                    prevData: item.startData,
                    newData: getObjectMoveData(item.object)
                }))
            });

            if (selectedId !== null && selectedObjectsSet.size === 0 && typeof showInfo === 'function') {
                showInfo(selectedId);
            }
            if (typeof invalidateStaticSceneCache === 'function') invalidateStaticSceneCache();

            transformState.active = false;
            transformState.action = null;
            transformState.initialData = [];

            if (transformState.box && selectedObjectsSet.size > 0) {
                transformState.selectedIdsHash = Array.from(selectedObjectsSet).sort().join(',');
            } else {
                transformState.box = null;
            }
            return;
        }
        //console.log("drawing end");
    }
};

canvas.onpointercancel = (e) => {
    if (typeof cancelRefEditStroke === 'function') cancelRefEditStroke();
    if (e.pointerType === 'touch') {
        activeTouches.delete(e.pointerId);
        clearTimeout(longPressTimeout);
        if (activeTouches.size === 0) isTouchGesturing = false;
    }
};

// Zooming

onwheel = (e) => {
    if (!canvasHover) return;

    const zoomIn = e.deltaY < 0;

    if (zoomIn) {
        screenZoom *= 1.1;
    }
    else {
        screenZoom /= 1.1;
        if (screenZoom <= 0.1) screenZoom = 0.1;
    }
    markZoomActivity();

    if (tool === 'hatch' && typeof hatchBrushEnabled !== 'undefined' && hatchBrushEnabled && typeof updateHatchBrushPreview === 'function') {
        updateHatchBrushPreview();
    }
};

let clipboardObjects = [];
let contextMenuEl = null;
let contextMenuOpenedAtCanvasPos = null;

function getSelectedObjectsIds() {
    if (typeof selectedObjectsSet !== 'undefined' && selectedObjectsSet.size > 0) {
        return Array.from(selectedObjectsSet);
    }
    if (typeof selectedId !== 'undefined' && selectedId !== null && objects.has(selectedId)) {
        return [selectedId];
    }
    return [];
}

function isValidCanvasObject(obj) {
    if (!obj || typeof obj !== "object") return false;
    if (obj.type === "line") {
        return obj.start && obj.end &&
            typeof obj.start.x === "number" && typeof obj.start.y === "number" &&
            typeof obj.end.x === "number" && typeof obj.end.y === "number";
    }
    if (obj.type === "quad") {
        return ["pos1", "pos2", "pos3", "pos4"].every(k =>
            obj[k] && typeof obj[k].x === "number" && typeof obj[k].y === "number"
        );
    }
    if (obj.type === "text") {
        return obj.pos && typeof obj.pos.x === "number" && typeof obj.pos.y === "number";
    }
    return false;
}

function getObjectPoints(obj) {
    if (obj.type === "line") return [obj.start, obj.end];
    if (obj.type === "text") return [obj.pos];
    return [obj.pos1, obj.pos2, obj.pos3, obj.pos4];
}

function hasValidClipboard() {
    return clipboardObjects.some(obj => isValidCanvasObject(obj));
}

function getObjectsCenter(objsArray) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

    for (const obj of objsArray) {
        for (const p of getObjectPoints(obj)) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
        }
    }

    if (minX === Infinity) return { x: 0, y: 0 };

    return { x: minX + (maxX - minX) / 2, y: minY + (maxY - minY) / 2 };
}

function copySelectedObjects() {
    const ids = getSelectedObjectsIds();
    if (ids.length === 0) return false;

    clipboardObjects = ids
        .map(id => objects.get(id))
        .filter(obj => isValidCanvasObject(obj))
        .map(obj => JSON.parse(JSON.stringify(obj)));

    if (clipboardObjects.length > 0) {
        showNotification(lang.ctxCopiedNotif + clipboardObjects.length);
        return true;
    }
    return false;
}


function pasteObjectsAtCenter(targetWorldPos) {
    if (typeof isLayerLocked === 'function' && isLayerLocked(getActiveLayerId())) {
        if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
        return;
    }
    if (!clipboardObjects || clipboardObjects.length === 0) return;

    const validObjects = clipboardObjects.filter(obj => isValidCanvasObject(obj));
    if (validObjects.length === 0) return;

    const clipboardCenter = getObjectsCenter(validObjects);
    const delta = {
        x: targetWorldPos.x - clipboardCenter.x,
        y: targetWorldPos.y - clipboardCenter.y
    };

    const newObjectsForEvent = [];
    const newIds = [];
    const currentLayerId = (typeof getActiveLayerId === 'function') ? getActiveLayerId() : 1;

    for (const srcObj of validObjects) {
        const objIdStr = nextId().toString();
        const obj = JSON.parse(JSON.stringify(srcObj));
        obj.selected = false;
        obj.layer = currentLayerId;

        if (obj.type === "line") {
            obj.name = lang.line + " " + objIdStr;
        } else if (obj.type === "quad") {
            obj.name = lang.quad + " " + objIdStr;
        } else if (obj.type === "text") {
            obj.name = (lang.textObj || "Текст") + " " + objIdStr;
        }

        moveObject(obj, delta);

        objects.set(objIdStr, obj);
        newObjectsForEvent.push({ id: objIdStr, object: obj });
        newIds.push(objIdStr);
    }

    if (newObjectsForEvent.length > 0) {
        pushEvent("add_multiple", newObjectsForEvent);
    }

    refreshObjectsList(true);

    if (typeof selectObjectsByIds === 'function') {
        selectObjectsByIds(newIds);
    }

    showNotification(lang.ctxPastedNotif + newIds.length);
}

function openExportSightModal() {
    if (typeof openModal === 'function') {
        openModal();
        return;
    }

    const modal = document.getElementById('exportModal');
    if (modal) {
        modal.style.display = 'flex';
    }
}

function getContextMenuElement() {
    const menu = document.getElementById('canvasContextMenu');
    if (!menu) return null;

    if (!menu.dataset.bound) {
        menu.addEventListener('click', (e) => {
            const btn = e.target.closest('.ctx-menu-item');
            if (!btn || btn.disabled) return;

            const action = btn.getAttribute('data-action');
            handleContextMenuAction(action);
            hideContextMenu();
        });

        menu.addEventListener('contextmenu', (e) => e.preventDefault());

        menu.dataset.bound = 'true';
    }

    return menu;
}

function getSelectedTextZOrderInfo() {
    const selIds = getSelectedObjectsIds();
    if (selIds.length === 0) return null;

    const selSet = new Set();
    const selBoxes = [];
    const selLayers = new Set();
    for (let i = 0; i < selIds.length; i++) {
        const id = selIds[i];
        const obj = objects.get(id);
        if (!obj || obj.type !== 'text') return null;
        selSet.add(id);
        selBoxes.push(getTextBoundingBox(obj));
        selLayers.add(obj.layer || 1);
    }

    const entries = Array.from(objects.entries());
    const selIndices = [];
    const orderedSelIds = [];
    const overIndices = [];

    for (let i = 0; i < entries.length; i++) {
        const [id, obj] = entries[i];
        if (!obj) continue;
        if (selSet.has(id)) {
            selIndices.push(i);
            orderedSelIds.push(id);
            continue;
        }
        if (obj.type !== 'text') continue;
        const lid = obj.layer || 1;
        if (!selLayers.has(lid)) continue;
        if (typeof isLayerVisible === 'function' && !isLayerVisible(lid)) continue;

        const box = getTextBoundingBox(obj);
        let intersects = false;
        for (let b = 0; b < selBoxes.length; b++) {
            const sb = selBoxes[b];
            if (box.minX <= sb.maxX && box.maxX >= sb.minX && box.minY <= sb.maxY && box.maxY >= sb.minY) {
                intersects = true;
                break;
            }
        }
        if (intersects) overIndices.push(i);
    }

    if (selIndices.length === 0) return null;
    const minSelIdx = selIndices[0];
    const maxSelIdx = selIndices[selIndices.length - 1];
    const canUp = overIndices.some(idx => idx > minSelIdx);
    const canDown = overIndices.some(idx => idx < maxSelIdx);

    return { entries, selSet, orderedSelIds, minSelIdx, maxSelIdx, overIndices, canUp, canDown };
}

function reorderSelectedTexts(action) {
    const info = getSelectedTextZOrderInfo();
    if (!info) return;

    const { entries, selSet, orderedSelIds, minSelIdx, maxSelIdx, overIndices, canUp, canDown } = info;
    for (let i = 0; i < orderedSelIds.length; i++) {
        const obj = objects.get(orderedSelIds[i]);
        if (obj && typeof isLayerLocked === 'function' && isLayerLocked(obj.layer || 1)) {
            if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
            return;
        }
    }

    let insertBeforeIdx = -1;
    let insertAfterIdx = -1;

    if (action === 'bringToFront') {
        if (!canUp) return;
        insertAfterIdx = overIndices[overIndices.length - 1];
    } else if (action === 'bringForward') {
        if (!canUp) return;
        let nextIdx = overIndices.find(idx => idx > maxSelIdx);
        if (nextIdx === undefined) nextIdx = overIndices.find(idx => idx > minSelIdx);
        if (nextIdx === undefined) return;
        insertAfterIdx = nextIdx;
    } else if (action === 'sendBackward') {
        if (!canDown) return;
        let prevIdx = -1;
        for (let i = overIndices.length - 1; i >= 0; i--) {
            if (overIndices[i] < minSelIdx) { prevIdx = overIndices[i]; break; }
        }
        if (prevIdx === -1) {
            for (let i = overIndices.length - 1; i >= 0; i--) {
                if (overIndices[i] < maxSelIdx) { prevIdx = overIndices[i]; break; }
            }
        }
        if (prevIdx === -1) return;
        insertBeforeIdx = prevIdx;
    } else if (action === 'sendToBack') {
        if (!canDown) return;
        insertBeforeIdx = overIndices[0];
    } else {
        return;
    }

    const prevOrder = new Array(entries.length);
    const newOrder = [];
    for (let i = 0; i < entries.length; i++) {
        const id = entries[i][0];
        prevOrder[i] = id;
        if (selSet.has(id)) continue;
        if (insertBeforeIdx === i) {
            for (let k = 0; k < orderedSelIds.length; k++) newOrder.push(orderedSelIds[k]);
        }
        newOrder.push(id);
        if (insertAfterIdx === i) {
            for (let k = 0; k < orderedSelIds.length; k++) newOrder.push(orderedSelIds[k]);
        }
    }

    if (typeof applyObjectsOrder === 'function') applyObjectsOrder(newOrder);
    if (typeof pushEvent === 'function') pushEvent('reorder', { prevOrder, newOrder });
    invalidateStaticSceneCache();
    if (typeof refreshObjectsList === 'function') refreshObjectsList();
}

function handleContextMenuAction(action) {
    switch (action) {
        case 'delete': {
            deleteCurrentSelection();
            break;
        }
        case 'copy': {
            copySelectedObjects();
            break;
        }
        case 'paste': {
            const target = contextMenuOpenedAtCanvasPos || { x: screenPos.x, y: screenPos.y };
            pasteObjectsAtCenter(target);
            break;
        }
        case 'bringToFront':
        case 'bringForward':
        case 'sendBackward':
        case 'sendToBack': {
            reorderSelectedTexts(action);
            break;
        }
        case 'undo': {
            if (typeof popEvent === 'function') popEvent();
            break;
        }
        case 'redo': {
            if (typeof popRedo === 'function') popRedo();
            break;
        }
        case 'save': {
            forcedSave();
            showNotification(lang.savedNotificationText);
            break;
        }
        case 'export': {
            openExportSightModal();
            break;
        }
    }
}

function setMenuItemEnabled(btn, enabled) {
    if (!btn) return;
    btn.disabled = !enabled;
    btn.classList.toggle('ctx-menu-item-disabled', !enabled);
}

function updateContextMenuState() {
    if (!contextMenuEl) return;

    const hasSelection = getSelectedObjectsIds().length > 0;
    const hasClipboard = hasValidClipboard();
    const canUndo = typeof events !== 'undefined' && events.length > 0;
    const canRedo = typeof redoEvents !== 'undefined' && redoEvents.length > 0;
    const zInfo = getSelectedTextZOrderInfo();
    const showZOrder = zInfo !== null;

    const deleteBtn = contextMenuEl.querySelector('[data-action="delete"]');
    const copyBtn = contextMenuEl.querySelector('[data-action="copy"]');
    const pasteBtn = contextMenuEl.querySelector('[data-action="paste"]');
    const zSep = contextMenuEl.querySelector('#ctxZOrderSep');
    const frontBtn = contextMenuEl.querySelector('[data-action="bringToFront"]');
    const forwardBtn = contextMenuEl.querySelector('[data-action="bringForward"]');
    const backwardBtn = contextMenuEl.querySelector('[data-action="sendBackward"]');
    const backBtn = contextMenuEl.querySelector('[data-action="sendToBack"]');
    const undoBtn = contextMenuEl.querySelector('[data-action="undo"]');
    const redoBtn = contextMenuEl.querySelector('[data-action="redo"]');

    if (deleteBtn) deleteBtn.style.display = hasSelection ? 'flex' : 'none';
    if (copyBtn) copyBtn.style.display = hasSelection ? 'flex' : 'none';
    if (zSep) zSep.style.display = showZOrder ? 'block' : 'none';
    if (frontBtn) { frontBtn.style.display = showZOrder ? 'flex' : 'none'; setMenuItemEnabled(frontBtn, showZOrder && zInfo.canUp); }
    if (forwardBtn) { forwardBtn.style.display = showZOrder ? 'flex' : 'none'; setMenuItemEnabled(forwardBtn, showZOrder && zInfo.canUp); }
    if (backwardBtn) { backwardBtn.style.display = showZOrder ? 'flex' : 'none'; setMenuItemEnabled(backwardBtn, showZOrder && zInfo.canDown); }
    if (backBtn) { backBtn.style.display = showZOrder ? 'flex' : 'none'; setMenuItemEnabled(backBtn, showZOrder && zInfo.canDown); }

    setMenuItemEnabled(pasteBtn, hasClipboard);
    setMenuItemEnabled(undoBtn, canUndo);
    setMenuItemEnabled(redoBtn, canRedo);
}

function showContextMenu(clientX, clientY, worldPos) {
    if (!contextMenuEl) {
        contextMenuEl = getContextMenuElement();
    }
    if (!contextMenuEl) return;

    updateContextMenuState();

    contextMenuOpenedAtCanvasPos = worldPos;

    contextMenuEl.style.visibility = 'hidden';
    contextMenuEl.style.display = 'flex';

    const menuRect = contextMenuEl.getBoundingClientRect();
    const margin = 6;

    let left = clientX;
    let top = clientY;

    if (left + menuRect.width + margin > window.innerWidth) {
        left = window.innerWidth - menuRect.width - margin;
    }
    if (top + menuRect.height + margin > window.innerHeight) {
        top = window.innerHeight - menuRect.height - margin;
    }
    left = Math.max(margin, left);
    top = Math.max(margin, top);

    contextMenuEl.style.left = left + 'px';
    contextMenuEl.style.top = top + 'px';
    contextMenuEl.style.visibility = 'visible';

    document.addEventListener('pointerdown', onDocPointerDownCloseMenu, true);
    window.addEventListener('blur', hideContextMenu);
    window.addEventListener('resize', hideContextMenu);
}

function hideContextMenu() {
    if (!contextMenuEl) return;
    contextMenuEl.style.display = 'none';
    contextMenuOpenedAtCanvasPos = null;

    document.removeEventListener('pointerdown', onDocPointerDownCloseMenu, true);
    window.removeEventListener('blur', hideContextMenu);
    window.removeEventListener('resize', hideContextMenu);
}

function onDocPointerDownCloseMenu(e) {
    if (contextMenuEl && !contextMenuEl.contains(e.target)) {
        hideContextMenu();
    }
}

function isContextMenuOpen() {
    return !!(contextMenuEl && contextMenuEl.style.display === 'flex');
}

const CONTEXT_MENU_CLICK_TOLERANCE_PX = 5;
let rmbDownClientPos = null;
let rmbWasDrag = false;

canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 2) return;
    rmbDownClientPos = { x: e.clientX, y: e.clientY };
    rmbWasDrag = false;
}, true);

canvas.addEventListener('pointermove', (e) => {
    if (rmbDownClientPos === null) return;
    const dx = e.clientX - rmbDownClientPos.x;
    const dy = e.clientY - rmbDownClientPos.y;
    if ((dx * dx + dy * dy) > (CONTEXT_MENU_CLICK_TOLERANCE_PX * CONTEXT_MENU_CLICK_TOLERANCE_PX)) {
        rmbWasDrag = true;
    }
}, true);

canvas.addEventListener('pointerup', (e) => {
    if (e.button !== 2) return;

    if (!rmbWasDrag) {
        const worldPos = v2canvas2v2disposSight(getMousePos(e.offsetX, e.offsetY));
        showContextMenu(e.clientX, e.clientY, worldPos);
    }

    rmbDownClientPos = null;
    rmbWasDrag = false;
}, true);

canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
});

document.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && isContextMenuOpen()) {
        hideContextMenu();
    }
});


document.addEventListener('keydown', (e) => {
    const activeElem = document.activeElement;
    if (activeElem && (activeElem.tagName === 'INPUT' || activeElem.tagName === 'TEXTAREA' || activeElem.isContentEditable)) {
        return;
    }

    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyC') {
        if (getSelectedObjectsIds().length > 0) {
            e.preventDefault();
            copySelectedObjects();
        }
    }

    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyV') {
        if (hasValidClipboard()) {
            e.preventDefault();
            const target = { x: screenPos.x, y: screenPos.y };
            pasteObjectsAtCenter(target);
        }
    }
});

function reconcileSelectionAfterHistoryChange() {
    if (typeof selectedObjectsSet !== 'undefined' && selectedObjectsSet.size > 0) {
        for (const id of Array.from(selectedObjectsSet)) {
            if (!objects.has(id)) {
                selectedObjectsSet.delete(id);
            }
        }
    }

    if (typeof selectedId !== 'undefined' && selectedId !== null && !objects.has(selectedId)) {
        selectedId = null;
    }

    if (typeof updateTransformBoxFromSelection === 'function') {
        if (selectedObjectsSet.size > 0) {
            updateTransformBoxFromSelection();
        } else if (typeof transformState !== 'undefined') {
            transformState.box = null;
            transformState.active = false;
            transformState.action = null;
            transformState.selectedIdsHash = "";
        }
    }

    if (typeof updateSelectionInfo === 'function') updateSelectionInfo();
    invalidateStaticSceneCache();
}

if (typeof popEvent === 'function') {
    const originalPopEvent = popEvent;
    popEvent = function (...args) {
        const result = originalPopEvent.apply(this, args);
        reconcileSelectionAfterHistoryChange();
        return result;
    };
}

if (typeof popRedo === 'function') {
    const originalPopRedo = popRedo;
    popRedo = function (...args) {
        const result = originalPopRedo.apply(this, args);
        reconcileSelectionAfterHistoryChange();
        return result;
    };
}
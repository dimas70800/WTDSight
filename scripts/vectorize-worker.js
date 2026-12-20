let potracePlus = null;
let earcutTriangulate = null;
let libsLoaded = false;
let cvReady = false;
let messageQueue = [];

function ensureVectorLibs() {
    if (libsLoaded) return;
    libsLoaded = true;
    self.importScripts('opencv.js');
    self.importScripts('potrace-plus.min.js');
    self.importScripts('clipper.js');
    self.importScripts('earcut.min.js');
    potracePlus = self['potrace-plus'];
    earcutTriangulate = self.earcut?.default || self.earcut;
    cv.onRuntimeInitialized = () => {
        cvReady = true;
        while (messageQueue.length > 0) {
            processMessage(messageQueue.shift());
        }
    };
}

self.onmessage = function (e) {
    const data = e.data;
    if (data && data.type === 'process_text_color') {
        try {
            runTextColorGeneration(data.imageData, data.params || {});
        } catch (err) {
            self.postMessage({ type: 'error', error: err.message || String(err) });
        }
        return;
    }

    ensureVectorLibs();
    if (!cvReady) {
        messageQueue.push(data);
    } else {
        processMessage(data);
    }
};

function grayscaleFast(imageData) {
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
        const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        data[i] = data[i + 1] = data[i + 2] = gray;
    }
    return imageData;
}

function gaussianBlurCustom(imageData, radius) {
    if (radius === 0) return imageData;
    const w = imageData.width, h = imageData.height;
    const kernel = radius === 1 ? [1, 2, 1, 2, 4, 2, 1, 2, 1] : [1, 4, 7, 4, 1, 4, 16, 26, 16, 4, 7, 26, 41, 26, 7, 4, 16, 26, 16, 4, 1, 4, 7, 4, 1];
    const ksize = radius === 1 ? 3 : 5;
    const ksum = radius === 1 ? 16 : 273;
    const src = new Uint8ClampedArray(imageData.data);
    const dst = new Uint8ClampedArray(src.length);
    const offset = Math.floor(ksize / 2);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let r = 0, g = 0, b = 0;
            for (let ky = -offset; ky <= offset; ky++) {
                for (let kx = -offset; kx <= offset; kx++) {
                    const xi = Math.min(w - 1, Math.max(0, x + kx));
                    const yi = Math.min(h - 1, Math.max(0, y + ky));
                    const idx = (yi * w + xi) * 4;
                    const kval = kernel[(ky + offset) * ksize + (kx + offset)];
                    r += src[idx] * kval;
                    g += src[idx + 1] * kval;
                    b += src[idx + 2] * kval;
                }
            }
            const idxDst = (y * w + x) * 4;
            dst[idxDst] = r / ksum;
            dst[idxDst + 1] = g / ksum;
            dst[idxDst + 2] = b / ksum;
            dst[idxDst + 3] = 255;
        }
    }
    imageData.data.set(dst);
    return imageData;
}

function sobelEdgesWithSharpness(imageData, sharpness) {
    const w = imageData.width, h = imageData.height;
    const data = imageData.data;
    const gradMag = new Float32Array(w * h);
    const gradDir = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const idx = y * w + x;
            let gx = (-data[((y - 1) * w + (x - 1)) * 4] + data[((y - 1) * w + (x + 1)) * 4]
                - 2 * data[(y * w + (x - 1)) * 4] + 2 * data[(y * w + (x + 1)) * 4]
                - data[((y + 1) * w + (x - 1)) * 4] + data[((y + 1) * w + (x + 1)) * 4]);
            let gy = (data[((y - 1) * w + (x - 1)) * 4] + 2 * data[((y - 1) * w + x) * 4] + data[((y - 1) * w + (x + 1)) * 4]
                - data[((y + 1) * w + (x - 1)) * 4] - 2 * data[((y + 1) * w + x) * 4] - data[((y + 1) * w + (x + 1)) * 4]);
            gx *= sharpness;
            gy *= sharpness;
            gradMag[idx] = Math.hypot(gx, gy);
            let angle = Math.atan2(gy, gx) * 180 / Math.PI;
            if (angle < 0) angle += 180;
            gradDir[idx] = angle;
        }
    }
    return { mag: gradMag, dir: gradDir, w, h };
}

function nonMaxSuppress(mag, dir, w, h) {
    const suppressed = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const idx = y * w + x;
            const angle = dir[idx];
            let dirIdx = 0;
            if ((angle >= 0 && angle < 22.5) || (angle >= 157.5 && angle <= 180)) dirIdx = 0;
            else if (angle >= 22.5 && angle < 67.5) dirIdx = 1;
            else if (angle >= 67.5 && angle < 112.5) dirIdx = 2;
            else dirIdx = 3;

            let n1, n2;
            if (dirIdx === 0) { n1 = mag[y * w + (x - 1)]; n2 = mag[y * w + (x + 1)]; }
            else if (dirIdx === 1) { n1 = mag[(y - 1) * w + (x + 1)]; n2 = mag[(y + 1) * w + (x - 1)]; }
            else if (dirIdx === 2) { n1 = mag[(y - 1) * w + x]; n2 = mag[(y + 1) * w + x]; }
            else { n1 = mag[(y - 1) * w + (x - 1)]; n2 = mag[(y + 1) * w + (x + 1)]; }

            if (mag[idx] >= n1 && mag[idx] > n2) suppressed[idx] = mag[idx];
        }
    }
    return suppressed;
}

function hysteresisThreshold(suppressed, lowVal, highVal, w, h) {
    const strong = 255, weak = 100;
    const out = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
        const val = suppressed[i];
        if (val >= highVal) out[i] = strong;
        else if (val >= lowVal) out[i] = weak;
    }
    const queue = [];
    for (let i = 0; i < w * h; i++) if (out[i] === strong) queue.push(i);
    const dirs = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
    while (queue.length) {
        const idx = queue.shift();
        for (let d of dirs) {
            const ni = idx + d;
            if (ni >= 0 && ni < w * h && out[ni] === weak) {
                out[ni] = strong;
                queue.push(ni);
            }
        }
    }
    for (let i = 0; i < w * h; i++) if (out[i] !== strong) out[i] = 0;
    return out;
}

function traceContours(binary, w, h) {
    const visited = new Uint8Array(w * h);
    const isEdge = (x, y) => x >= 0 && x < w && y >= 0 && y < h && binary[y * w + x] !== 0;

    const getNeighbors = (cx, cy) => {
        const nb = [];
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                if (isEdge(cx + dx, cy + dy)) nb.push({ x: cx + dx, y: cy + dy });
            }
        }
        return nb;
    };

    const getBestNeighbor = (cx, cy, px, py) => {
        const nbs = getNeighbors(cx, cy).filter(n => !visited[n.y * w + n.x]);
        if (nbs.length === 0) return null;
        if (nbs.length === 1) return nbs[0];

        if (px !== -1) {
            let bestDot = -Infinity;
            let bestN = null;
            let dx1 = cx - px, dy1 = cy - py;
            let len1 = Math.hypot(dx1, dy1) || 1;
            dx1 /= len1; dy1 /= len1;

            for (let n of nbs) {
                let dx2 = n.x - cx, dy2 = n.y - cy;
                let len2 = Math.hypot(dx2, dy2) || 1;
                dx2 /= len2; dy2 /= len2;

                let dot = dx1 * dx2 + dy1 * dy2;
                if (dot > bestDot) {
                    bestDot = dot;
                    bestN = n;
                }
            }
            return bestN;
        }
        return nbs.find(n => Math.abs(n.x - cx) + Math.abs(n.y - cy) === 1) || nbs[0];
    };

    const traceDirection = (startX, startY) => {
        let pts = [];
        let cx = startX, cy = startY;
        let prevX = -1, prevY = -1;

        while (true) {
            const idx = cy * w + cx;
            if (visited[idx]) break;

            visited[idx] = 1;
            pts.push({ x: cx, y: cy });

            const next = getBestNeighbor(cx, cy, prevX, prevY);
            if (!next) break;

            prevX = cx;
            prevY = cy;
            cx = next.x;
            cy = next.y;
        }
        return pts;
    };

    const burnNeighbors = (path) => {
        for (let i = 0; i < path.length; i++) {
            const p = path[i];
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const nx = p.x + dx, ny = p.y + dy;
                    if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                        visited[ny * w + nx] = 1;
                    }
                }
            }
        }
    };

    let segments = [];

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (!isEdge(x, y) || visited[y * w + x]) continue;
            let nbs = getNeighbors(x, y).filter(n => !visited[n.y * w + n.x]);
            if (nbs.length === 1) {
                let path = traceDirection(x, y);
                if (path.length >= 8) {
                    segments.push(path);
                    burnNeighbors(path);
                }
            }
        }
    }

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (!isEdge(x, y) || visited[y * w + x]) continue;
            let path = traceDirection(x, y);
            if (path.length >= 8) {
                segments.push(path);
                burnNeighbors(path);
            }
        }
    }

    return segments;
}

function rdpSimplify(points, epsilon) {
    if (points.length < 3) return points.slice();
    const stack = [[0, points.length - 1]];
    const keep = new Array(points.length).fill(false);
    keep[0] = keep[points.length - 1] = true;
    while (stack.length) {
        const [start, end] = stack.pop();
        if (end - start <= 1) continue;
        let maxDist = 0, idx = start;
        const p1 = points[start], p2 = points[end];
        const dx = p2.x - p1.x, dy = p2.y - p1.y;
        const len = Math.hypot(dx, dy);
        for (let i = start + 1; i < end; i++) {
            const p = points[i];
            let dist;
            if (len < 0.001) dist = Math.hypot(p.x - p1.x, p.y - p1.y);
            else {
                const t = ((p.x - p1.x) * dx + (p.y - p1.y) * dy) / (len * len);
                if (t <= 0) dist = Math.hypot(p.x - p1.x, p.y - p1.y);
                else if (t >= 1) dist = Math.hypot(p.x - p2.x, p.y - p2.y);
                else {
                    const projx = p1.x + t * dx, projy = p1.y + t * dy;
                    dist = Math.hypot(p.x - projx, p.y - projy);
                }
            }
            if (dist > maxDist) { maxDist = dist; idx = i; }
        }
        if (maxDist > epsilon) {
            keep[idx] = true;
            stack.push([start, idx], [idx, end]);
        }
    }
    return points.filter((_, i) => keep[i]);
}

function segmentsToLines(segments, epsilon) {
    let allLines = [];
    for (let seg of segments) {
        if (seg.length < 2) continue;
        let simp = rdpSimplify(seg, epsilon);
        if (simp.length < 2) continue;
        for (let i = 0; i < simp.length - 1; i++) {
            allLines.push({ x1: simp[i].x, y1: simp[i].y, x2: simp[i + 1].x, y2: simp[i + 1].y });
        }
        const last = simp[simp.length - 1], first = simp[0];
        if (Math.hypot(last.x - first.x, last.y - first.y) < 5 && simp.length > 2) {
            allLines.push({ x1: last.x, y1: last.y, x2: first.x, y2: first.y });
        }
    }
    return allLines;
}

function findEpsilonForTarget(segments, targetLines, simplifyFactor) {
    if (segments.length === 0) return [];

    segments.sort((a, b) => b.length - a.length);

    let low = 0.2, high = 12.0;
    let bestLines = null, bestEps = low;
    for (let iter = 0; iter < 12; iter++) {
        const mid = (low + high) / 2;
        const lines = segmentsToLines(segments, mid * simplifyFactor);
        if (lines.length <= targetLines) {
            bestLines = lines;
            bestEps = mid;
            high = mid;
        } else {
            low = mid;
        }
        if (high - low < 0.1) break;
    }
    const finalEps = (bestEps + 0.05) * simplifyFactor;
    let final = segmentsToLines(segments, finalEps);

    if (final.length > targetLines) final = final.slice(0, targetLines);
    return final;
}

function smoothPathCoordinates(path, iterations = 3) {
    if (path.length < 3) return path;
    let result = path;

    for (let iter = 0; iter < iterations; iter++) {
        let temp = [{ x: result[0].x, y: result[0].y }];

        for (let i = 1; i < result.length - 1; i++) {
            temp.push({
                x: result[i - 1].x * 0.25 + result[i].x * 0.5 + result[i + 1].x * 0.25,
                y: result[i - 1].y * 0.25 + result[i].y * 0.5 + result[i + 1].y * 0.25
            });
        }

        temp.push({ x: result[result.length - 1].x, y: result[result.length - 1].y });
        result = temp;
    }
    return result;
}

function processMessage(data) {
    const { type, imageData, test, target, denoiseLevel, params } = data;

    if (type === 'auto_batch') {
        const { tests } = data;
        let w = imageData.width, h = imageData.height;
        let src = cv.matFromImageData(imageData);
        let gray = new cv.Mat();

        cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);
        if (denoiseLevel >= 1) cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);
        if (denoiseLevel >= 2) cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);

        for (const t of tests) {
            try {
                let edges = new cv.Mat();
                let low = t.low / t.sharp;
                let high = t.high / t.sharp;

                if (t.sharp > 1.2) {
                    low = Math.min(120, low * 1.2);
                    high = Math.min(200, high * 1.15);
                }

                cv.Canny(gray, edges, low, high, 3, false);

                let segments = extractPathsFromBinary(edges);

                let smoothedSegments = segments.map(seg => smoothPathCoordinates(seg, 8));
                let lines = smoothedSegments.length > 0 ? findEpsilonForTarget(smoothedSegments, target, t.simp) : [];
                self.postMessage({
                    type: 'auto_result',
                    testId: t.id,
                    linesCount: lines.length,
                    lines: lines,
                    params: t
                });

                edges.delete();
            } catch (error) {
                self.postMessage({ type: 'auto_result', testId: t.id, linesCount: 0, lines: [], error: error.message, params: t });
            }
        }
        src.delete(); gray.delete();
        self.postMessage({ type: 'auto_done' });
    }

    else if (type === 'process' && params) {
        try {
            let src = cv.matFromImageData(imageData);
            let gray = new cv.Mat();
            cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);

            if (params.denoiseLevel >= 1) cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);
            if (params.denoiseLevel >= 2) cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);

            let low = params.low / params.sharpness;
            let high = params.high / params.sharpness;

            let edges = new cv.Mat();
            cv.Canny(gray, edges, low, high, 3, false);


            let segments = extractPathsFromBinary(edges);
            let smoothedSegments = segments.map(seg => smoothPathCoordinates(seg, 8));
            let lines = smoothedSegments.length > 0 ? findEpsilonForTarget(smoothedSegments, params.target, params.simplifyFactor) : [];

            self.postMessage({ lines: lines, linesCount: lines.length });

            src.delete(); gray.delete(); edges.delete();
        } catch (error) {
            self.postMessage({ lines: [], linesCount: 0, error: error.message });
        }
    }

    else if (type === 'process_quads' && params) {
        try {
            if (params.smoothMode) {
                const result = buildSmoothQuadsForLimit(imageData, params);
                self.postMessage({
                    quads: result.quads,
                    quadsCount: result.quads.length,
                    outWidth: result.w,
                    outHeight: result.h,
                    isAutoOptimized: result.isAutoOptimized,
                    isSmooth: true
                });
            } else {
                const result = buildQuadsForLimit(imageData, params);
                self.postMessage({
                    quads: result.rects,
                    quadsCount: result.rects.length,
                    outWidth: result.w,
                    outHeight: result.h,
                    isAutoOptimized: result.isAutoOptimized
                });
            }
        } catch (error) {
            self.postMessage({ quads: [], quadsCount: 0, error: error.message });
        }
    }

    else if (type === 'auto_batch_quads') {
        const { tests, target, ignoreTransparency } = data;

        for (const t of tests) {
            try {
                const result = buildQuadsForLimit(imageData, {
                    maxQuads: target,
                    blurRadius: t.blur,
                    threshold: t.thresh,
                    denoiseEnabled: true,
                    ignoreTransparency: !!ignoreTransparency
                });

                let singleCount = 0;
                for (const r of result.rects) {
                    if (r.w === 1 && r.h === 1) singleCount++;
                }

                self.postMessage({
                    type: 'auto_result_quads',
                    testId: t.id,
                    quadsCount: result.rects.length,
                    singleCount: singleCount,
                    isAutoOptimized: result.isAutoOptimized,
                    params: t
                });
            } catch (error) {
                self.postMessage({
                    type: 'auto_result_quads',
                    testId: t.id,
                    quadsCount: 0,
                    singleCount: 0,
                    isAutoOptimized: false,
                    error: error.message,
                    params: t
                });
            }
        }

        self.postMessage({ type: 'auto_done_quads' });
    }
}

function boxBlurQuads(src, w, h, r) {
    if (r <= 0) return new Float32Array(src);
    const dst = new Float32Array(w * h);
    const temp = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
        let sum = 0;
        const yOffset = y * w;
        for (let x = -r; x <= r; x++) {
            const px = Math.min(w - 1, Math.max(0, x));
            sum += src[yOffset + px];
        }
        for (let x = 0; x < w; x++) {
            temp[yOffset + x] = sum / (2 * r + 1);
            const removePx = Math.max(0, x - r);
            const addPx = Math.min(w - 1, x + r + 1);
            sum += src[yOffset + addPx] - src[yOffset + removePx];
        }
    }

    for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let y = -r; y <= r; y++) {
            const py = Math.min(h - 1, Math.max(0, y));
            sum += temp[py * w + x];
        }
        for (let y = 0; y < h; y++) {
            dst[y * w + x] = sum / (2 * r + 1);
            const removePy = Math.max(0, y - r);
            const addPy = Math.min(h - 1, y + r + 1);
            sum += temp[addPy * w + x] - temp[removePy * w + x];
        }
    }
    return dst;
}

function resampleImageData(imageData, targetW, targetH) {
    const { width: srcW, height: srcH, data: srcData } = imageData;

    if (targetW === srcW && targetH === srcH) {
        return srcData;
    }

    if (typeof OffscreenCanvas !== 'undefined') {
        const srcCanvas = new OffscreenCanvas(srcW, srcH);
        const srcCtx = srcCanvas.getContext('2d');
        srcCtx.putImageData(new ImageData(new Uint8ClampedArray(srcData), srcW, srcH), 0, 0);

        const dstCanvas = new OffscreenCanvas(targetW, targetH);
        const dstCtx = dstCanvas.getContext('2d');
        dstCtx.drawImage(srcCanvas, 0, 0, targetW, targetH);

        return dstCtx.getImageData(0, 0, targetW, targetH).data;
    }

    const out = new Uint8ClampedArray(targetW * targetH * 4);
    const scaleX = srcW / targetW;
    const scaleY = srcH / targetH;
    for (let y = 0; y < targetH; y++) {
        const sy = Math.min(srcH - 1, Math.floor(y * scaleY));
        for (let x = 0; x < targetW; x++) {
            const sx = Math.min(srcW - 1, Math.floor(x * scaleX));
            const srcIdx = (sy * srcW + sx) * 4;
            const dstIdx = (y * targetW + x) * 4;
            out[dstIdx] = srcData[srcIdx];
            out[dstIdx + 1] = srcData[srcIdx + 1];
            out[dstIdx + 2] = srcData[srcIdx + 2];
            out[dstIdx + 3] = srcData[srcIdx + 3];
        }
    }
    return out;
}

function buildGridAndRectsQuads(imageData, targetW, targetH, cleanNoise, blurRadius, threshold, ignoreTransparency) {
    const mask = buildBinaryMaskFlat(imageData, targetW, targetH, blurRadius, threshold, cleanNoise, ignoreTransparency);

    const rects = [];
    const visited = [];
    for (let y = 0; y < targetH; y++) {
        visited[y] = new Uint8Array(targetW);
    }

    for (let y = 0; y < targetH; y++) {
        const rowOffset = y * targetW;
        for (let x = 0; x < targetW; x++) {
            if (mask[rowOffset + x] === 1 && !visited[y][x]) {
                let width = 0;
                while (x + width < targetW && mask[rowOffset + x + width] === 1 && !visited[y][x + width]) {
                    width++;
                }

                let height = 1;
                while (y + height < targetH) {
                    let canExtend = true;
                    const nextRowOffset = (y + height) * targetW;
                    for (let k = 0; k < width; k++) {
                        if (mask[nextRowOffset + x + k] !== 1 || visited[y + height][x + k]) {
                            canExtend = false;
                            break;
                        }
                    }
                    if (canExtend) height++;
                    else break;
                }

                for (let dy = 0; dy < height; dy++) {
                    for (let dx = 0; dx < width; dx++) {
                        visited[y + dy][x + dx] = 1;
                    }
                }

                rects.push({ x, y, w: width, h: height });
            }
        }
    }

    return rects;
}

function buildBinaryMaskFlat(imageData, w, h, blurRadius, threshold, cleanNoise, ignoreTransparency) {
    const resampledData = resampleImageData(imageData, w, h);
    const data = resampledData;
    const gray = new Float32Array(w * h);
    const inverted = new Float32Array(w * h);

    for (let i = 0; i < data.length; i += 4) {
        let g = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (!ignoreTransparency) {
            const alpha = data[i + 3] / 255;
            g = g * alpha + 255 * (1 - alpha);
        }
        const idx = i / 4;
        gray[idx] = g;
        inverted[idx] = 255 - g;
    }

    const blurredInverted = boxBlurQuads(inverted, w, h, blurRadius);
    const mask = new Uint8Array(w * h);

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const idx = y * w + x;
            const g = gray[idx];
            const b = blurredInverted[idx];
            let val;
            const denom = 255 - b;
            if (denom <= 0) {
                val = (g < 128) ? 0 : 255;
            } else {
                val = (g * 255) / denom;
            }
            mask[idx] = (val < threshold || g < 20) ? 1 : 0;
        }
    }

    if (cleanNoise) {
        const out = new Uint8Array(mask);
        for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
                const idx = y * w + x;
                if (mask[idx] === 1) {
                    const n = mask[idx - w] + mask[idx + w] + mask[idx - 1] + mask[idx + 1];
                    if (n === 0) out[idx] = 0;
                }
            }
        }
        return out;
    }

    return mask;
}

const CLIPPER_SCALE = 1000;

function unionPotracePolygonsToTree(polygons) {
    const ClipperLib = self.ClipperLib;
    const clipper = new ClipperLib.Clipper();
    for (const poly of polygons) {
        if (poly.length < 3) continue;
        const path = poly.map(p => ({ X: Math.round(p.x * CLIPPER_SCALE), Y: Math.round(p.y * CLIPPER_SCALE) }));
        clipper.AddPath(path, ClipperLib.PolyType.ptSubject, true);
    }
    const polytree = new ClipperLib.PolyTree();
    clipper.Execute(ClipperLib.ClipType.ctUnion, polytree, ClipperLib.PolyFillType.pftEvenOdd, ClipperLib.PolyFillType.pftEvenOdd);
    return polytree;
}

function clipperPathToPoints(clipperPath) {
    return clipperPath.map(p => ({ x: p.X / CLIPPER_SCALE, y: p.Y / CLIPPER_SCALE }));
}

function collectOuterGroupsFromTree(node, groups) {
    for (const child of node.m_Childs) {
        if (!child.IsHole()) {
            const holePts = [];
            for (const grandchild of child.m_Childs) {
                if (grandchild.IsHole()) holePts.push(clipperPathToPoints(grandchild.m_polygon));
            }
            groups.push({ outer: clipperPathToPoints(child.m_polygon), holes: holePts });
        }
        collectOuterGroupsFromTree(child, groups);
    }
    return groups;
}

function cleanZeroLengthEdges(pts, tol) {
    const out = [];
    for (const p of pts) {
        if (out.length === 0 || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) > tol) out.push(p);
    }
    if (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= tol) out.pop();
    return out;
}

function ensurePolygonOrientation(pts, ccw) {
    let area = 0;
    for (let i = 0; i < pts.length; i++) { const j = (i + 1) % pts.length; area += pts[i].x * pts[j].y - pts[j].x * pts[i].y; }
    if ((area > 0 && !ccw) || (area < 0 && ccw)) pts.reverse();
}

function triangulateSmoothPolygon(outer, holes) {
    if (!earcutTriangulate) {
        console.error('Earcut is not loaded');
        return [];
    }

    if (!outer || outer.length < 3) {
        return [];
    }

    function cleanRing(ring) {
        const result = [];

        for (const p of ring) {
            if (
                result.length === 0 ||
                Math.hypot(
                    p.x - result[result.length - 1].x,
                    p.y - result[result.length - 1].y
                ) > 1e-8
            ) {
                result.push({
                    x: p.x,
                    y: p.y
                });
            }
        }

        if (
            result.length > 1 &&
            Math.hypot(
                result[0].x - result[result.length - 1].x,
                result[0].y - result[result.length - 1].y
            ) <= 1e-8
        ) {
            result.pop();
        }

        return result;
    }

    function signedArea(ring) {
        let area = 0;

        for (let i = 0; i < ring.length; i++) {
            const j = (i + 1) % ring.length;

            area +=
                ring[i].x * ring[j].y -
                ring[j].x * ring[i].y;
        }

        return area * 0.5;
    }

    function cross(a, b, c) {
        return (
            (b.x - a.x) * (c.y - a.y) -
            (b.y - a.y) * (c.x - a.x)
        );
    }

    function samePoint(a, b) {
        return (
            Math.abs(a.x - b.x) <= 1e-8 &&
            Math.abs(a.y - b.y) <= 1e-8
        );
    }

    function makeTriangleQuad(a, b, c) {
        return [
            a,
            b,
            c,
            c
        ];
    }

    function rebuildQuad(t1, t2, points) {
        const ids = new Set([
            t1[0],
            t1[1],
            t1[2],
            t2[0],
            t2[1],
            t2[2]
        ]);

        if (ids.size !== 4) {
            return null;
        }

        const quad = [...ids].map(id => points[id]);

        let cx = 0;
        let cy = 0;

        for (const p of quad) {
            cx += p.x;
            cy += p.y;
        }

        cx /= 4;
        cy /= 4;

        quad.sort(
            (a, b) =>
                Math.atan2(a.y - cy, a.x - cx) -
                Math.atan2(b.y - cy, b.x - cx)
        );

        for (let i = 0; i < 4; i++) {
            const cr = cross(
                quad[i],
                quad[(i + 1) % 4],
                quad[(i + 2) % 4]
            );

            if (cr <= 1e-10) {
                return null;
            }
        }

        return quad;
    }

    const outerRing = cleanRing(outer);

    if (outerRing.length < 3) {
        return [];
    }

    const holeRings = [];

    if (Array.isArray(holes)) {
        for (const hole of holes) {
            const ring = cleanRing(hole);

            if (ring.length >= 3) {
                holeRings.push(ring);
            }
        }
    }

    const points = [];
    const vertices = [];
    const holeIndices = [];

    for (const p of outerRing) {
        points.push(p);
        vertices.push(p.x, p.y);
    }

    let offset = outerRing.length;

    for (const hole of holeRings) {
        holeIndices.push(offset);

        for (const p of hole) {
            points.push(p);
            vertices.push(p.x, p.y);
        }

        offset += hole.length;
    }

    if (points.length < 3) {
        return [];
    }

    let triangleIndices;

    try {
        triangleIndices = earcutTriangulate(
            vertices,
            holeIndices,
            2
        );
        const refineFn = self.earcut?.refine;
        if (refineFn && triangleIndices && triangleIndices.length) {
            refineFn(triangleIndices, vertices, 2);
        }
    } catch (error) {
        console.error('Earcut triangulation failed:', error);
        return [];
    }

    if (!triangleIndices || triangleIndices.length < 3) {
        return [];
    }

    const triangles = [];

    for (let i = 0; i + 2 < triangleIndices.length; i += 3 ) {
        const a = triangleIndices[i];
        const b = triangleIndices[i + 1];
        const c = triangleIndices[i + 2];

        if (
            a < 0 ||
            b < 0 ||
            c < 0 ||
            a >= points.length ||
            b >= points.length ||
            c >= points.length
        ) {
            continue;
        }

        const p0 = points[a];
        const p1 = points[b];
        const p2 = points[c];

        if (
            samePoint(p0, p1) ||
            samePoint(p1, p2) ||
            samePoint(p2, p0)
        ) {
            continue;
        }

        if (
            Math.abs(
                cross(p0, p1, p2)
            ) <= 1e-10
        ) {
            continue;
        }

        triangles.push([a, b, c]);
    }

    if (triangles.length === 0) {
        return [];
    }

    function edgeKey(a, b) {
        return a < b
            ? a + ':' + b
            : b + ':' + a;
    }

    const edgeMap = new Map();

    function addEdge(a, b, triangleIndex) {
        const key = edgeKey(a, b);

        let list = edgeMap.get(key);

        if (!list) {
            list = [];
            edgeMap.set(key, list);
        }

        list.push(triangleIndex);
    }

    for (let i = 0; i < triangles.length; i++) {
        const t = triangles[i];

        addEdge(t[0], t[1], i);
        addEdge(t[1], t[2], i);
        addEdge(t[2], t[0], i);
    }

    const adj = Array.from({ length: triangles.length }, () => []);
    const quadPairs = new Map();

    for (let i = 0; i < triangles.length; i++) {
        const t = triangles[i];
        const candidates = new Set();
        for (const [a, b] of [
            [t[0], t[1]],
            [t[1], t[2]],
            [t[2], t[0]]
        ]) {
            const list = edgeMap.get(edgeKey(a, b));
            if (!list) continue;
            for (const j of list) {
                if (j > i) candidates.add(j);
            }
        }

        for (const j of candidates) {
            const quad = rebuildQuad(
                triangles[i],
                triangles[j],
                points
            );
            if (!quad) continue;

            const t2 = triangles[j];
            let triArea1 = Math.abs(cross(points[t[0]], points[t[1]], points[t[2]])) * 0.5;
            let triArea2 = Math.abs(cross(points[t2[0]], points[t2[1]], points[t2[2]])) * 0.5;
            let quadArea = 0;
            for (let k = 0; k < 4; k++) {
                const p = quad[k];
                const q = quad[(k + 1) % 4];
                quadArea += p.x * q.y - q.x * p.y;
            }
            quadArea = Math.abs(quadArea * 0.5);

            const expectedArea = triArea1 + triArea2;
            const tolerance = Math.max(1e-6, expectedArea * 1e-5);
            if (Math.abs(quadArea - expectedArea) <= tolerance) {
                adj[i].push(j);
                adj[j].push(i);
                quadPairs.set(i + ':' + j, quad);
            }
        }
    }

    const match = new Int32Array(triangles.length).fill(-1);
    const vis = new Uint8Array(triangles.length);

    function dfs(u) {
        for (const v of adj[u]) {
            if (vis[v]) continue;
            vis[v] = 1;
            if (match[v] < 0 || dfs(match[v])) {
                match[v] = u;
                match[u] = v;
                return true;
            }
        }
        return false;
    }

    for (let u = 0; u < triangles.length; u++) {
        if (match[u] < 0) {
            for (const v of adj[u]) {
                if (match[v] < 0) {
                    match[u] = v;
                    match[v] = u;
                    break;
                }
            }
        }
    }
    for (let u = 0; u < triangles.length; u++) {
        if (match[u] < 0) {
            vis.fill(0);
            dfs(u);
        }
    }

    const quads = [];
    const used = new Uint8Array(triangles.length);
    for (let i = 0; i < triangles.length; i++) {
        if (used[i]) continue;
        const j = match[i];
        if (j > i) {
            quads.push(quadPairs.get(i + ':' + j));
            used[i] = 1;
            used[j] = 1;
        } else if (j < 0) {
            quads.push(
                makeTriangleQuad(
                    points[triangles[i][0]],
                    points[triangles[i][1]],
                    points[triangles[i][2]]
                )
            );
            used[i] = 1;
        }
    }

    return quads;
}

function buildSmoothQuadsCore(imageData, w, h, blurRadius, threshold, cleanNoise, ignoreTransparency) {
    const mask = buildBinaryMaskFlat(imageData, w, h, blurRadius, threshold, cleanNoise, ignoreTransparency);

    if (!potracePlus || !potracePlus.Bitmap || !potracePlus.potraceGetPathList) {
        return [];
    }
    if (!self.ClipperLib) {
        return [];
    }

    const bmp = new potracePlus.Bitmap(w, h);
    bmp.data.set(mask);

    const { polygons } = potracePlus.potraceGetPathList(bmp, {
        turnpolicy: 'minority',
        turdsize: 2,
        optcurve: true,
        alphamax: 1,
        opttolerance: 0.4,
        getPolygon: true
    });

    if (!polygons || polygons.length === 0) return [];

    const tree = unionPotracePolygonsToTree(polygons);
    const groups = collectOuterGroupsFromTree(tree, []);

    let quads = [];

    for (const g of groups) {
        if (!g.outer || g.outer.length < 3) {
            continue;
        }

        const groupQuads = triangulateSmoothPolygon(
            g.outer,
            g.holes || []
        );

        for (const q of groupQuads) {
            quads.push(q);
        }
    }

    return quads;
}

function buildSmoothQuadsForLimit(imageData, params) {
    const origW = imageData.width;
    const origH = imageData.height;
    const maxQuadsLimit = params.maxQuads;
    const blurRadius = params.blurRadius;
    const threshold = params.threshold;
    const denoiseEnabled = params.denoiseEnabled;
    const ignoreTransparency = !!params.ignoreTransparency;

    let quads = buildSmoothQuadsCore(imageData, origW, origH, blurRadius, threshold, denoiseEnabled, ignoreTransparency);
    let isAutoOptimized = false;

    let currentW = origW, currentH = origH;
    let attempts = 0;
    while (quads.length > maxQuadsLimit && attempts < 8) {
        isAutoOptimized = true;
        const factor = Math.sqrt(maxQuadsLimit / quads.length) * 0.95;
        currentW = Math.max(64, Math.floor(currentW * factor));
        currentH = Math.max(64, Math.floor(currentH * factor));
        quads = buildSmoothQuadsCore(imageData, currentW, currentH, blurRadius, threshold, denoiseEnabled, ignoreTransparency);
        attempts++;
    }

    return { quads, w: currentW, h: currentH, isAutoOptimized };
}

function buildQuadsForLimit(imageData, params) {
    const origW = imageData.width;
    const origH = imageData.height;
    const maxQuadsLimit = params.maxQuads;
    const blurRadius = params.blurRadius;
    const threshold = params.threshold;
    const denoiseEnabled = params.denoiseEnabled;
    const ignoreTransparency = !!params.ignoreTransparency;

    let currentW = origW;
    let currentH = origH;
    let rects = buildGridAndRectsQuads(imageData, currentW, currentH, denoiseEnabled, blurRadius, threshold, ignoreTransparency);
    let isAutoOptimized = false;

    let attempts = 0;
    while (rects.length > maxQuadsLimit && attempts < 10) {
        isAutoOptimized = true;

        const factor = Math.sqrt(maxQuadsLimit / rects.length) * 0.95;
        currentW = Math.max(32, Math.floor(currentW * factor));
        currentH = Math.max(32, Math.floor(currentH * factor));

        rects = buildGridAndRectsQuads(imageData, currentW, currentH, denoiseEnabled, blurRadius, threshold, ignoreTransparency);
        attempts++;
    }

    return { rects, w: currentW, h: currentH, isAutoOptimized };
}

function extractPathsFromBinary(edgesMat) {
    let w = edgesMat.cols;
    let h = edgesMat.rows;
    let data = edgesMat.data;
    let visited = new Uint8Array(w * h);
    let paths = [];

    function getNeighbors(cx, cy) {
        let nbs = [];
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                let nx = cx + dx;
                let ny = cy + dy;
                if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                    let idx = ny * w + nx;
                    if (data[idx] > 0 && visited[idx] === 0) {
                        nbs.push({ x: nx, y: ny, idx: idx });
                    }
                }
            }
        }
        return nbs;
    }

    function lookAhead(startNeighbor, cx, cy, prevX, prevY) {
        let localVisited = new Set();
        localVisited.add(startNeighbor.idx);

        let pathIndices = [startNeighbor.idx];
        let current = startNeighbor;
        let pX = cx;
        let pY = cy;

        let steps = 1;
        let maxSteps = 5;

        let firstDot = 1.0;
        if (prevX !== null && prevY !== null) {
            let dx1 = cx - prevX;
            let dy1 = cy - prevY;
            let len1 = Math.hypot(dx1, dy1) || 1;

            let dx2 = startNeighbor.x - cx;
            let dy2 = startNeighbor.y - cy;
            let len2 = Math.hypot(dx2, dy2) || 1;

            firstDot = (dx1 / len1) * (dx2 / len2) + (dy1 / len1) * (dy2 / len2);
        }

        while (steps < maxSteps) {
            let nbs = [];
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    if (dx === 0 && dy === 0) continue;
                    let nx = current.x + dx;
                    let ny = current.y + dy;
                    if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                        let idx = ny * w + nx;
                        if (data[idx] > 0 && visited[idx] === 0 && !localVisited.has(idx)) {
                            nbs.push({ x: nx, y: ny, idx: idx });
                        }
                    }
                }
            }

            if (nbs.length === 0) break;

            let nextN = nbs[0];
            if (nbs.length > 1) {
                let ldx = current.x - pX;
                let ldy = current.y - pY;
                let llen = Math.hypot(ldx, ldy) || 1;

                let bestScore = -Infinity;
                for (let n of nbs) {
                    let ndx = n.x - current.x;
                    let ndy = n.y - current.y;
                    let nlen = Math.hypot(ndx, ndy) || 1;
                    let score = (ldx / llen) * (ndx / nlen) + (ldy / llen) * (ndy / nlen);
                    if (score > bestScore) {
                        bestScore = score;
                        nextN = n;
                    }
                }
            }

            localVisited.add(nextN.idx);
            pathIndices.push(nextN.idx);
            pX = current.x;
            pY = current.y;
            current = nextN;
            steps++;
        }

        return {
            length: steps,
            path: pathIndices,
            dotProduct: firstDot
        };
    }

    function processJunctionAndGetBest(cx, cy, prevX, prevY, nbs) {
        if (nbs.length === 1) return nbs[0];

        let bestN = null;
        let bestScore = -Infinity;
        let evaluations = [];

        for (let n of nbs) {
            let evalResult = lookAhead(n, cx, cy, prevX, prevY);
            evaluations.push({ neighbor: n, eval: evalResult });

            let score = evalResult.length + (evalResult.dotProduct + 1.0) * 0.2;

            if (score > bestScore) {
                bestScore = score;
                bestN = n;
            }
        }

        for (let ev of evaluations) {
            if (ev.neighbor.idx !== bestN.idx) {
                if (ev.eval.length < 4) {
                    for (let idx of ev.eval.path) {
                        visited[idx] = 1;
                    }
                }
            }
        }

        return bestN;
    }

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let startIdx = y * w + x;
            if (data[startIdx] > 0 && visited[startIdx] === 0) {
                let path = [{ x: x, y: y }];
                visited[startIdx] = 1;

                let currX = x, currY = y;
                let prevX = null, prevY = null;
                while (true) {
                    let nbs = getNeighbors(currX, currY);
                    if (nbs.length === 0) break;

                    let next = processJunctionAndGetBest(currX, currY, prevX, prevY, nbs);
                    visited[next.idx] = 1;
                    path.push({ x: next.x, y: next.y });

                    prevX = currX; prevY = currY;
                    currX = next.x; currY = next.y;
                }

                currX = x; currY = y;
                prevX = path.length > 1 ? path[1].x : null;
                prevY = path.length > 1 ? path[1].y : null;

                let backPath = [];
                while (true) {
                    let nbs = getNeighbors(currX, currY);
                    if (nbs.length === 0) break;

                    let next = processJunctionAndGetBest(currX, currY, prevX, prevY, nbs);
                    visited[next.idx] = 1;
                    backPath.push({ x: next.x, y: next.y });

                    prevX = currX; prevY = currY;
                    currX = next.x; currY = next.y;
                }

                if (backPath.length > 0) {
                    backPath.reverse();
                    path = backPath.concat(path);
                }

                let pathLength = 0;
                for (let i = 1; i < path.length; i++) {
                    pathLength += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
                }

                if (pathLength >= 7.0) {
                    paths.push(path);
                }
            }
        }
    }
    return paths;
}

function runTextColorGeneration(imageData, params) {
    const W = imageData.width;
    const H = imageData.height;
    const targetData = imageData.data;
    const N = W * H;

    const targetBudget = Math.max(1, parseInt(params.budget, 10) || 4000);
    const edgeSensitivity = Math.max(0.1, parseFloat(params.edgeSensitivity) || 1.0);
    const clampToRect = params.clampToRect !== false;
    const yieldInterval = 100;

    let hasAlpha = false;
    for (let y = 0; y < H; y += 2) {
        for (let x = 0; x < W; x += 2) {
            if (targetData[(y * W + x) * 4 + 3] < 240) {
                hasAlpha = true;
                break;
            }
        }
        if (hasAlpha) break;
    }

    const ALPHA_THRESHOLD = 96;
    const solidMask = new Uint8Array(N);
    const solidPixels = [];
    const targetR = new Uint8Array(N);
    const targetG = new Uint8Array(N);
    const targetB = new Uint8Array(N);
    const targetA = new Uint8Array(N);
    const targetSq = new Int32Array(N);
    for (let i = 0; i < N; i++) {
        const i4 = i * 4;
        const r = targetData[i4], g = targetData[i4 + 1], b = targetData[i4 + 2], a = targetData[i4 + 3];
        targetR[i] = r;
        targetG[i] = g;
        targetB[i] = b;
        targetA[i] = a;
        targetSq[i] = r * r + g * g + b * b;
        const isSolid = (!hasAlpha || a >= ALPHA_THRESHOLD) ? 1 : 0;
        solidMask[i] = isSolid;
        if (isSolid) solidPixels.push(i);
    }

    if (solidPixels.length === 0) {
        self.postMessage({ type: 'done', elements: [], count: 0 });
        return;
    }

    const curR = new Float32Array(N);
    const curG = new Float32Array(N);
    const curB = new Float32Array(N);
    const covFlag = new Uint8Array(N);
    const UNCOV_ERR_BASE = 55000;
    const errBuf = new Float32Array(N);
    for (let i = 0; i < N; i++) {
        errBuf[i] = solidMask[i] ? UNCOV_ERR_BASE : 0;
    }

    let exactDistMap = null;
    if (hasAlpha) {
        const INF = 1e9;
        const maxDim = Math.max(W, H);
        const f = new Float32Array(maxDim), d = new Float32Array(maxDim);
        const v = new Int32Array(maxDim), z = new Float32Array(maxDim + 1);
        const gridD = new Float32Array(N);

        function edt1d(len) {
            let k = 0;
            v[0] = 0; z[0] = -INF; z[1] = INF;
            for (let q = 1; q < len; q++) {
                let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
                while (s <= z[k]) {
                    k--;
                    s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
                }
                k++; v[k] = q; z[k] = s; z[k + 1] = INF;
            }
            k = 0;
            for (let q = 0; q < len; q++) {
                while (z[k + 1] < q) k++;
                const dq = q - v[k];
                d[q] = dq * dq + f[v[k]];
            }
        }

        for (let x = 0; x < W; x++) {
            for (let y = 0; y < H; y++) f[y] = solidMask[y * W + x] ? INF : 0;
            edt1d(H);
            for (let y = 0; y < H; y++) gridD[y * W + x] = d[y];
        }
        for (let y = 0; y < H; y++) {
            const row = y * W;
            for (let x = 0; x < W; x++) f[x] = gridD[row + x];
            edt1d(W);
            for (let x = 0; x < W; x++) gridD[row + x] = Math.sqrt(d[x]);
        }
        exactDistMap = gridD;
    }

    const edgePixels = [];
    const lum = (idx) => (targetR[idx] * 77 + targetG[idx] * 150 + targetB[idx] * 29) >> 8;
    for (let y = 1; y < H - 1; y++) {
        const rowAbove = (y - 1) * W, rowCurr = y * W, rowBelow = (y + 1) * W;
        for (let x = 1; x < W - 1; x++) {
            const pIdx = rowCurr + x;
            if (hasAlpha && !solidMask[pIdx]) continue;
            const cLum = lum(pIdx);
            const sLum = (pi) => (!hasAlpha || solidMask[pi]) ? lum(pi) : cLum;
            const gx = (sLum(rowAbove + x + 1) + 2 * sLum(rowCurr + x + 1) + sLum(rowBelow + x + 1)) -
                       (sLum(rowAbove + x - 1) + 2 * sLum(rowCurr + x - 1) + sLum(rowBelow + x - 1));
            const gy = (sLum(rowBelow + x - 1) + 2 * sLum(rowBelow + x) + sLum(rowBelow + x + 1)) -
                       (sLum(rowAbove + x - 1) + 2 * sLum(rowAbove + x) + sLum(rowAbove + x + 1));
            if (((Math.abs(gx) + Math.abs(gy)) >> 2) > 25) edgePixels.push(pIdx);
        }
    }

    const TILE = 16;
    const tW = Math.ceil(W / TILE), tH = Math.ceil(H / TILE), numTiles = tW * tH;
    const tileErr = new Float64Array(numTiles);
    let totalTileErr = 0;

    function recomputeTileErr(tx, ty) {
        const tid = ty * tW + tx, old = tileErr[tid];
        const x0 = tx * TILE, x1 = Math.min(W, x0 + TILE);
        const y0 = ty * TILE, y1 = Math.min(H, y0 + TILE);
        let sum = 0;
        for (let y = y0; y < y1; y++) {
            const row = y * W;
            for (let x = x0; x < x1; x++) sum += errBuf[row + x];
        }
        tileErr[tid] = sum;
        totalTileErr += (sum - old);
    }

    for (let ty = 0; ty < tH; ty++) {
        for (let tx = 0; tx < tW; tx++) recomputeTileErr(tx, ty);
    }

    function sampleErrorPixel() {
        if (totalTileErr <= 0) return solidPixels[(Math.random() * solidPixels.length) | 0];
        let target = Math.random() * totalTileErr, chosenTile = numTiles - 1;
        for (let t = 0; t < numTiles; t++) {
            target -= tileErr[t];
            if (target <= 0) { chosenTile = t; break; }
        }
        const tx = chosenTile % tW, ty = (chosenTile / tW) | 0;
        const x0 = tx * TILE, x1 = Math.min(W, x0 + TILE);
        const y0 = ty * TILE, y1 = Math.min(H, y0 + TILE);

        if (Math.random() < 0.55) {
            let bestP = -1, bestE = -1;
            for (let y = y0; y < y1; y++) {
                const row = y * W;
                for (let x = x0; x < x1; x++) {
                    const p = row + x;
                    if (solidMask[p] && errBuf[p] > bestE) { bestE = errBuf[p]; bestP = p; }
                }
            }
            if (bestP >= 0) return bestP;
        }
        let tSum = tileErr[chosenTile] * Math.random(), lastValid = -1;
        for (let y = y0; y < y1; y++) {
            const row = y * W;
            for (let x = x0; x < x1; x++) {
                const p = row + x;
                if (!solidMask[p]) continue;
                lastValid = p;
                tSum -= errBuf[p];
                if (tSum <= 0) return p;
            }
        }
        return lastValid >= 0 ? lastValid : solidPixels[(Math.random() * solidPixels.length) | 0];
    }

    const margin = hasAlpha ? 0.35 : Math.max(2, Math.floor(Math.min(W, H) * 0.01));

    function getMaxAllowedRadiusFloat(cx, cy, currentMaxR) {
        let limit = currentMaxR;
        if (clampToRect) {
            limit = Math.min(limit, cx + margin, (W - cx) + margin, cy + margin, (H - cy) + margin);
        }
        if (hasAlpha && exactDistMap) {
            const px = Math.max(0, Math.min(W - 1, Math.floor(cx)));
            const py = Math.max(0, Math.min(H - 1, Math.floor(cy)));
            const d = exactDistMap[py * W + px];
            const shift = Math.hypot(cx - (px + 0.5), cy - (py + 0.5));
            const effD = Math.max(0, d - shift);
            const alphaLimit = effD <= 3.5
                ? effD + 0.35
                : Math.max(3.85, effD - Math.min(4.2, 0.40 + (effD - 3.5) * 0.07));
            limit = Math.min(limit, alphaLimit);
        }
        return Math.max(0.75, limit);
    }

    function getWtCoreRadius(r) {
        return r <= 1.3 ? Math.max(0.75, r * 0.86) : Math.max(0.95, r * 0.88 - 0.14);
    }

    const maxSweepR = 40;
    const ringDx = new Array(maxSweepR + 1), ringDy = new Array(maxSweepR + 1);
    const tempBuckets = Array.from({ length: maxSweepR + 1 }, () => []);
    for (let dy = -maxSweepR; dy <= maxSweepR; dy++) {
        for (let dx = -maxSweepR; dx <= maxSweepR; dx++) {
            const d = Math.ceil(Math.sqrt(dx * dx + dy * dy));
            if (d <= maxSweepR) tempBuckets[d].push(dx, dy);
        }
    }
    for (let r = 0; r <= maxSweepR; r++) {
        const b = tempBuckets[r], len = b.length >> 1;
        const dxs = new Int16Array(len), dys = new Int16Array(len);
        for (let i = 0; i < len; i++) { dxs[i] = b[i * 2]; dys[i] = b[i * 2 + 1]; }
        ringDx[r] = dxs; ringDy[r] = dys;
    }

    function evaluateLargeCircle(px, py, rad, uncovErr) {
        const ir = Math.ceil(rad), step = 2;
        const y0 = Math.max(0, py - ir), y1 = Math.min(H - 1, py + ir);
        const x0 = Math.max(0, px - ir), x1 = Math.min(W - 1, px + ir);
        const r2 = rad * rad;
        let sumT_R = 0, sumT_G = 0, sumT_B = 0, sumC2_2TC = 0, count = 0, trans = 0;
        for (let y = y0; y <= y1; y += step) {
            const dy2 = (y - py) * (y - py), row = y * W;
            for (let x = x0; x <= x1; x += step) {
                if ((x - px) * (x - px) + dy2 <= r2) {
                    const pIdx = row + x;
                    if (hasAlpha && !solidMask[pIdx]) { trans++; continue; }
                    const tr = targetR[pIdx], tg = targetG[pIdx], tb = targetB[pIdx];
                    sumT_R += tr; sumT_G += tg; sumT_B += tb;
                    if (!covFlag[pIdx]) sumC2_2TC += uncovErr - targetSq[pIdx];
                    else {
                        const cr = curR[pIdx], cg = curG[pIdx], cb = curB[pIdx];
                        sumC2_2TC += (cr * cr - 2 * tr * cr) + (cg * cg - 2 * tg * cg) + (cb * cb - 2 * tb * cb);
                    }
                    count++;
                }
            }
        }
        if (count < 1 || (hasAlpha && trans > 0)) return -1e12;
        const weight = step * step;
        return (sumC2_2TC + (sumT_R * sumT_R + sumT_G * sumT_G + sumT_B * sumT_B) / count) * weight;
    }

    function evaluateBestRadiusAt(px, py, effMaxR, uncovErr) {
        if (effMaxR > maxSweepR) {
            const resFine = evaluateBestRadiusAt(px, py, maxSweepR, uncovErr);
            let bestR = resFine.r, bestE = resFine.energy;
            for (let r = maxSweepR + 8; r <= effMaxR; r += 8) {
                const e = evaluateLargeCircle(px, py, r, uncovErr);
                if (e > bestE) { bestE = e; bestR = r; }
            }
            return { r: bestR, energy: bestE };
        }

        const maxR = Math.floor(effMaxR);
        let sumT_R = 0, sumT_G = 0, sumT_B = 0, sumC2_2TC = 0, count = 0, transparentPixels = 0;
        let bestR = 1, bestEnergy = -1e12;

        {
            const pIdx = py * W + px;
            if (!hasAlpha || solidMask[pIdx]) {
                const tr = targetR[pIdx], tg = targetG[pIdx], tb = targetB[pIdx];
                sumT_R += tr; sumT_G += tg; sumT_B += tb;
                if (!covFlag[pIdx]) sumC2_2TC += uncovErr - targetSq[pIdx];
                else {
                    const cr = curR[pIdx], cg = curG[pIdx], cb = curB[pIdx];
                    sumC2_2TC += (cr * cr - 2 * tr * cr) + (cg * cg - 2 * tg * cg) + (cb * cb - 2 * tb * cb);
                }
                count++;
                bestEnergy = sumC2_2TC + (sumT_R * sumT_R + sumT_G * sumT_G + sumT_B * sumT_B);
                bestR = Math.min(0.78, effMaxR);
            } else {
                transparentPixels++;
            }
        }

        const canFast = (!hasAlpha && px >= maxR && px + maxR < W && py >= maxR && py + maxR < H);
        const penaltyPerTrans = hasAlpha ? 350 : 0;

        for (let r = 1; r <= maxR; r++) {
            const dxs = ringDx[r], dys = ringDy[r], len = dxs.length;
            if (canFast) {
                const base = py * W + px;
                for (let k = 0; k < len; k++) {
                    const pIdx = base + dys[k] * W + dxs[k];
                    const tr = targetR[pIdx], tg = targetG[pIdx], tb = targetB[pIdx];
                    sumT_R += tr; sumT_G += tg; sumT_B += tb;
                    if (!covFlag[pIdx]) sumC2_2TC += uncovErr - targetSq[pIdx];
                    else {
                        const cr = curR[pIdx], cg = curG[pIdx], cb = curB[pIdx];
                        sumC2_2TC += (cr * cr - 2 * tr * cr) + (cg * cg - 2 * tg * cg) + (cb * cb - 2 * tb * cb);
                    }
                    count++;
                }
            } else {
                for (let k = 0; k < len; k++) {
                    const x = px + dxs[k], y = py + dys[k];
                    if (x < 0 || x >= W || y < 0 || y >= H) continue;
                    const pIdx = y * W + x;
                    if (hasAlpha && !solidMask[pIdx]) { transparentPixels++; continue; }
                    const tr = targetR[pIdx], tg = targetG[pIdx], tb = targetB[pIdx];
                    sumT_R += tr; sumT_G += tg; sumT_B += tb;
                    if (!covFlag[pIdx]) sumC2_2TC += uncovErr - targetSq[pIdx];
                    else {
                        const cr = curR[pIdx], cg = curG[pIdx], cb = curB[pIdx];
                        sumC2_2TC += (cr * cr - 2 * tr * cr) + (cg * cg - 2 * tg * cg) + (cb * cb - 2 * tb * cb);
                    }
                    count++;
                }
            }
            if (count > 0) {
                const energy = sumC2_2TC + (sumT_R * sumT_R + sumT_G * sumT_G + sumT_B * sumT_B) / count - transparentPixels * penaltyPerTrans;
                if (energy > bestEnergy) { bestEnergy = energy; bestR = r; }
            }
        }
        return { r: bestR, energy: bestEnergy };
    }

    function paintAAIntoBuffer(cx, cy, rad, colR, colG, colB, updateTiles) {
        const ir = Math.ceil(rad + 1);
        const y0 = Math.max(0, Math.floor(cy) - ir), y1 = Math.min(H - 1, Math.ceil(cy) + ir);
        const x0 = Math.max(0, Math.floor(cx) - ir), x1 = Math.min(W - 1, Math.ceil(cx) + ir);
        const rIn = Math.max(0, rad - 0.5), rOut = rad + 0.5;
        const rIn2 = rIn * rIn, rOut2 = rOut * rOut;
        const rCov2 = rad > 6.0 ? (rad * 0.90) * (rad * 0.90) : rOut2;
        for (let y = y0; y <= y1; y++) {
            const dy = (y + 0.5) - cy, dy2 = dy * dy, row = y * W;
            for (let x = x0; x <= x1; x++) {
                const dx = (x + 0.5) - cx, d2 = dx * dx + dy2;
                if (d2 >= rOut2) continue;
                const p = row + x;
                if (hasAlpha && !solidMask[p]) continue;
                const a = d2 <= rIn2 ? 1.0 : Math.max(0, Math.min(1, rOut - Math.sqrt(d2)));
                const markCov = d2 <= rCov2 && (rad > 6.0 || a > 0.35);
                if (a >= 0.999 || !covFlag[p]) {
                    curR[p] = colR; curG[p] = colG; curB[p] = colB;
                    if (markCov) covFlag[p] = 1;
                } else {
                    const inv = 1 - a;
                    curR[p] = curR[p] * inv + colR * a;
                    curG[p] = curG[p] * inv + colG * a;
                    curB[p] = curB[p] * inv + colB * a;
                    if (markCov) covFlag[p] = 1;
                }
                const dr = targetR[p] - curR[p], dg = targetG[p] - curG[p], db = targetB[p] - curB[p];
                errBuf[p] = covFlag[p] ? (dr * dr + dg * dg + db * db) : UNCOV_ERR_BASE;
            }
        }
        if (updateTiles) {
            const tx0 = (x0 / TILE) | 0, tx1 = (x1 / TILE) | 0;
            const ty0 = (y0 / TILE) | 0, ty1 = (y1 / TILE) | 0;
            for (let ty = ty0; ty <= ty1; ty++) {
                for (let tx = tx0; tx <= tx1; tx++) recomputeTileErr(tx, ty);
            }
        }
    }

    function stampCircleAA(cx, cy, rad) {
        const ir = Math.ceil(rad + 1);
        const y0 = Math.max(0, Math.floor(cy) - ir), y1 = Math.min(H - 1, Math.ceil(cy) + ir);
        const x0 = Math.max(0, Math.floor(cx) - ir), x1 = Math.min(W - 1, Math.ceil(cx) + ir);
        const rIn = Math.max(0, rad - 0.5), rOut = rad + 0.5;
        const rIn2 = rIn * rIn, rOut2 = rOut * rOut;
        let sumW = 0, sumR = 0, sumG = 0, sumB = 0;
        for (let y = y0; y <= y1; y++) {
            const dy = (y + 0.5) - cy, dy2 = dy * dy, row = y * W;
            for (let x = x0; x <= x1; x++) {
                const dx = (x + 0.5) - cx, d2 = dx * dx + dy2;
                if (d2 >= rOut2) continue;
                const p = row + x;
                if (hasAlpha && !solidMask[p]) continue;
                const w = d2 <= rIn2 ? 1.0 : Math.max(0, Math.min(1, rOut - Math.sqrt(d2)));
                sumW += w; sumR += w * targetR[p]; sumG += w * targetG[p]; sumB += w * targetB[p];
            }
        }
        if (sumW <= 0) return null;
        const avgR = Math.max(0, Math.min(255, Math.round(sumR / sumW)));
        const avgG = Math.max(0, Math.min(255, Math.round(sumG / sumW)));
        const avgB = Math.max(0, Math.min(255, Math.round(sumB / sumW)));
        paintAAIntoBuffer(cx, cy, rad, avgR, avgG, avgB, true);
        return [avgR, avgG, avgB];
    }

    function makeElement(cx, cy, r, col) {
        return { cx, cy, rad: r, nx: cx / W, ny: cy / H, nr: r / W, r: col[0], g: col[1], b: col[2] };
    }

    let uncovPool = [];
    function refreshUncovPool() {
        uncovPool = [];
        for (let i = 0; i < solidPixels.length; i++) {
            const p = solidPixels[i];
            if (!covFlag[p]) uncovPool.push(p);
        }
    }

    const baseEdgeWeight = Math.min(0.45, 0.25 * edgeSensitivity);
    const maxLargeR = Math.min(80, Math.max(24, Math.floor(Math.min(W, H) * 0.18)));

    function runStep(maxR, progress, elements, uncovErr, candidatesCount, mutationsCount) {
        let bestPx = 0, bestPy = 0, bestRad = 1, bestEnergy = -1e12;
        for (let k = 0; k < candidatesCount; k++) {
            let px, py;
            if (uncovPool.length > 0 && Math.random() < (progress > 0.75 ? 0.35 : 0.15)) {
                const p = uncovPool[(Math.random() * uncovPool.length) | 0];
                px = p % W; py = (p / W) | 0;
            } else if (edgePixels.length > 0 && Math.random() < baseEdgeWeight * progress) {
                const p = edgePixels[(Math.random() * edgePixels.length) | 0];
                px = p % W; py = (p / W) | 0;
            } else {
                const p = sampleErrorPixel();
                px = p % W; py = (p / W) | 0;
            }
            const res = evaluateBestRadiusAt(px, py, getMaxAllowedRadiusFloat(px + 0.5, py + 0.5, maxR), uncovErr);
            if (res.energy > bestEnergy) { bestEnergy = res.energy; bestPx = px; bestPy = py; bestRad = res.r; }
        }

        let stepSize = Math.max(2, Math.floor(bestRad * 0.35));
        for (let m = 0; m < mutationsCount; m++) {
            if (m === (mutationsCount >> 1)) stepSize = Math.max(1, stepSize >> 1);
            const mpx = Math.max(0, Math.min(W - 1, bestPx + ((Math.random() * (stepSize * 2 + 1) - stepSize) | 0)));
            const mpy = Math.max(0, Math.min(H - 1, bestPy + ((Math.random() * (stepSize * 2 + 1) - stepSize) | 0)));
            if (hasAlpha && !solidMask[mpy * W + mpx]) continue;
            const res = evaluateBestRadiusAt(mpx, mpy, getMaxAllowedRadiusFloat(mpx + 0.5, mpy + 0.5, maxR), uncovErr);
            if (res.energy > bestEnergy) { bestEnergy = res.energy; bestPx = mpx; bestPy = mpy; bestRad = res.r; }
        }

        const cx = bestPx + 0.5, cy = bestPy + 0.5;
        const col = stampCircleAA(cx, cy, bestRad);
        if (col) elements.push(makeElement(cx, cy, bestRad, col));
    }

    const elements = [];
    const sealReserve = hasAlpha ? Math.min(Math.floor(targetBudget * 0.08), 260) : Math.min(Math.floor(targetBudget * 0.02), 40);
    const mainBudget = Math.max(1, targetBudget - sealReserve);
    const coarseSteps = Math.min(90, Math.floor(mainBudget * 0.25));

    for (let step = 0; step < mainBudget; step++) {
        const progress = step / mainBudget;
        if (step % 40 === 0) refreshUncovPool();
        const t = Math.max(0, (step - coarseSteps) / Math.max(1, mainBudget - coarseSteps));
        const maxR = step < coarseSteps ? maxLargeR : Math.max(3, Math.floor(maxSweepR * Math.pow(1 - t, 1.8) + 3));
        const uncovErr = progress > 0.70 ? 80000 : UNCOV_ERR_BASE;
        runStep(maxR, progress, elements, uncovErr, step < coarseSteps ? 18 : 28, step < coarseSteps ? 10 : 12);

        if ((step + 1) % yieldInterval === 0) {
            self.postMessage({
                type: 'progress',
                step: step + 1,
                total: targetBudget,
                percent: Math.min(82, Math.round(((step + 1) / targetBudget) * 82)),
                elements: elements
            });
        }
    }

    refreshUncovPool();
    for (let i = 0; i < uncovPool.length && elements.length < targetBudget; i++) {
        const p = uncovPool[i];
        if (covFlag[p]) continue;
        const px = p % W, py = (p / W) | 0;
        const res = evaluateBestRadiusAt(px, py, getMaxAllowedRadiusFloat(px + 0.5, py + 0.5, 10), 120000);
        const cx = px + 0.5, cy = py + 0.5;
        const col = stampCircleAA(cx, cy, res.r);
        if (col) elements.push(makeElement(cx, cy, res.r, col));
    }

    while (elements.length < targetBudget) {
        runStep(10, 0.9, elements, UNCOV_ERR_BASE, 24, 10);
    }

    function refitColorsOnly() {
        const owner = new Int32Array(N);
        owner.fill(-1);
        for (let i = 0; i < elements.length; i++) {
            const el = elements[i], ir = Math.ceil(el.rad + 0.5), r2 = el.rad * el.rad;
            const y0 = Math.max(0, Math.floor(el.cy) - ir), y1 = Math.min(H - 1, Math.ceil(el.cy) + ir);
            const x0 = Math.max(0, Math.floor(el.cx) - ir), x1 = Math.min(W - 1, Math.ceil(el.cx) + ir);
            for (let y = y0; y <= y1; y++) {
                const dy = (y + 0.5) - el.cy, dy2 = dy * dy, row = y * W;
                for (let x = x0; x <= x1; x++) {
                    const dx = (x + 0.5) - el.cx;
                    if (dx * dx + dy2 <= r2) {
                        const p = row + x;
                        if (!hasAlpha || solidMask[p]) owner[p] = i;
                    }
                }
            }
        }
        const cnt = new Int32Array(elements.length);
        const sR = new Int32Array(elements.length), sG = new Int32Array(elements.length), sB = new Int32Array(elements.length);
        for (let p = 0; p < N; p++) {
            const id = owner[p];
            if (id >= 0) { cnt[id]++; sR[id] += targetR[p]; sG[id] += targetG[p]; sB[id] += targetB[p]; }
        }
        for (let i = 0; i < elements.length; i++) {
            if (cnt[i] > 0) {
                elements[i].r = Math.round(sR[i] / cnt[i]);
                elements[i].g = Math.round(sG[i] / cnt[i]);
                elements[i].b = Math.round(sB[i] / cnt[i]);
            }
        }
    }

    function rebuildBuffersFromElements(elems) {
        curR.fill(0); curG.fill(0); curB.fill(0); covFlag.fill(0);
        for (let i = 0; i < N; i++) errBuf[i] = solidMask[i] ? UNCOV_ERR_BASE : 0;
        for (let i = 0; i < elems.length; i++) {
            paintAAIntoBuffer(elems[i].cx, elems[i].cy, elems[i].rad, elems[i].r, elems[i].g, elems[i].b, false);
        }
        totalTileErr = 0;
        for (let ty = 0; ty < tH; ty++) {
            for (let tx = 0; tx < tW; tx++) { tileErr[ty * tW + tx] = 0; recomputeTileErr(tx, ty); }
        }
    }

    refitColorsOnly();

    function refineElementsAA(iters, recordImpact, useCoarseShifts) {
        const CELL = 16, gW = Math.ceil(W / CELL), gH = Math.ceil(H / CELL);
        const grid = Array.from({ length: gW * gH }, () => []);
        for (let i = 0; i < elements.length; i++) {
            const el = elements[i], ir = Math.ceil(el.rad + 2.5);
            const gx0 = Math.max(0, Math.floor((el.cx - ir) / CELL)), gx1 = Math.min(gW - 1, Math.floor((el.cx + ir) / CELL));
            const gy0 = Math.max(0, Math.floor((el.cy - ir) / CELL)), gy1 = Math.min(gH - 1, Math.floor((el.cy + ir) / CELL));
            for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) grid[gy * gW + gx].push(i);
        }

        const seenStamp = new Int32Array(elements.length);
        const impactArr = recordImpact ? new Float32Array(elements.length) : null;
        if (impactArr) impactArr.fill(1e9);
        let stamp = 1;
        const maxPatchDim = 84;
        const underR = new Float32Array(maxPatchDim * maxPatchDim);
        const underG = new Float32Array(maxPatchDim * maxPatchDim);
        const underB = new Float32Array(maxPatchDim * maxPatchDim);
        const underCov = new Uint8Array(maxPatchDim * maxPatchDim);
        const aboveR = new Float32Array(maxPatchDim * maxPatchDim);
        const aboveG = new Float32Array(maxPatchDim * maxPatchDim);
        const aboveB = new Float32Array(maxPatchDim * maxPatchDim);
        const beta = new Float32Array(maxPatchDim * maxPatchDim);

        const deltas = useCoarseShifts ? [
            [-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1],
            [-0.5, 0, 0], [0.5, 0, 0], [0, -0.5, 0], [0, 0.5, 0], [0, 0, -0.5], [0, 0, 0.5],
            [-0.5, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0], [0.5, -0.5, 0],
            [-0.25, 0, 0], [0.25, 0, 0], [0, -0.25, 0], [0, 0.25, 0], [0, 0, -0.25], [0, 0, 0.25]
        ] : [
            [-0.5, 0, 0], [0.5, 0, 0], [0, -0.5, 0], [0, 0.5, 0], [0, 0, -0.5], [0, 0, 0.5],
            [-0.25, 0, 0], [0.25, 0, 0], [0, -0.25, 0], [0, 0.25, 0], [0, 0, -0.25], [0, 0, 0.25]
        ];

        for (let it = 0; it < iters; it++) {
            for (let i = 0; i < elements.length; i++) {
                const el = elements[i];
                if (el.rad > 34) continue;
                const ir = Math.ceil(el.rad + 0.5) + 2;
                const bx0 = Math.max(0, Math.floor(el.cx) - ir), bx1 = Math.min(W - 1, Math.ceil(el.cx) + ir);
                const by0 = Math.max(0, Math.floor(el.cy) - ir), by1 = Math.min(H - 1, Math.ceil(el.cy) + ir);
                const pw = bx1 - bx0 + 1, ph = by1 - by0 + 1;
                if (pw > maxPatchDim || ph > maxPatchDim) continue;

                stamp++;
                const neighbors = [];
                const gx0 = (bx0 / CELL) | 0, gx1 = (bx1 / CELL) | 0;
                const gy0 = (by0 / CELL) | 0, gy1 = (by1 / CELL) | 0;
                for (let gy = gy0; gy <= gy1; gy++) {
                    for (let gx = gx0; gx <= gx1; gx++) {
                        const cell = grid[gy * gW + gx];
                        for (let c = 0; c < cell.length; c++) {
                            const j = cell[c];
                            if (j !== i && seenStamp[j] !== stamp) { seenStamp[j] = stamp; neighbors.push(j); }
                        }
                    }
                }
                neighbors.sort((a, b) => a - b);

                const pLen = pw * ph;
                underR.fill(0, 0, pLen); underG.fill(0, 0, pLen); underB.fill(0, 0, pLen); underCov.fill(0, 0, pLen);
                aboveR.fill(0, 0, pLen); aboveG.fill(0, 0, pLen); aboveB.fill(0, 0, pLen); beta.fill(1, 0, pLen);

                for (let n = 0; n < neighbors.length; n++) {
                    const j = neighbors[n], nb = elements[j];
                    const rIn = Math.max(0, nb.rad - 0.5), rOut = nb.rad + 0.5;
                    const rIn2 = rIn * rIn, rOut2 = rOut * rOut, nir = Math.ceil(rOut);
                    const ny0 = Math.max(by0, Math.floor(nb.cy) - nir), ny1 = Math.min(by1, Math.ceil(nb.cy) + nir);
                    const nx0 = Math.max(bx0, Math.floor(nb.cx) - nir), nx1 = Math.min(bx1, Math.ceil(nb.cx) + nir);
                    if (j < i) {
                        for (let y = ny0; y <= ny1; y++) {
                            const dy = (y + 0.5) - nb.cy, dy2 = dy * dy, pRow = (y - by0) * pw;
                            for (let x = nx0; x <= nx1; x++) {
                                const dx = (x + 0.5) - nb.cx, d2 = dx * dx + dy2;
                                if (d2 >= rOut2) continue;
                                const pi = pRow + (x - bx0);
                                const a = d2 <= rIn2 ? 1.0 : Math.max(0, Math.min(1, rOut - Math.sqrt(d2)));
                                if (a >= 0.999 || !underCov[pi]) {
                                    underR[pi] = nb.r; underG[pi] = nb.g; underB[pi] = nb.b;
                                    if (a > 0.25) underCov[pi] = 1;
                                } else {
                                    const inv = 1 - a;
                                    underR[pi] = underR[pi] * inv + nb.r * a;
                                    underG[pi] = underG[pi] * inv + nb.g * a;
                                    underB[pi] = underB[pi] * inv + nb.b * a;
                                }
                            }
                        }
                    } else {
                        for (let y = ny0; y <= ny1; y++) {
                            const dy = (y + 0.5) - nb.cy, dy2 = dy * dy, pRow = (y - by0) * pw;
                            for (let x = nx0; x <= nx1; x++) {
                                const dx = (x + 0.5) - nb.cx, d2 = dx * dx + dy2;
                                if (d2 >= rOut2) continue;
                                const pi = pRow + (x - bx0);
                                if (beta[pi] <= 0.001) continue;
                                const a = d2 <= rIn2 ? 1.0 : Math.max(0, Math.min(1, rOut - Math.sqrt(d2)));
                                const inv = 1 - a;
                                aboveR[pi] = aboveR[pi] * inv + nb.r * a;
                                aboveG[pi] = aboveG[pi] * inv + nb.g * a;
                                aboveB[pi] = aboveB[pi] * inv + nb.b * a;
                                beta[pi] *= inv;
                            }
                        }
                    }
                }

                function evalLocalAA(cx, cy, rad, rejectBleed) {
                    const rIn = Math.max(0, rad - 0.5), rOut = rad + 0.5;
                    const rIn2 = rIn * rIn, rOut2 = rOut * rOut, r2 = rad * rad;
                    let sumW2 = 0, sumWR = 0, sumWG = 0, sumWB = 0, sumBaseTerm = 0, transPen = 0, uncovBonus = 0;
                    let sumTR = 0, sumTG = 0, sumTB = 0, sumA = 0;
                    let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
                    for (let y = by0; y <= by1; y++) {
                        const dy = (y + 0.5) - cy, dy2 = dy * dy, pRow = (y - by0) * pw, wRow = y * W;
                        for (let x = bx0; x <= bx1; x++) {
                            const pi = pRow + (x - bx0);
                            const dx = (x + 0.5) - cx, d2 = dx * dx + dy2;
                            if (d2 >= rOut2) continue;
                            const a = d2 <= rIn2 ? 1.0 : Math.max(0, Math.min(1, rOut - Math.sqrt(d2)));
                            const wp = wRow + x;
                            if (hasAlpha && !solidMask[wp]) {
                                if (rejectBleed && rad > 2.0 && d2 <= r2) return null;
                                transPen += a * 650;
                                continue;
                            }
                            const tr = targetR[wp], tg = targetG[wp], tb = targetB[wp];
                            if (tr < minR) minR = tr; if (tr > maxR) maxR = tr;
                            if (tg < minG) minG = tg; if (tg > maxG) maxG = tg;
                            if (tb < minB) minB = tb; if (tb > maxB) maxB = tb;
                            sumTR += a * tr; sumTG += a * tg; sumTB += a * tb; sumA += a;
                            if (beta[pi] <= 0.001) continue;
                            const w = beta[pi] * a;
                            if (w <= 0.001) continue;
                            if (!underCov[pi]) uncovBonus += w * 3500;
                            const b = beta[pi], ur = underR[pi], ug = underG[pi], ub = underB[pi];
                            const r0r = tr - (b * ur + aboveR[pi]);
                            const r0g = tg - (b * ug + aboveG[pi]);
                            const r0b = tb - (b * ub + aboveB[pi]);
                            const w2 = w * w;
                            sumW2 += w2;
                            sumWR += w * (r0r + w * ur);
                            sumWG += w * (r0g + w * ug);
                            sumWB += w * (r0b + w * ub);
                            sumBaseTerm += 2 * w * (r0r * ur + r0g * ug + r0b * ub) + w2 * (ur * ur + ug * ug + ub * ub);
                        }
                    }
                    if (sumW2 <= 0.01) {
                        const fr = sumA > 0 ? Math.round(sumTR / sumA) : el.r;
                        const fg = sumA > 0 ? Math.round(sumTG / sumA) : el.g;
                        const fb = sumA > 0 ? Math.round(sumTB / sumA) : el.b;
                        return { e: uncovBonus - transPen, pureE: uncovBonus, r: fr, g: fg, b: fb };
                    }
                    const reg = 0.25;
                    const meanR = sumTR / sumA, meanG = sumTG / sumA, meanB = sumTB / sumA;
                    const denom = sumW2 + reg;
                    const clampC = (v, lo, hi) => Math.max(0, Math.min(255, Math.round(Math.max(lo - 18, Math.min(hi + 18, v)))));
                    const outR = clampC((sumWR + reg * meanR) / denom, minR, maxR);
                    const outG = clampC((sumWG + reg * meanG) / denom, minG, maxG);
                    const outB = clampC((sumWB + reg * meanB) / denom, minB, maxB);
                    const pureE = (2 * (outR * sumWR + outG * sumWG + outB * sumWB) - (outR * outR + outG * outG + outB * outB) * sumW2) - sumBaseTerm + uncovBonus;
                    return { e: pureE - transPen, pureE, r: outR, g: outG, b: outB };
                }

                let curBest = evalLocalAA(el.cx, el.cy, el.rad, false);
                let curCx = el.cx, curCy = el.cy, curRad = el.rad;
                for (let d = 0; d < deltas.length; d++) {
                    const ncx = curCx + deltas[d][0], ncy = curCy + deltas[d][1], nrad = curRad + deltas[d][2];
                    if (nrad < 0.80 || ncx < 0.5 || ncx >= W - 0.5 || ncy < 0.5 || ncy >= H - 0.5) continue;
                    if (nrad > getMaxAllowedRadiusFloat(ncx, ncy, 45)) continue;
                    const cand = evalLocalAA(ncx, ncy, nrad, true);
                    if (cand && cand.e > curBest.e && (nrad >= curRad || cand.pureE >= curBest.pureE)) {
                        curBest = cand; curCx = ncx; curCy = ncy; curRad = nrad;
                    }
                }

                if (curCx !== el.cx || curCy !== el.cy || curRad !== el.rad ||
                    curBest.r !== el.r || curBest.g !== el.g || curBest.b !== el.b) {
                    el.cx = curCx; el.cy = curCy; el.rad = curRad;
                    el.nx = curCx / W; el.ny = curCy / H; el.nr = curRad / W;
                    el.r = curBest.r; el.g = curBest.g; el.b = curBest.b;
                }
                if (impactArr && it === iters - 1) impactArr[i] = curBest.pureE;
            }
        }
        return impactArr;
    }

    function sealWtPinholes(impacts, innerThresh) {
        const wtAlphaBuf = new Float32Array(N);
        const coverCount = new Uint16Array(N);
        for (let i = 0; i < elements.length; i++) {
            const el = elements[i];
            const rIn = getWtCoreRadius(el.rad), rOut = el.rad + 0.35, ir = Math.ceil(rOut);
            const rIn2 = rIn * rIn, rOut2 = rOut * rOut, span = Math.max(0.1, rOut - rIn);
            const y0 = Math.max(0, Math.floor(el.cy) - ir), y1 = Math.min(H - 1, Math.ceil(el.cy) + ir);
            const x0 = Math.max(0, Math.floor(el.cx) - ir), x1 = Math.min(W - 1, Math.ceil(el.cx) + ir);
            for (let y = y0; y <= y1; y++) {
                const dy = (y + 0.5) - el.cy, dy2 = dy * dy, row = y * W;
                for (let x = x0; x <= x1; x++) {
                    const dx = (x + 0.5) - el.cx, d2 = dx * dx + dy2;
                    if (d2 >= rOut2) continue;
                    const p = row + x;
                    if (hasAlpha && !solidMask[p]) continue;
                    const a = d2 <= rIn2 ? 1.0 : Math.max(0, Math.min(1, (rOut - Math.sqrt(d2)) / span));
                    wtAlphaBuf[p] = wtAlphaBuf[p] + a * (1 - wtAlphaBuf[p]);
                    if (d2 <= rIn2) coverCount[p]++;
                }
            }
        }

        function getPinholeReq(p) {
            if (!hasAlpha) return innerThresh;
            if (targetA[p] >= 200) return exactDistMap[p] >= 1.4 ? innerThresh : 0.64;
            if (targetA[p] >= 128) return Math.min(0.50, (targetA[p] / 255) * 0.72);
            return 0;
        }
        const pinholes = [];
        for (let i = 0; i < solidPixels.length; i++) {
            const p = solidPixels[i], req = getPinholeReq(p);
            if (req > 0 && wtAlphaBuf[p] < req) {
                const interior = !hasAlpha || (targetA[p] >= 200 && exactDistMap[p] >= 1.4);
                pinholes.push({ p, req, prio: (interior ? 2.0 : 1.0) * (req - wtAlphaBuf[p]) });
            }
        }
        if (pinholes.length === 0) return;
        pinholes.sort((a, b) => b.prio - a.prio);

        const patchCircles = [];
        for (let i = 0; i < pinholes.length; i++) {
            const p = pinholes[i].p, req = pinholes[i].req;
            if (wtAlphaBuf[p] >= req) continue;
            const px = p % W, py = (p / W) | 0;
            const maxPatchR = getMaxAllowedRadiusFloat(px + 0.5, py + 0.5, 6.0);
            let bestR = Math.min(1.15, maxPatchR), bestScore = -1;
            const tryRadii = [Math.min(1.15, maxPatchR), Math.min(2.4, maxPatchR), Math.min(3.8, maxPatchR), Math.min(5.5, maxPatchR)];
            for (let ti = 0; ti < tryRadii.length; ti++) {
                const rad = tryRadii[ti];
                if (ti > 0 && Math.abs(rad - tryRadii[ti - 1]) < 0.35) continue;
                const rCore = getWtCoreRadius(rad), rCore2 = rCore * rCore, ir = Math.ceil(rCore);
                let hits = 0, total = 0, rSum = 0, gSum = 0, bSum = 0;
                for (let y = Math.max(0, py - ir); y <= Math.min(H - 1, py + ir); y++) {
                    const dy = (y + 0.5) - (py + 0.5), dy2 = dy * dy, row = y * W;
                    for (let x = Math.max(0, px - ir); x <= Math.min(W - 1, px + ir); x++) {
                        const dx = (x + 0.5) - (px + 0.5);
                        if (dx * dx + dy2 <= rCore2) {
                            const wp = row + x;
                            if (hasAlpha && !solidMask[wp]) continue;
                            if (wtAlphaBuf[wp] < innerThresh) hits++;
                            total++;
                            rSum += targetR[wp]; gSum += targetG[wp]; bSum += targetB[wp];
                        }
                    }
                }
                if (total > 0) {
                    const ar = rSum / total, ag = gSum / total, ab = bSum / total;
                    let varSum = 0;
                    for (let y = Math.max(0, py - ir); y <= Math.min(H - 1, py + ir); y++) {
                        const dy = (y + 0.5) - (py + 0.5), dy2 = dy * dy, row = y * W;
                        for (let x = Math.max(0, px - ir); x <= Math.min(W - 1, px + ir); x++) {
                            const dx = (x + 0.5) - (px + 0.5);
                            if (dx * dx + dy2 <= rCore2) {
                                const wp = row + x;
                                if (hasAlpha && !solidMask[wp]) continue;
                                const dr = targetR[wp] - ar, dg = targetG[wp] - ag, db = targetB[wp] - ab;
                                varSum += dr * dr + dg * dg + db * db;
                            }
                        }
                    }
                    const score = hits * 1500 - varSum * 0.35;
                    if (score > bestScore) { bestScore = score; bestR = rad; }
                }
            }

            const cx = px + 0.5, cy = py + 0.5;
            const rCore = getWtCoreRadius(bestR), rOut = bestR + 0.35, ir = Math.ceil(rOut);
            const rCore2 = rCore * rCore, rOut2 = rOut * rOut, span = Math.max(0.1, rOut - rCore);
            let rSum = 0, gSum = 0, bSum = 0, cnt = 0;
            for (let y = Math.max(0, py - ir); y <= Math.min(H - 1, py + ir); y++) {
                const dy = (y + 0.5) - cy, dy2 = dy * dy, row = y * W;
                for (let x = Math.max(0, px - ir); x <= Math.min(W - 1, px + ir); x++) {
                    const dx = (x + 0.5) - cx, d2 = dx * dx + dy2;
                    if (d2 >= rOut2) continue;
                    const wp = row + x;
                    if (hasAlpha && !solidMask[wp]) continue;
                    const a = d2 <= rCore2 ? 1.0 : Math.max(0, Math.min(1, (rOut - Math.sqrt(d2)) / span));
                    wtAlphaBuf[wp] = wtAlphaBuf[wp] + a * (1 - wtAlphaBuf[wp]);
                    if (d2 <= rCore2) {
                        rSum += targetR[wp]; gSum += targetG[wp]; bSum += targetB[wp]; cnt++;
                    }
                }
            }
            if (cnt > 0) {
                patchCircles.push({
                    el: makeElement(cx, cy, bestR, [Math.round(rSum / cnt), Math.round(gSum / cnt), Math.round(bSum / cnt)]),
                    isLarge: true
                });
            }
        }
        if (patchCircles.length === 0) return;

        const needDrop = Math.max(0, (elements.length + patchCircles.length) - targetBudget);
        if (needDrop > 0) {
            const candidates = [];
            for (let i = 0; i < elements.length; i++) {
                const el = elements[i], imp = impacts ? impacts[i] : 0;
                const maxDropImp = el.rad <= 1.8 ? 1500 : (el.rad <= 3.5 ? 3500 : 5500);
                if (el.rad <= 12 && imp <= maxDropImp) candidates.push({ i, e: imp });
            }
            candidates.sort((a, b) => a.e - b.e);
            const dropSet = new Set();
            const dropLocked = new Uint8Array(N);
            for (let k = 0; k < candidates.length && dropSet.size < needDrop; k++) {
                const idx = candidates[k].i, el = elements[idx];
                const rCore = getWtCoreRadius(el.rad), rCore2 = rCore * rCore, ir = Math.ceil(rCore);
                const y0 = Math.max(0, Math.floor(el.cy) - ir), y1 = Math.min(H - 1, Math.ceil(el.cy) + ir);
                const x0 = Math.max(0, Math.floor(el.cx) - ir), x1 = Math.min(W - 1, Math.ceil(el.cx) + ir);
                let solo = false;
                for (let y = y0; y <= y1 && !solo; y++) {
                    const dy = (y + 0.5) - el.cy, dy2 = dy * dy, row = y * W;
                    for (let x = x0; x <= x1; x++) {
                        const dx = (x + 0.5) - el.cx;
                        if (dx * dx + dy2 <= rCore2) {
                            const p = row + x;
                            if ((!hasAlpha || solidMask[p]) && (coverCount[p] <= 1 || dropLocked[p])) { solo = true; break; }
                        }
                    }
                }
                if (!solo) {
                    dropSet.add(idx);
                    for (let y = y0; y <= y1; y++) {
                        const dy = (y + 0.5) - el.cy, dy2 = dy * dy, row = y * W;
                        for (let x = x0; x <= x1; x++) {
                            const dx = (x + 0.5) - el.cx;
                            if (dx * dx + dy2 <= rCore2) {
                                const p = row + x;
                                if (!hasAlpha || solidMask[p]) { coverCount[p]--; dropLocked[p] = 1; }
                            }
                        }
                    }
                }
            }
            if (dropSet.size > 0) {
                const kept = [];
                for (let i = 0; i < elements.length; i++) if (!dropSet.has(i)) kept.push(elements[i]);
                elements.length = 0;
                for (let i = 0; i < kept.length; i++) elements.push(kept[i]);
            }
        }

        const avail = Math.max(0, targetBudget - elements.length);
        const underPatches = [], topPatches = [];
        for (let i = 0; i < patchCircles.length && i < avail; i++) {
            if (patchCircles[i].isLarge) underPatches.push(patchCircles[i].el);
            else topPatches.push(patchCircles[i].el);
        }
        if (underPatches.length > 0) {
            const insertIdx = Math.min(elements.length, coarseSteps);
            elements.splice(insertIdx, 0, ...underPatches);
        }
        for (let i = 0; i < topPatches.length; i++) elements.push(topPatches[i]);
    }

    self.postMessage({ type: 'progress', step: elements.length, total: targetBudget, percent: 85, elements });
    const impacts = refineElementsAA(2, true, true);

    const maxPrune = Math.min(320, Math.floor(targetBudget * 0.08));
    const lowImpactIndices = [];
    for (let i = 0; i < elements.length; i++) {
        if (impacts[i] < 300 && elements[i].rad <= 34) lowImpactIndices.push({ i, e: impacts[i] });
    }
    let finalImpacts = impacts;
    if (lowImpactIndices.length > 0) {
        lowImpactIndices.sort((a, b) => a.e - b.e);
        const pruneCov = new Uint16Array(N);
        for (let i = 0; i < elements.length; i++) {
            const el = elements[i], rCov = Math.max(0.8, el.rad - 0.15), rCov2 = rCov * rCov, ir = Math.ceil(rCov);
            const y0 = Math.max(0, Math.floor(el.cy) - ir), y1 = Math.min(H - 1, Math.ceil(el.cy) + ir);
            const x0 = Math.max(0, Math.floor(el.cx) - ir), x1 = Math.min(W - 1, Math.ceil(el.cx) + ir);
            for (let y = y0; y <= y1; y++) {
                const dy = (y + 0.5) - el.cy, dy2 = dy * dy, row = y * W;
                for (let x = x0; x <= x1; x++) {
                    const dx = (x + 0.5) - el.cx;
                    if (dx * dx + dy2 <= rCov2 && (!hasAlpha || solidMask[row + x])) pruneCov[row + x]++;
                }
            }
        }
        const pruneSet = new Set();
        const pruneLocked = new Uint8Array(N);
        for (let k = 0; k < lowImpactIndices.length && pruneSet.size < maxPrune; k++) {
            const idx = lowImpactIndices[k].i, el = elements[idx];
            const rCov = Math.max(0.8, el.rad - 0.15), rCov2 = rCov * rCov, ir = Math.ceil(rCov);
            const y0 = Math.max(0, Math.floor(el.cy) - ir), y1 = Math.min(H - 1, Math.ceil(el.cy) + ir);
            const x0 = Math.max(0, Math.floor(el.cx) - ir), x1 = Math.min(W - 1, Math.ceil(el.cx) + ir);
            let solo = false;
            for (let y = y0; y <= y1 && !solo; y++) {
                const dy = (y + 0.5) - el.cy, dy2 = dy * dy, row = y * W;
                for (let x = x0; x <= x1; x++) {
                    const dx = (x + 0.5) - el.cx;
                    if (dx * dx + dy2 <= rCov2 && (!hasAlpha || solidMask[row + x]) && (pruneCov[row + x] <= 1 || pruneLocked[row + x])) {
                        solo = true; break;
                    }
                }
            }
            if (!solo) {
                pruneSet.add(idx);
                for (let y = y0; y <= y1; y++) {
                    const dy = (y + 0.5) - el.cy, dy2 = dy * dy, row = y * W;
                    for (let x = x0; x <= x1; x++) {
                        const dx = (x + 0.5) - el.cx;
                        if (dx * dx + dy2 <= rCov2 && (!hasAlpha || solidMask[row + x])) { pruneCov[row + x]--; pruneLocked[row + x] = 1; }
                    }
                }
            }
        }
        const kept = [];
        for (let i = 0; i < elements.length; i++) if (!pruneSet.has(i)) kept.push(elements[i]);
        elements.length = 0;
        for (let i = 0; i < kept.length; i++) elements.push(kept[i]);
        rebuildBuffersFromElements(elements);

        while (elements.length < targetBudget) {
            runStep(12, 0.92, elements, UNCOV_ERR_BASE, 28, 12);
        }
        self.postMessage({ type: 'progress', step: elements.length, total: targetBudget, percent: 91, elements });
        finalImpacts = refineElementsAA(2, true, false);
        sealWtPinholes(finalImpacts, hasAlpha ? 0.78 : 0.74);
        self.postMessage({ type: 'progress', step: elements.length, total: targetBudget, percent: 97, elements });
    } else {
        sealWtPinholes(finalImpacts, hasAlpha ? 0.78 : 0.74);
    }

    const finalElements = (elements.length > targetBudget ? elements.slice(0, targetBudget) : elements).map(el => ({
        nx: el.nx, ny: el.ny, nr: el.nr, r: el.r, g: el.g, b: el.b
    }));

    self.postMessage({
        type: 'done',
        elements: finalElements,
        count: finalElements.length
    });
}
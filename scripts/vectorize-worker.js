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

    const targetBudget = Math.max(1, parseInt(params.budget, 10) || 4000);
    const edgeSensitivity = Math.max(0.1, parseFloat(params.edgeSensitivity) || 1.0);
    const clampToRect = params.clampToRect !== false;
    const candidatesPerStep = 30;
    const mutationsPerStep = 50;
    const yieldInterval = 60;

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
    const solidMask = new Uint8Array(W * H);
    const solidPixels = [];
    for (let i = 0; i < W * H; i++) {
        const isSolid = (!hasAlpha || targetData[i * 4 + 3] >= ALPHA_THRESHOLD) ? 1 : 0;
        solidMask[i] = isSolid;
        if (isSolid) solidPixels.push(i);
    }

    if (solidPixels.length === 0) {
        self.postMessage({ type: 'done', elements: [], count: 0 });
        return;
    }

    const canvasBuffer = new Uint8ClampedArray(W * H * 4);
    const sealedMask = hasAlpha ? new Uint8Array(W * H) : null;

    if (!hasAlpha) {
        let totalR = 0, totalG = 0, totalB = 0;
        const totalPixels = W * H;
        for (let i = 0; i < targetData.length; i += 4) {
            totalR += targetData[i];
            totalG += targetData[i + 1];
            totalB += targetData[i + 2];
        }
        const avgR = (totalR / totalPixels) | 0;
        const avgG = (totalG / totalPixels) | 0;
        const avgB = (totalB / totalPixels) | 0;
        for (let i = 0; i < canvasBuffer.length; i += 4) {
            canvasBuffer[i] = avgR;
            canvasBuffer[i + 1] = avgG;
            canvasBuffer[i + 2] = avgB;
            canvasBuffer[i + 3] = 255;
        }
    }

    let alphaDistMap = null;
    if (hasAlpha) {
        alphaDistMap = new Float32Array(W * H);
        const INF = 1e6;
        for (let y = 0; y < H; y++) {
            const row = y * W;
            for (let x = 0; x < W; x++) {
                const idx = row + x;
                if (!solidMask[idx]) {
                    alphaDistMap[idx] = 0;
                } else if (clampToRect) {
                    const borderD = Math.min(x + 1, W - x, y + 1, H - y);
                    alphaDistMap[idx] = Math.min(INF, borderD);
                } else {
                    alphaDistMap[idx] = INF;
                }
            }
        }
        for (let y = 0; y < H; y++) {
            const row = y * W;
            for (let x = 0; x < W; x++) {
                const idx = row + x;
                if (alphaDistMap[idx] > 0) {
                    let d = alphaDistMap[idx];
                    if (x > 0) d = Math.min(d, alphaDistMap[idx - 1] + 1);
                    if (y > 0) {
                        d = Math.min(d, alphaDistMap[idx - W] + 1);
                        if (x > 0) d = Math.min(d, alphaDistMap[idx - W - 1] + 1.414);
                        if (x < W - 1) d = Math.min(d, alphaDistMap[idx - W + 1] + 1.414);
                    }
                    alphaDistMap[idx] = d;
                }
            }
        }
        for (let y = H - 1; y >= 0; y--) {
            const row = y * W;
            for (let x = W - 1; x >= 0; x--) {
                const idx = row + x;
                if (alphaDistMap[idx] > 0) {
                    let d = alphaDistMap[idx];
                    if (x < W - 1) d = Math.min(d, alphaDistMap[idx + 1] + 1);
                    if (y < H - 1) {
                        d = Math.min(d, alphaDistMap[idx + W] + 1);
                        if (x < W - 1) d = Math.min(d, alphaDistMap[idx + W + 1] + 1.414);
                        if (x > 0) d = Math.min(d, alphaDistMap[idx + W - 1] + 1.414);
                    }
                    alphaDistMap[idx] = d;
                }
            }
        }
    }

    const edgeMap = new Uint8Array(W * H);
    const edgePixels = [];
    const lum = (idx) => (targetData[idx] * 77 + targetData[idx + 1] * 150 + targetData[idx + 2] * 29) >> 8;

    for (let y = 1; y < H - 1; y++) {
        const rowAbove = (y - 1) * W;
        const rowCurr = y * W;
        const rowBelow = (y + 1) * W;
        for (let x = 1; x < W - 1; x++) {
            const pIdx = rowCurr + x;
            if (hasAlpha && !solidMask[pIdx]) continue;

            const cLum = lum(pIdx * 4);
            const sLum = (pi) => (!hasAlpha || solidMask[pi]) ? lum(pi * 4) : cLum;

            const p00 = sLum(rowAbove + x - 1);
            const p01 = sLum(rowAbove + x);
            const p02 = sLum(rowAbove + x + 1);
            const p10 = sLum(rowCurr + x - 1);
            const p12 = sLum(rowCurr + x + 1);
            const p20 = sLum(rowBelow + x - 1);
            const p21 = sLum(rowBelow + x);
            const p22 = sLum(rowBelow + x + 1);

            const gx = (p02 + 2 * p12 + p22) - (p00 + 2 * p10 + p20);
            const gy = (p20 + 2 * p21 + p22) - (p00 + 2 * p01 + p02);
            const mag = Math.min(255, (Math.abs(gx) + Math.abs(gy)) >> 2);
            edgeMap[pIdx] = mag;
            if (mag > 15) {
                edgePixels.push(pIdx);
            }
        }
    }

    const margin = hasAlpha ? 0.25 : Math.max(3, Math.floor(Math.min(W, H) * 0.015));
    const alphaMargin = 0.42;
    const insetStart = 9.0;

    function getMaxAllowedRadius(x, y, currentMaxR, extraInset = 0) {
        let limit = currentMaxR;
        if (clampToRect) {
            const edgeLimit = Math.min(
                x + margin,
                (W - 1 - x) + margin,
                y + margin,
                (H - 1 - y) + margin
            );
            limit = Math.min(limit, edgeLimit);
        }
        if (hasAlpha && alphaDistMap) {
            const d = alphaDistMap[y * W + x];
            let alphaLimit;
            if (d <= insetStart) {
                alphaLimit = d + alphaMargin;
            } else {
                const inset = Math.min(2.4, (d - insetStart) * 0.20);
                alphaLimit = Math.max(insetStart + alphaMargin, d - inset);
            }
            if (extraInset > 0) {
                alphaLimit = Math.max(1, alphaLimit - extraInset);
            }
            limit = Math.min(limit, alphaLimit);
        }
        return Math.max(1, limit);
    }

    function getCoreRadius(r) {
        return r <= 1.3 ? Math.max(0.75, r * 0.82) : Math.max(0.95, r * 0.88 - 0.14);
    }

    function evaluateCircle(cx, cy, rad, uncovErr = 12000) {
        const ir = Math.ceil(rad);
        const y0 = Math.max(0, cy - ir);
        const y1 = Math.min(H - 1, cy + ir);
        const x0 = Math.max(0, cx - ir);
        const x1 = Math.min(W - 1, cx + ir);
        const r2 = rad * rad;

        let sumT_R = 0, sumT_G = 0, sumT_B = 0;
        let sumC2_2TC = 0;
        let count = 0;
        let transparentPixels = 0;

        for (let y = y0; y <= y1; y++) {
            const dy2 = (y - cy) * (y - cy);
            const rowIdx = y * W;
            for (let x = x0; x <= x1; x++) {
                if ((x - cx) * (x - cx) + dy2 <= r2) {
                    const pIdx = rowIdx + x;
                    if (hasAlpha && !solidMask[pIdx]) {
                        transparentPixels++;
                        continue;
                    }

                    const idx = pIdx * 4;
                    const tr = targetData[idx];
                    const tg = targetData[idx + 1];
                    const tb = targetData[idx + 2];

                    sumT_R += tr;
                    sumT_G += tg;
                    sumT_B += tb;

                    if (hasAlpha && canvasBuffer[idx + 3] === 0) {
                        sumC2_2TC += uncovErr - (tr * tr + tg * tg + tb * tb);
                    } else {
                        const cr = canvasBuffer[idx];
                        const cg = canvasBuffer[idx + 1];
                        const cb = canvasBuffer[idx + 2];
                        sumC2_2TC += (cr * cr - 2 * tr * cr) +
                                     (cg * cg - 2 * tg * cg) +
                                     (cb * cb - 2 * tb * cb);
                    }
                    count++;
                }
            }
        }

        if (count < 1) return -1e9;
        const penalty = hasAlpha ? transparentPixels * 250 : 0;
        return sumC2_2TC + (sumT_R * sumT_R + sumT_G * sumT_G + sumT_B * sumT_B) / count - penalty;
    }

    function stampCircle(cx, cy, rad, onlyUncovered = false) {
        const ir = Math.ceil(rad);
        const y0 = Math.max(0, cy - ir);
        const y1 = Math.min(H - 1, cy + ir);
        const x0 = Math.max(0, cx - ir);
        const x1 = Math.min(W - 1, cx + ir);
        const r2 = rad * rad;

        let sumR = 0, sumG = 0, sumB = 0, weightSum = 0;
        for (let y = y0; y <= y1; y++) {
            const dy2 = (y - cy) * (y - cy);
            const rowIdx = y * W;
            for (let x = x0; x <= x1; x++) {
                if ((x - cx) * (x - cx) + dy2 <= r2) {
                    const pIdx = rowIdx + x;
                    if (hasAlpha && !solidMask[pIdx]) continue;
                    const idx = pIdx * 4;
                    const w = hasAlpha ? targetData[idx + 3] : 255;
                    sumR += targetData[idx] * w;
                    sumG += targetData[idx + 1] * w;
                    sumB += targetData[idx + 2] * w;
                    weightSum += w;
                }
            }
        }

        if (weightSum === 0) return null;

        const avgR = Math.round(sumR / weightSum);
        const avgG = Math.round(sumG / weightSum);
        const avgB = Math.round(sumB / weightSum);
        const rCore = getCoreRadius(rad);
        const rCore2 = rCore * rCore;

        for (let y = y0; y <= y1; y++) {
            const dy2 = (y - cy) * (y - cy);
            const rowIdx = y * W;
            for (let x = x0; x <= x1; x++) {
                const d2 = (x - cx) * (x - cx) + dy2;
                if (d2 <= r2) {
                    const pIdx = rowIdx + x;
                    if (hasAlpha && !solidMask[pIdx]) continue;
                    const idx = pIdx * 4;
                    if (sealedMask && d2 <= rCore2) {
                        sealedMask[pIdx] = 1;
                    }
                    if (onlyUncovered && canvasBuffer[idx + 3] !== 0) continue;
                    canvasBuffer[idx] = avgR;
                    canvasBuffer[idx + 1] = avgG;
                    canvasBuffer[idx + 2] = avgB;
                    canvasBuffer[idx + 3] = 255;
                }
            }
        }

        return [avgR, avgG, avgB];
    }

    function makeElement(cx, cy, r, col) {
        return {
            nx: cx / W,
            ny: cy / H,
            nr: r / W,
            r: col[0],
            g: col[1],
            b: col[2]
        };
    }

    let uncovPool = [];
    function refreshUncovPool() {
        uncovPool = [];
        for (let i = 0; i < solidPixels.length; i++) {
            const p = solidPixels[i];
            if (canvasBuffer[p * 4 + 3] === 0) {
                uncovPool.push(p);
            }
        }
    }

    const baseEdgeWeight = Math.min(0.85, 0.55 * edgeSensitivity);
    function runTextColorStep(maxR, edgeWeight, progress, targetList, uncovErr = 12000, uncovSampleWeight = 0) {
        const minR = 1;
        let bestCx = 0, bestCy = 0, bestRad = minR, bestEnergy = -1e9;

        for (let k = 0; k < candidatesPerStep; k++) {
            let cx, cy;
            if (uncovSampleWeight > 0 && uncovPool.length > 0 && Math.random() < uncovSampleWeight) {
                const p = uncovPool[(Math.random() * uncovPool.length) | 0];
                cx = p % W;
                cy = (p / W) | 0;
                if (Math.random() < 0.5) {
                    cx = Math.max(0, Math.min(W - 1, cx + ((Math.random() * 3 - 1) | 0)));
                    cy = Math.max(0, Math.min(H - 1, cy + ((Math.random() * 3 - 1) | 0)));
                }
                if (hasAlpha && !solidMask[cy * W + cx]) { cx = p % W; cy = (p / W) | 0; }
            } else if (progress > 0.08 && edgePixels.length > 0 && Math.random() < edgeWeight) {
                const p = edgePixels[(Math.random() * edgePixels.length) | 0];
                cx = p % W;
                cy = (p / W) | 0;
                if (Math.random() < 0.6) {
                    cx = Math.max(0, Math.min(W - 1, cx + ((Math.random() * 5 - 2) | 0)));
                    cy = Math.max(0, Math.min(H - 1, cy + ((Math.random() * 5 - 2) | 0)));
                }
                if (hasAlpha && !solidMask[cy * W + cx]) { cx = p % W; cy = (p / W) | 0; }
            } else {
                const p = solidPixels[(Math.random() * solidPixels.length) | 0];
                cx = p % W;
                cy = (p / W) | 0;
            }

            let effMaxR = getMaxAllowedRadius(cx, cy, maxR);
            if (edgeMap[cy * W + cx] > 20) {
                const edgeCap = Math.max(3, Math.floor(14 * (1 - progress * 0.5)));
                effMaxR = Math.min(effMaxR, edgeCap);
            }
            const rad = Math.max(minR, Math.min(effMaxR, Math.floor(Math.pow(Math.random(), 2.0) * effMaxR) + 1));
            const energy = evaluateCircle(cx, cy, rad, uncovErr);
            if (energy > bestEnergy) {
                bestEnergy = energy;
                bestCx = cx;
                bestCy = cy;
                bestRad = rad;
            }
        }

        for (let m = 0; m < mutationsPerStep; m++) {
            const posDelta = Math.max(1, Math.floor(bestRad * 0.25));
            const radDelta = Math.max(1, Math.floor(bestRad * 0.20));

            const mcx = Math.max(0, Math.min(W - 1, bestCx + ((Math.random() * (posDelta * 2 + 1) - posDelta) | 0)));
            const mcy = Math.max(0, Math.min(H - 1, bestCy + ((Math.random() * (posDelta * 2 + 1) - posDelta) | 0)));
            if (hasAlpha && !solidMask[mcy * W + mcx]) continue;

            let effMaxR = getMaxAllowedRadius(mcx, mcy, maxR);
            if (edgeMap[mcy * W + mcx] > 20) {
                const edgeCap = Math.max(3, Math.floor(14 * (1 - progress * 0.5)));
                effMaxR = Math.min(effMaxR, edgeCap);
            }
            const mrad = Math.max(minR, Math.min(effMaxR, bestRad + ((Math.random() * (radDelta * 2 + 1) - radDelta) | 0)));
            const energy = evaluateCircle(mcx, mcy, mrad, uncovErr);
            if (energy > bestEnergy) {
                bestEnergy = energy;
                bestCx = mcx;
                bestCy = mcy;
                bestRad = mrad;
            }
        }

        const col = stampCircle(bestCx, bestCy, bestRad, false);
        if (col) {
            targetList.push(makeElement(bestCx, bestCy, bestRad, col));
        }
    }

    const elements = [];
    let step = 0;

    // Stage 1: Base coverage
    const baseElements = [];
    if (!hasAlpha && clampToRect) {
        const gridX = 14, gridY = Math.max(6, Math.round(14 * (H / W)));
        const stepX = W / gridX, stepY = H / gridY;
        const baseRad = Math.ceil(Math.hypot(stepX, stepY) / 2) + 2;

        for (let gy = 0; gy < gridY && step < targetBudget; gy++) {
            const cy = Math.floor((gy + 0.5) * stepY);
            for (let gx = 0; gx < gridX && step < targetBudget; gx++) {
                const cx = Math.floor((gx + 0.5) * stepX);
                const r = Math.min(baseRad, getMaxAllowedRadius(cx, cy, baseRad));
                const col = stampCircle(cx, cy, r);
                if (col) {
                    const el = makeElement(cx, cy, r, col);
                    baseElements.push(el);
                    elements.push(el);
                    step++;
                }
            }
        }
    } else if (hasAlpha && alphaDistMap) {
        const gridX = 12, gridY = Math.max(6, Math.round(12 * (H / W)));
        const stepX = W / gridX, stepY = H / gridY;
        const baseRad = Math.ceil(Math.hypot(stepX, stepY) / 2) + 2;

        for (let gy = 0; gy < gridY && step < targetBudget; gy++) {
            const cy = Math.floor((gy + 0.5) * stepY);
            for (let gx = 0; gx < gridX && step < targetBudget; gx++) {
                const cx = Math.floor((gx + 0.5) * stepX);
                if (solidMask[cy * W + cx] && alphaDistMap[cy * W + cx] >= 7) {
                    const r = Math.min(baseRad, getMaxAllowedRadius(cx, cy, baseRad, 2.5));
                    const col = stampCircle(cx, cy, r);
                    if (col) {
                        const el = makeElement(cx, cy, r, col);
                        baseElements.push(el);
                        elements.push(el);
                        step++;
                    }
                }
            }
        }
    }

    // Stage 2: Detail refinement
    const detailElements = [];
    const startDetailStep = step;
    const sealReserve = (hasAlpha && alphaDistMap) ? Math.min(Math.floor(targetBudget * 0.08), 280) : 0;
    const geoLimit = Math.max(step, targetBudget - sealReserve);
    const totalGeo = Math.max(1, geoLimit - startDetailStep);

    while (step < geoLimit) {
        const batchLimit = Math.min(step + yieldInterval, geoLimit);
        for (; step < batchLimit; step++) {
            const progress = Math.min(1, (step - startDetailStep) / totalGeo);
            if (hasAlpha && progress >= 0.90 && (step % 40 === 0 || uncovPool.length === 0)) {
                refreshUncovPool();
            }
            const startR = Math.max(16, Math.floor(W * 0.18));
            const decay = Math.pow(1 - progress, 2.5);
            const maxR = Math.max(2, Math.floor(startR * decay + 2));
            const lateMop = hasAlpha && progress >= 0.90;
            const uncovErr = lateMop ? 24000 : 12000;
            const uncovSampleWeight = lateMop ? 0.22 : 0;
            const edgeWeight = Math.min(0.85, baseEdgeWeight * (0.90 + progress * 0.25));

            const prevLen = detailElements.length;
            runTextColorStep(maxR, edgeWeight, progress, detailElements, uncovErr, uncovSampleWeight);
            if (detailElements.length > prevLen) {
                elements.push(detailElements[detailElements.length - 1]);
            }
        }

        self.postMessage({
            type: 'progress',
            step: step,
            total: targetBudget,
            percent: Math.min(100, Math.round((step / targetBudget) * 100)),
            elements: elements
        });
    }

    // Stage 3: Alpha silhouette seal
    if (hasAlpha && alphaDistMap) {
        const sealElements = [];
        const sealAt = (x, y, checkSealed = false, maxCandR = 10, sr = 7) => {
            let bestCx = x, bestCy = y, bestR = Math.max(1.25, getMaxAllowedRadius(x, y, 4));
            let bestScore = -1;
            const ny0 = Math.max(0, y - sr), ny1 = Math.min(H - 1, y + sr);
            const nx0 = Math.max(0, x - sr), nx1 = Math.min(W - 1, x + sr);
            for (let ny = ny0; ny <= ny1; ny++) {
                for (let nx = nx0; nx <= nx1; nx++) {
                    if (!solidMask[ny * W + nx]) continue;
                    const candR = Math.min(maxCandR, getMaxAllowedRadius(nx, ny, maxCandR));
                    const rCore = getCoreRadius(candR);
                    const rCore2 = rCore * rCore;
                    const dist2 = (nx - x) * (nx - x) + (ny - y) * (ny - y);
                    if (dist2 <= rCore2) {
                        let uncov = 0;
                        const ir = Math.ceil(rCore);
                        const cy0 = Math.max(0, ny - ir), cy1 = Math.min(H - 1, ny + ir);
                        const cx0 = Math.max(0, nx - ir), cx1 = Math.min(W - 1, nx + ir);
                        for (let cyy = cy0; cyy <= cy1; cyy++) {
                            const dy2 = (cyy - ny) * (cyy - ny), rOff = cyy * W;
                            for (let cxx = cx0; cxx <= cx1; cxx++) {
                                if ((cxx - nx) * (cxx - nx) + dy2 <= rCore2) {
                                    const pi = rOff + cxx;
                                    if (solidMask[pi] && (checkSealed ? !sealedMask[pi] : canvasBuffer[pi * 4 + 3] === 0)) uncov++;
                                }
                            }
                        }
                        const score = uncov * 100 + (rCore2 - dist2);
                        if (score > bestScore) {
                            bestScore = score;
                            bestCx = nx;
                            bestCy = ny;
                            bestR = candR;
                        }
                    }
                }
            }

            const col = stampCircle(bestCx, bestCy, bestR, true);
            if (col) {
                sealElements.push(makeElement(bestCx, bestCy, bestR, col));
                step++;
            }
        };

        for (let y = 0; y < H && step < targetBudget; y += 3) {
            const row = y * W;
            for (let x = 0; x < W && step < targetBudget; x += 3) {
                const pIdx = row + x;
                if (solidMask[pIdx] && canvasBuffer[pIdx * 4 + 3] === 0) {
                    sealAt(x, y, false, 10, 7);
                }
            }
        }
        for (const yOff of [0, 1]) {
            for (let y = yOff; y < H && step < targetBudget; y += 2) {
                const row = y * W;
                for (let x = 0; x < W && step < targetBudget; x++) {
                    const pIdx = row + x;
                    if (solidMask[pIdx] && canvasBuffer[pIdx * 4 + 3] === 0) {
                        sealAt(x, y, false, 8, 6);
                    }
                }
            }
        }

        const countUnsealedNeighbors = (x, y) => {
            let c = 0;
            if (x > 0 && solidMask[y * W + x - 1] && !sealedMask[y * W + x - 1]) c++;
            if (x < W - 1 && solidMask[y * W + x + 1] && !sealedMask[y * W + x + 1]) c++;
            if (y > 0 && solidMask[(y - 1) * W + x] && !sealedMask[(y - 1) * W + x]) c++;
            if (y < H - 1 && solidMask[(y + 1) * W + x] && !sealedMask[(y + 1) * W + x]) c++;
            return c;
        };
        for (const yOff of [0, 1]) {
            for (let y = yOff; y < H && step < targetBudget; y += 2) {
                const row = y * W;
                for (let x = 0; x < W && step < targetBudget; x += 2) {
                    const pIdx = row + x;
                    if (solidMask[pIdx] && alphaDistMap[pIdx] > 2.5 && !sealedMask[pIdx] && countUnsealedNeighbors(x, y) >= 2) {
                        sealAt(x, y, true, 16, 10);
                    }
                }
            }
        }

        for (const xOff of [0, 1]) {
            for (const yOff of [0, 1]) {
                for (let y = yOff; y < H && step < targetBudget; y += 2) {
                    const row = y * W;
                    for (let x = xOff; x < W && step < targetBudget; x += 2) {
                        const pIdx = row + x;
                        if (solidMask[pIdx] && alphaDistMap[pIdx] <= 3.5 && !sealedMask[pIdx] && countUnsealedNeighbors(x, y) >= 1) {
                            sealAt(x, y, true, 6, 6);
                        }
                    }
                }
            }
        }

        for (const xOff of [0, 1]) {
            for (const yOff of [0, 1]) {
                for (let y = yOff; y < H && step < targetBudget; y += 2) {
                    const row = y * W;
                    for (let x = xOff; x < W && step < targetBudget; x += 2) {
                        const pIdx = row + x;
                        if (solidMask[pIdx] && alphaDistMap[pIdx] <= 3.5 && !sealedMask[pIdx]) {
                            sealAt(x, y, true, 5, 5);
                        }
                    }
                }
            }
        }

        elements.length = 0;
        for (let i = 0; i < baseElements.length; i++) elements.push(baseElements[i]);
        for (let i = 0; i < sealElements.length; i++) elements.push(sealElements[i]);
        for (let i = 0; i < detailElements.length; i++) elements.push(detailElements[i]);

        const fineEdgeWeight = Math.min(0.85, 0.70 * edgeSensitivity);
        while (step < targetBudget) {
            const batchLimit = Math.min(step + yieldInterval, targetBudget);
            for (; step < batchLimit; step++) {
                runTextColorStep(4, fineEdgeWeight, step / targetBudget, elements, 12000, 0);
            }
            self.postMessage({
                type: 'progress',
                step: step,
                total: targetBudget,
                percent: Math.min(100, Math.round((step / targetBudget) * 100)),
                elements: elements
            });
        }
    }

    const finalElements = elements.length > targetBudget ? elements.slice(0, targetBudget) : elements;
    self.postMessage({
        type: 'done',
        elements: finalElements,
        count: finalElements.length
    });
}
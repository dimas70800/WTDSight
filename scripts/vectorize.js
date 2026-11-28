(function () {

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initVectorize);
    } else {
        initVectorize();
    }

    function initVectorize() {
        const vectorizeBtn = document.getElementById('toolsVectorizeButton');
        window.toggleVectorizePanel = toggleVectorizePanel;
        if (!vectorizeBtn) {
            console.error("toolsVectorizeButton not found");
            return;
        }

        if (typeof toolNames !== 'undefined' && Array.isArray(toolNames)) {
            if (!toolNames.includes('vectorize')) {
                toolNames.push('vectorize');
            }
        }

        const vectorizePanel = document.getElementById('vectorizePanel');
        if (!vectorizePanel) {
            console.error("vectorizePanel not found");
            return;
        }

        let vectorizeLines = [];
        let vectorizePreviewLines = [];
        let vectorizeUpdateTimer = null;
        let isVectorizing = false;
        let isVectorizePreviewActive = false;
        let currentSourceImageData = null;
        let currentProcessedWidth = 0, currentProcessedHeight = 0;

        let vectorizeMode = 'lines';
        let vectorizeQuads = [];
        let vectorizePreviewQuads = [];
        let isQuadsPreviewActive = false;

        let vectorizeTextColorPoints = [];
        let vectorizeTextColorFull = [];
        let vectorizePreviewTextColor = [];
        let vectorizePreviewTextColorBounds = null;
        let isTextColorPreviewActive = false;
        let textColorWorker = null;
        
        let currentQuadsOutWidth = 0, currentQuadsOutHeight = 0;

        const sensitivityPresets = {
            very_soft: { low: 80, high: 160 },
            soft: { low: 65, high: 145 },
            semi_soft: { low: 50, high: 135 },
            balanced: { low: 38, high: 128 },
            semi_sharp: { low: 28, high: 110 },
            sharp: { low: 20, high: 95 },
            very_sharp: { low: 12, high: 75 }
        };

        const rnd = (v) => Math.round(v * 1000000) / 1000000;

        // Функция для получения изображения из текущего референса
        function getCurrentReferenceImage() {
            const ref = referenceArray[currentReference];
            if (!ref || !ref.obj) return null;
            return ref.obj;
        }

        // Функция для загрузки изображения из референса
        function loadImageFromReference() {
            const img = getCurrentReferenceImage();
            if (!img) {
                const statusDiv = document.getElementById('vectorizeStatus');
                if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusNoImage;
                setTimeout(() => {
                    if (statusDiv) statusDiv.textContent = '';
                }, 3000);
                return false;
            }

            const src = img.src;
            if (src && (src.startsWith('http://') || src.startsWith('https://'))) {
                const statusDiv = document.getElementById('vectorizeStatus');
                if (statusDiv) {
                    statusDiv.innerHTML = lang.vectorizeStatusLocalOnly;
                    statusDiv.style.color = '#e74c3c';
                }
                setTimeout(() => {
                    if (statusDiv) {
                        statusDiv.textContent = '';
                        statusDiv.style.color = '#888';
                    }
                }, 5000);
                return false;
            }

            const statusDiv = document.getElementById('vectorizeStatus');
            if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusLoading;

            const tempCanvas = document.createElement('canvas');
            const imgWidth = img.width;
            const imgHeight = img.height;

            currentSourceWidth = imgWidth;
            currentSourceHeight = imgHeight;

            const maxSize = 2560;
            let drawWidth = imgWidth;
            let drawHeight = imgHeight;

            if (drawWidth > maxSize) {
                drawWidth = maxSize;
                drawHeight = (imgHeight * maxSize) / imgWidth;
            }
            if (drawHeight > maxSize) {
                drawHeight = maxSize;
                drawWidth = (imgWidth * maxSize) / imgHeight;
            }

            tempCanvas.width = drawWidth;
            tempCanvas.height = drawHeight;
            const tempCtx = tempCanvas.getContext('2d');
            tempCtx.drawImage(img, 0, 0, drawWidth, drawHeight);

            currentSourceImageData = tempCtx.getImageData(0, 0, drawWidth, drawHeight);
            currentProcessedWidth = drawWidth;
            currentProcessedHeight = drawHeight;

            if (statusDiv) {
                statusDiv.innerHTML = lang.vectorizeStatusLoaded;
                statusDiv.style.color = '#888';
            }
            setTimeout(() => {
                if (statusDiv && statusDiv.innerHTML === lang.vectorizeStatusLoaded) statusDiv.innerHTML = '';
            }, 2000);

            return true;
        }
        // Функция для преобразования линий в мировые координаты canvas
        function convertLinesToWorldCoordinates(lines, processedWidth, processedHeight) {
            if (!lines.length) return [];

            const ref = referenceArray[currentReference];
            if (!ref || !ref.obj) return [];

            const refX = ref.x;
            const refY = ref.y;
            const refSize = ref.size;
            const refRotation = ref.rotation * Math.PI / 180;
            const refAspectRatio = ref.obj.width / ref.obj.height;

            const refWidth = refSize * refAspectRatio;
            const refHeight = refSize;

            const scaleX = refWidth / processedWidth;
            const scaleY = refHeight / processedHeight;

            const result = [];

            for (const line of lines) {
                let x1 = (line.x1 - processedWidth / 2) * scaleX;
                let y1 = (line.y1 - processedHeight / 2) * scaleY;
                let x2 = (line.x2 - processedWidth / 2) * scaleX;
                let y2 = (line.y2 - processedHeight / 2) * scaleY;

                x1 += refX;
                y1 += refY;
                x2 += refX;
                y2 += refY;

                if (refRotation !== 0) {
                    const cos = Math.cos(refRotation);
                    const sin = Math.sin(refRotation);

                    let dx1 = x1 - refX;
                    let dy1 = y1 - refY;
                    x1 = refX + dx1 * cos - dy1 * sin;
                    y1 = refY + dx1 * sin + dy1 * cos;

                    let dx2 = x2 - refX;
                    let dy2 = y2 - refY;
                    x2 = refX + dx2 * cos - dy2 * sin;
                    y2 = refY + dx2 * sin + dy2 * cos;
                }

                result.push({
                    start: { x: x1, y: y1 },
                    end: { x: x2, y: y2 }
                });
            }

            return result;
        }

        function convertQuadsToWorldCoordinates(rects, processedWidth, processedHeight) {
            if (!rects.length) return [];

            const ref = referenceArray[currentReference];
            if (!ref || !ref.obj) return [];

            const refX = ref.x;
            const refY = ref.y;
            const refSize = ref.size;
            const refRotation = ref.rotation * Math.PI / 180;
            const refAspectRatio = ref.obj.width / ref.obj.height;

            const refWidth = refSize * refAspectRatio;
            const refHeight = refSize;

            const scaleX = refWidth / processedWidth;
            const scaleY = refHeight / processedHeight;
            const cos = Math.cos(refRotation);
            const sin = Math.sin(refRotation);

            function toWorld(px, py) {
                let x = (px - processedWidth / 2) * scaleX;
                let y = (py - processedHeight / 2) * scaleY;

                x += refX;
                y += refY;

                if (refRotation !== 0) {
                    const dx = x - refX;
                    const dy = y - refY;
                    x = refX + dx * cos - dy * sin;
                    y = refY + dx * sin + dy * cos;
                }

                return { x, y };
            }

            const result = [];
            for (const r of rects) {
                if (Array.isArray(r)) {
                    result.push({
                        pos1: toWorld(r[0].x, r[0].y),
                        pos2: toWorld(r[1].x, r[1].y),
                        pos3: toWorld(r[2].x, r[2].y),
                        pos4: toWorld(r[3].x, r[3].y)
                    });
                } else {
                    result.push({
                        pos1: toWorld(r.x, r.y),
                        pos2: toWorld(r.x + r.w, r.y),
                        pos3: toWorld(r.x + r.w, r.y + r.h),
                        pos4: toWorld(r.x, r.y + r.h)
                    });
                }
            }

            return result;
        }

        function showVectorizePreview() {
            if (!isVectorizePreviewActive) return;
            window.vectorizeTempLines = vectorizePreviewLines;
        }

        function showVectorizeQuadsPreview() {
            if (!isQuadsPreviewActive) return;
            window.vectorizeTempQuads = vectorizePreviewQuads;
        }

        function showVectorizeTextColorPreview() {
            if (!isTextColorPreviewActive) return;
            window.vectorizeTempTextColor = vectorizePreviewTextColor;
            window.vectorizeTempTextColorBounds = vectorizePreviewTextColorBounds;
        }

        function terminateTextColorWorker() {
            if (textColorWorker) {
                textColorWorker.terminate();
                textColorWorker = null;
            }
            isVectorizing = false;
        }

        function hideVectorizePreview() {
            terminateTextColorWorker();
            isVectorizePreviewActive = false;
            isQuadsPreviewActive = false;
            isTextColorPreviewActive = false;
            window.vectorizeTempLines = null;
            window.vectorizeTempQuads = null;
            window.vectorizeTempTextColor = null;
            window.vectorizeTempTextColorBounds = null;
        }

        function convertTextColorToWorldCoordinates(points) {
            if (!points.length) return { items: [], bounds: null };

            const ref = referenceArray[currentReference];
            if (!ref || !ref.obj) return { items: [], bounds: null };

            const refX = ref.x;
            const refY = ref.y;
            const refSize = ref.size;
            const refRotation = ref.rotation * Math.PI / 180;
            const refAspectRatio = ref.obj.width / ref.obj.height;

            const refWidth = refSize * refAspectRatio;
            const refHeight = refSize;
            const cos = Math.cos(refRotation);
            const sin = Math.sin(refRotation);

            const items = [];
            for (const d of points) {
                const rawLX = (d.nx - 0.5) * refWidth;
                const rawLY = (d.ny - 0.5) * refHeight;
                const radWt = d.nr * refWidth;

                let lx = rawLX;
                let ly = rawLY;
                if (refRotation !== 0) {
                    lx = rawLX * cos - rawLY * sin;
                    ly = rawLX * sin + rawLY * cos;
                }

                const wtSize = (radWt / 0.004423) * 0.70;
                items.push({
                    pos: { x: refX + lx, y: refY + ly },
                    size: wtSize,
                    radWt: radWt,
                    color: { r: d.r, g: d.g, b: d.b, a: 255 }
                });
            }

            const toWorldCorner = (lx, ly) => refRotation !== 0
                ? { x: refX + lx * cos - ly * sin, y: refY + lx * sin + ly * cos }
                : { x: refX + lx, y: refY + ly };

            const halfW = refWidth / 2;
            const halfH = refHeight / 2;
            const bounds = [
                toWorldCorner(-halfW, -halfH),
                toWorldCorner(halfW, -halfH),
                toWorldCorner(halfW, halfH),
                toWorldCorner(-halfW, halfH)
            ];

            return { items, bounds };
        }

        function scheduleVectorizeUpdate() {
            if (vectorizeUpdateTimer) clearTimeout(vectorizeUpdateTimer);
            vectorizeUpdateTimer = setTimeout(() => {
                if (currentSourceImageData && tool === 'vectorize') {
                    if (vectorizeMode === 'quads') {
                        updateVectorizePreviewQuads();
                    } else {
                        updateVectorizePreview();
                    }
                }
                vectorizeUpdateTimer = null;
            }, 150);
        }

        function updateVectorizePreview() {
            if (!currentSourceImageData || isVectorizing) return;

            isVectorizing = true;
            const statusDiv = document.getElementById('vectorizeStatus');
            if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusProcessing + ' 0%...';

            const target = parseInt(document.getElementById('vectorizeTargetLines').value);
            const sensitivity = document.getElementById('vectorizeSensitivity').value;
            const denoiseLevel = parseInt(document.getElementById('vectorizeDenoise').value);
            const sharpness = parseFloat(document.getElementById('vectorizeSharpness').value);
            const simplifyFactor = parseFloat(document.getElementById('vectorizeSimplify').value);

            const preset = sensitivityPresets[sensitivity];
            let low = preset.low;
            let high = preset.high;

            if (sharpness > 1.2) {
                low = Math.min(120, low * 1.2);
                high = Math.min(200, high * 1.15);
            } else if (sharpness < 0.8) {
                low = Math.max(15, low * 0.85);
                high = Math.max(60, high * 0.9);
            }

            const worker = new Worker('scripts/vectorize-worker.js');

            worker.onmessage = function (e) {
                const result = e.data;

                if (result.error) {
                    console.error('Worker error:', result.error);
                    if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusError;
                    isVectorizing = false;
                    worker.terminate();
                    return;
                }

                if (result.lines !== undefined) {
                    vectorizeLines = result.lines;
                    document.getElementById('vectorizeLineCount').innerText = vectorizeLines.length;

                    if (vectorizeLines.length === 0) {
                        hideVectorizePreview();
                        if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusNoContours;
                        setTimeout(() => {
                            if (statusDiv && statusDiv.innerHTML === lang.vectorizeStatusNoContours) statusDiv.innerHTML = '';
                        }, 2000);
                    } else {
                        vectorizePreviewLines = convertLinesToWorldCoordinates(vectorizeLines, currentProcessedWidth, currentProcessedHeight);
                        isVectorizePreviewActive = true;
                        showVectorizePreview();

                        if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusDone + ` ${vectorizeLines.length} ${lang.vectorizeLinesText}`;
                        setTimeout(() => {
                            if (statusDiv && statusDiv.innerHTML === lang.vectorizeStatusDone + ` ${vectorizeLines.length} ${lang.vectorizeLinesText}`) statusDiv.innerHTML = '';
                        }, 2000);
                    }
                    isVectorizing = false;
                    worker.terminate();
                }
            };

            worker.onerror = function (e) {
                console.error('Worker error:', e);
                if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusError;
                isVectorizing = false;
                worker.terminate();
            };

            worker.postMessage({
                type: 'process',
                imageData: {
                    data: currentSourceImageData.data,
                    width: currentSourceImageData.width,
                    height: currentSourceImageData.height
                },
                params: {
                    low: low,
                    high: high,
                    denoiseLevel: denoiseLevel,
                    sharpness: sharpness,
                    simplifyFactor: simplifyFactor,
                    target: target
                }
            });
        }

        function updateVectorizePreviewQuads() {
            if (!currentSourceImageData || isVectorizing) return;

            isVectorizing = true;
            const statusDiv = document.getElementById('vectorizeStatus');
            if (statusDiv) statusDiv.innerHTML = (lang.vectorizeStatusProcessing || 'Обработка') + ' 0%...';

            const maxQuads = parseInt(document.getElementById('vectorizeQuadsTarget').value);
            const blurRadius = parseInt(document.getElementById('vectorizeQuadsBlur').value);
            const threshold = parseInt(document.getElementById('vectorizeQuadsThresh').value);
            const denoiseEnabled = document.getElementById('vectorizeQuadsDenoiseCheckbox').checked;
            const smoothModeEl = document.getElementById('vectorizeQuadsSmoothCheckbox');
            const smoothMode = smoothModeEl ? smoothModeEl.checked : false;
            const ignoreAlphaEl = document.getElementById('vectorizeQuadsIgnoreAlphaCheckbox');
            const ignoreTransparency = ignoreAlphaEl ? ignoreAlphaEl.checked : false;

            const worker = new Worker('scripts/vectorize-worker.js');

            worker.onmessage = function (e) {
                const result = e.data;

                if (result.error) {
                    console.error('Worker error:', result.error);
                    if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusError || 'Ошибка обработки';
                    isVectorizing = false;
                    worker.terminate();
                    return;
                }

                if (result.quads !== undefined) {
                    vectorizeQuads = result.quads;
                    currentQuadsOutWidth = result.outWidth;
                    currentQuadsOutHeight = result.outHeight;
                    document.getElementById('vectorizeLineCount').innerText = vectorizeQuads.length;

                    if (vectorizeQuads.length === 0) {
                        hideVectorizePreview();
                        if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusNoContours || 'Контуры не найдены';
                        setTimeout(() => {
                            if (statusDiv && statusDiv.innerHTML === (lang.vectorizeStatusNoContours || 'Контуры не найдены')) statusDiv.innerHTML = '';
                        }, 2000);
                    } else {
                        vectorizePreviewQuads = convertQuadsToWorldCoordinates(vectorizeQuads, currentQuadsOutWidth, currentQuadsOutHeight);
                        isQuadsPreviewActive = true;
                        showVectorizeQuadsPreview();

                        const optimizedSuffix = result.isAutoOptimized ? ` ${lang.autoOptimizedResolution}` : '';
                        const doneMsg = (lang.vectorizeStatusDone || 'Готово') + ` ${vectorizeQuads.length} ${lang.fillQuadsCount}${optimizedSuffix}`;
                        if (statusDiv) statusDiv.innerHTML = doneMsg;
                        setTimeout(() => {
                            if (statusDiv && statusDiv.innerHTML === doneMsg) statusDiv.innerHTML = '';
                        }, 2500);
                    }
                    isVectorizing = false;
                    worker.terminate();
                }
            };

            worker.onerror = function (e) {
                console.error('Worker error:', e);
                if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusError || 'Ошибка обработки';
                isVectorizing = false;
                worker.terminate();
            };

            worker.postMessage({
                type: 'process_quads',
                imageData: {
                    data: currentSourceImageData.data,
                    width: currentSourceImageData.width,
                    height: currentSourceImageData.height
                },
                params: {
                    maxQuads: maxQuads,
                    blurRadius: blurRadius,
                    threshold: threshold,
                    denoiseEnabled: denoiseEnabled,
                    smoothMode: smoothMode,
                    ignoreTransparency: ignoreTransparency
                }
            });
        }

        function updateVectorizePreviewTextColor() {
            const img = getCurrentReferenceImage();
            if (!img) return;

            terminateTextColorWorker();
            isVectorizing = true;
            isTextColorPreviewActive = false;
            window.vectorizeTempTextColor = null;
            window.vectorizeTempTextColorBounds = null;

            const statusDiv = document.getElementById('vectorizeStatus');
            const countEl = document.getElementById('vectorizeLineCount');
            if (countEl) countEl.innerText = '0';
            if (statusDiv) {
                statusDiv.style.color = '#aaa';
                statusDiv.innerHTML = (lang.vectorizeStatusProcessing || '⏳ Обработка') + ' 0%...';
            }

            const srcW = img.naturalWidth || img.width || 512;
            const srcH = img.naturalHeight || img.height || 512;
            const aspect = srcH / srcW;
            let workW = 480;
            let workH = Math.max(1, Math.round(workW * aspect));
            if (workH > 640) {
                workH = 640;
                workW = Math.max(1, Math.round(workH / aspect));
            }

            const sampleCanvas = document.createElement('canvas');
            sampleCanvas.width = workW;
            sampleCanvas.height = workH;
            const sampleCtx = sampleCanvas.getContext('2d');
            sampleCtx.imageSmoothingEnabled = true;
            sampleCtx.imageSmoothingQuality = 'high';
            sampleCtx.drawImage(img, 0, 0, workW, workH);
            const sampleImgData = sampleCtx.getImageData(0, 0, workW, workH);

            const budget = parseInt(document.getElementById('vectorizeTextColorTarget').value, 10) || 4000;
            const detailInput = document.getElementById('vectorizeTextColorDetail');
            const edgeSensitivity = Math.max(0.1, Math.min(2.5, parseFloat(detailInput ? detailInput.value : 1.0) || 1.0));

            const worker = new Worker('scripts/vectorize-worker.js');
            textColorWorker = worker;

            worker.onmessage = function (e) {
                if (textColorWorker !== worker) return;
                const result = e.data;
                if (!result) return;

                if (result.type === 'error') {
                    console.error('Worker error:', result.error);
                    if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusError || '❌ Ошибка обработки';
                    terminateTextColorWorker();
                    return;
                }

                if (result.type === 'progress') {
                    vectorizeTextColorFull = result.elements || [];
                    vectorizeTextColorPoints = vectorizeTextColorFull;
                    if (countEl) countEl.innerText = vectorizeTextColorPoints.length;
                    if (vectorizeTextColorPoints.length > 0) {
                        const conv = convertTextColorToWorldCoordinates(vectorizeTextColorPoints);
                        vectorizePreviewTextColor = conv.items;
                        vectorizePreviewTextColorBounds = conv.bounds;
                        isTextColorPreviewActive = true;
                        showVectorizeTextColorPreview();
                    }
                    if (statusDiv) {
                        statusDiv.innerHTML = (lang.vectorizeStatusProcessing || '⏳ Обработка') + ` ${result.percent}%...`;
                    }
                    return;
                }

                if (result.type === 'done') {
                    vectorizeTextColorFull = result.elements || [];
                    vectorizeTextColorPoints = vectorizeTextColorFull;
                    if (countEl) countEl.innerText = vectorizeTextColorPoints.length;

                    if (vectorizeTextColorPoints.length === 0) {
                        isTextColorPreviewActive = false;
                        window.vectorizeTempTextColor = null;
                        window.vectorizeTempTextColorBounds = null;
                        if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusNoContours || '⚠️ Не найдено контуров';
                    } else {
                        const conv = convertTextColorToWorldCoordinates(vectorizeTextColorPoints);
                        vectorizePreviewTextColor = conv.items;
                        vectorizePreviewTextColorBounds = conv.bounds;
                        isTextColorPreviewActive = true;
                        showVectorizeTextColorPreview();

                        const doneMsg = (lang.vectorizeStatusDone || '✅ Готово') + ` ${vectorizeTextColorPoints.length} ${lang.vectorizeTextColorText || 'точек'}`;
                        if (statusDiv) statusDiv.innerHTML = doneMsg;
                        setTimeout(() => {
                            if (statusDiv && statusDiv.innerHTML === doneMsg) statusDiv.innerHTML = '';
                        }, 2500);
                    }
                    terminateTextColorWorker();
                }
            };

            worker.onerror = function (e) {
                if (textColorWorker !== worker) return;
                console.error('Worker error:', e);
                if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusError || '❌ Ошибка обработки';
                terminateTextColorWorker();
            };

            worker.postMessage({
                type: 'process_text_color',
                imageData: {
                    data: sampleImgData.data,
                    width: workW,
                    height: workH
                },
                params: {
                    budget: budget,
                    edgeSensitivity: edgeSensitivity,
                    clampToRect: true
                }
            }, [sampleImgData.data.buffer]);
        }

        function processVectorize() {
            if (vectorizeMode === 'textColor') {
                if (loadImageFromReference()) {
                    updateVectorizePreviewTextColor();
                }
                return;
            }
            if (loadImageFromReference()) {
                scheduleVectorizeUpdate();
            }
        }

        function autoOptimizeVectorize() {
            if (vectorizeMode === 'quads') {
                autoOptimizeVectorizeQuads();
            } else {
                autoOptimizeVectorizeLines();
            }
        }

        function autoOptimizeVectorizeLines() {
            if (!loadImageFromReference()) return; 

            const target = parseInt(document.getElementById('vectorizeTargetLines').value);
            const denoiseLevel = parseInt(document.getElementById('vectorizeDenoise').value);
            const statusDiv = document.getElementById('vectorizeStatus');

            if (statusDiv) statusDiv.innerHTML = lang.vectorizeAutoProgress + ": 0%...";

            const tests = [
                { low: 98, high: 178, sharp: 0.32, simp: 1.95, id: 0 },
                { low: 95, high: 175, sharp: 0.34, simp: 1.92, id: 1 },
                { low: 93, high: 173, sharp: 0.36, simp: 1.89, id: 2 },
                { low: 90, high: 170, sharp: 0.38, simp: 1.86, id: 3 },
                { low: 88, high: 168, sharp: 0.4, simp: 1.83, id: 4 },
                { low: 86, high: 166, sharp: 0.42, simp: 1.8, id: 5 },
                { low: 84, high: 164, sharp: 0.44, simp: 1.78, id: 6 },
                { low: 82, high: 162, sharp: 0.46, simp: 1.76, id: 7 },
                { low: 80, high: 160, sharp: 0.48, simp: 1.74, id: 8 },
                { low: 78, high: 158, sharp: 0.5, simp: 1.72, id: 9 },

                { low: 76, high: 156, sharp: 0.52, simp: 1.7, id: 10 },
                { low: 74, high: 154, sharp: 0.54, simp: 1.68, id: 11 },
                { low: 72, high: 152, sharp: 0.56, simp: 1.66, id: 12 },
                { low: 70, high: 150, sharp: 0.58, simp: 1.64, id: 13 },
                { low: 68, high: 148, sharp: 0.6, simp: 1.62, id: 14 },
                { low: 66, high: 146, sharp: 0.62, simp: 1.6, id: 15 },
                { low: 64, high: 144, sharp: 0.64, simp: 1.58, id: 16 },
                { low: 62, high: 142, sharp: 0.66, simp: 1.56, id: 17 },
                { low: 60, high: 140, sharp: 0.68, simp: 1.54, id: 18 },

                { low: 58, high: 138, sharp: 0.7, simp: 1.52, id: 19 },
                { low: 56, high: 136, sharp: 0.72, simp: 1.5, id: 20 },
                { low: 54, high: 135, sharp: 0.74, simp: 1.48, id: 21 },
                { low: 52, high: 134, sharp: 0.76, simp: 1.46, id: 22 },
                { low: 50, high: 133, sharp: 0.78, simp: 1.44, id: 23 },
                { low: 48, high: 132, sharp: 0.8, simp: 1.42, id: 24 },
                { low: 46, high: 131, sharp: 0.82, simp: 1.4, id: 25 },
                { low: 45, high: 130, sharp: 0.84, simp: 1.38, id: 26 },
                { low: 44, high: 129, sharp: 0.86, simp: 1.36, id: 27 },
                { low: 43, high: 128, sharp: 0.88, simp: 1.34, id: 28 },
                { low: 42, high: 128, sharp: 0.9, simp: 1.32, id: 29 },
                { low: 41, high: 127, sharp: 0.92, simp: 1.3, id: 30 },
                { low: 40, high: 126, sharp: 0.94, simp: 1.28, id: 31 },
                { low: 39, high: 125, sharp: 0.96, simp: 1.26, id: 32 },
                { low: 38, high: 125, sharp: 0.98, simp: 1.24, id: 33 },
                { low: 37, high: 124, sharp: 1.0, simp: 1.22, id: 34 },
                { low: 36, high: 124, sharp: 1.0, simp: 1.2, id: 35 },
                { low: 35, high: 123, sharp: 1.02, simp: 1.18, id: 36 },

                { low: 34, high: 122, sharp: 1.04, simp: 1.16, id: 37 },
                { low: 33, high: 121, sharp: 1.06, simp: 1.14, id: 38 },
                { low: 32, high: 120, sharp: 1.08, simp: 1.12, id: 39 },
                { low: 31, high: 119, sharp: 1.1, simp: 1.1, id: 40 },
                { low: 30, high: 118, sharp: 1.12, simp: 1.08, id: 41 },
                { low: 29, high: 117, sharp: 1.14, simp: 1.06, id: 42 },
                { low: 28, high: 116, sharp: 1.16, simp: 1.04, id: 43 },
                { low: 27, high: 115, sharp: 1.18, simp: 1.02, id: 44 },
                { low: 26, high: 114, sharp: 1.2, simp: 1.0, id: 45 },

                { low: 24, high: 112, sharp: 1.22, simp: 0.97, id: 46 },
                { low: 22, high: 110, sharp: 1.25, simp: 0.94, id: 47 },
                { low: 20, high: 108, sharp: 1.28, simp: 0.91, id: 48 },
                { low: 18, high: 105, sharp: 1.3, simp: 0.88, id: 49 }
            ];

            let completedTests = 0;
            const results = [];

            const worker = new Worker('scripts/vectorize-worker.js');

            function finishOptimization() {
                let bestResult = null;
                let bestDiff = Infinity;

                for (const result of results) {
                    if (result.error) continue;
                    const diff = Math.abs(result.linesCount - target);
                    if (diff < bestDiff) {
                        bestDiff = diff;
                        bestResult = result;
                    }
                }

                if (bestResult && bestResult.linesCount > 0) {
                    const bestParams = bestResult.params;

                    document.getElementById('vectorizeSharpness').value = bestParams.sharp;
                    document.getElementById('vectorizeSharpnessVal').innerText = bestParams.sharp;
                    document.getElementById('vectorizeSimplify').value = bestParams.simp;
                    document.getElementById('vectorizeSimplifyVal').innerText = bestParams.simp;

                    const sensitivity = bestParams.low <= 30 ? 'sharp' : (bestParams.low >= 50 ? 'soft' : 'balanced');
                    document.getElementById('vectorizeSensitivity').value = sensitivity;

                    setTimeout(() => { updateVectorizePreview(); }, 100);

                    if (statusDiv) {
                        statusDiv.innerHTML = lang.vectorizeStatusOptimized + ` ${bestResult.linesCount} ${lang.vectorizeLinesText}`;
                        setTimeout(() => {
                            if (statusDiv && statusDiv.innerHTML.includes(lang.vectorizeStatusOptimized)) statusDiv.innerHTML = '';
                        }, 3000);
                    }
                } else {
                    if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusAutoOptimizationFailed;
                }
                worker.terminate();
            }

            worker.onmessage = function (e) {
                if (e.data.type === 'auto_result') {
                    results.push(e.data);
                    completedTests++;
                    const percent = Math.round((completedTests / tests.length) * 100);
                    if (statusDiv) statusDiv.innerHTML = lang.vectorizeAutoProgress + `: ${percent}%...`;
                }
                else if (e.data.type === 'auto_done') {
                    finishOptimization();
                }
            };

            worker.onerror = function (e) {
                console.error('Worker error:', e);
                if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusError;
                worker.terminate();
            };

            worker.postMessage({
                type: 'auto_batch',
                imageData: {
                    data: currentSourceImageData.data,
                    width: currentSourceImageData.width,
                    height: currentSourceImageData.height
                },
                tests: tests,
                target: target,
                denoiseLevel: denoiseLevel
            });
        }

        function autoOptimizeVectorizeQuads() {
            if (!loadImageFromReference()) return;

            const target = parseInt(document.getElementById('vectorizeQuadsTarget').value);
            const ignoreAlphaEl = document.getElementById('vectorizeQuadsIgnoreAlphaCheckbox');
            const ignoreTransparency = ignoreAlphaEl ? ignoreAlphaEl.checked : false;
            const statusDiv = document.getElementById('vectorizeStatus');

            if (statusDiv) statusDiv.innerHTML = (lang.vectorizeAutoProgress || 'Автоподбор') + ": 0%...";

            const blurValues = [1, 2, 3, 4, 5, 6];
            const threshValues = [130, 150, 170, 190, 210, 230];

            const tests = [];
            let testId = 0;
            for (const blur of blurValues) {
                for (const thresh of threshValues) {
                    tests.push({ blur: blur, thresh: thresh, id: testId++ });
                }
            }

            let completedTests = 0;
            const results = [];

            const worker = new Worker('scripts/vectorize-worker.js');

            function blurRangePenalty(blur) {
                if (blur >= 2 && blur <= 4) return 0;
                if (blur < 2) return (2 - blur);
                return (blur - 4);
            }

            function finishQuadsOptimization() {
                let bestResult = null;
                let bestScore = Infinity;

                for (const result of results) {
                    if (result.error || result.quadsCount === 0) continue;

                    const countDiff = Math.abs(result.quadsCount - target) / target;
                    const singleFraction = result.singleCount / result.quadsCount;
                    const downscalePenalty = result.isAutoOptimized ? 1 : 0;
                    const thicknessPenalty = blurRangePenalty(result.params.blur);

                    const score = countDiff * 1.0 + singleFraction * 1.5 + downscalePenalty * 2.0 + thicknessPenalty * 0.35;

                    if (score < bestScore) {
                        bestScore = score;
                        bestResult = result;
                    }
                }

                if (bestResult) {
                    const bestParams = bestResult.params;

                    document.getElementById('vectorizeQuadsBlur').value = bestParams.blur;
                    document.getElementById('vectorizeQuadsBlurVal').innerText = bestParams.blur;
                    document.getElementById('vectorizeQuadsThresh').value = bestParams.thresh;
                    document.getElementById('vectorizeQuadsThreshVal').innerText = bestParams.thresh;
                    document.getElementById('vectorizeQuadsDenoiseCheckbox').checked = true;

                    setTimeout(() => { updateVectorizePreviewQuads(); }, 100);

                    if (statusDiv) {
                        const doneMsg = (lang.vectorizeStatusOptimized || 'Оптимизировано:') + ` ${bestResult.quadsCount} квадов`;
                        statusDiv.innerHTML = doneMsg;
                        setTimeout(() => {
                            if (statusDiv && statusDiv.innerHTML === doneMsg) statusDiv.innerHTML = '';
                        }, 3000);
                    }
                } else {
                    if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusAutoOptimizationFailed || 'Автоподбор не удался';
                }
                worker.terminate();
            }

            worker.onmessage = function (e) {
                if (e.data.type === 'auto_result_quads') {
                    results.push(e.data);
                    completedTests++;
                    const percent = Math.round((completedTests / tests.length) * 100);
                    if (statusDiv) statusDiv.innerHTML = (lang.vectorizeAutoProgress || 'Автоподбор') + `: ${percent}%...`;
                }
                else if (e.data.type === 'auto_done_quads') {
                    finishQuadsOptimization();
                }
            };

            worker.onerror = function (e) {
                console.error('Worker error:', e);
                if (statusDiv) statusDiv.innerHTML = lang.vectorizeStatusError || 'Ошибка обработки';
                worker.terminate();
            };

            worker.postMessage({
                type: 'auto_batch_quads',
                imageData: {
                    data: currentSourceImageData.data,
                    width: currentSourceImageData.width,
                    height: currentSourceImageData.height
                },
                tests: tests,
                target: target,
                ignoreTransparency: ignoreTransparency
            });
        }

        function resetSettings() {
            if (vectorizeMode === 'textColor') {
                terminateTextColorWorker();
                const tcTarget = document.getElementById('vectorizeTextColorTarget');
                const tcTargetVal = document.getElementById('vectorizeTextColorTargetVal');
                const tcDetail = document.getElementById('vectorizeTextColorDetail');
                const tcDetailNum = document.getElementById('vectorizeTextColorDetailNumber');
                if (tcTarget) tcTarget.value = "4000";
                if (tcTargetVal) tcTargetVal.innerText = "4000";
                if (tcDetail) tcDetail.value = "1.0";
                if (tcDetailNum) tcDetailNum.value = "1.0";
                vectorizeTextColorPoints = [];
                vectorizeTextColorFull = [];
                vectorizePreviewTextColor = [];
                vectorizePreviewTextColorBounds = null;
                hideVectorizePreview();
                const countEl = document.getElementById('vectorizeLineCount');
                if (countEl) countEl.innerText = '0';
                const statusDiv = document.getElementById('vectorizeStatus');
                if (statusDiv) statusDiv.innerHTML = '';
                return;
            }
            if (vectorizeMode === 'quads') {
                document.getElementById('vectorizeQuadsTarget').value = "8000";
                document.getElementById('vectorizeQuadsTargetVal').innerText = "8000";
                document.getElementById('vectorizeQuadsBlur').value = "3";
                document.getElementById('vectorizeQuadsBlurVal').innerText = "3";
                document.getElementById('vectorizeQuadsThresh').value = "220";
                document.getElementById('vectorizeQuadsThreshVal').innerText = "220";
                document.getElementById('vectorizeQuadsDenoiseCheckbox').checked = false;
                const smoothCb = document.getElementById('vectorizeQuadsSmoothCheckbox');
                if (smoothCb) smoothCb.checked = false;
                const ignoreAlphaCb = document.getElementById('vectorizeQuadsIgnoreAlphaCheckbox');
                if (ignoreAlphaCb) ignoreAlphaCb.checked = false;
            } else {
                const targetSlider = document.getElementById('vectorizeTargetLines');
                targetSlider.value = "2000";
                document.getElementById('vectorizeTargetVal').innerText = "2000";
                document.getElementById('vectorizeSensitivity').value = "balanced";
                document.getElementById('vectorizeDenoise').value = "1";
                document.getElementById('vectorizeSharpness').value = "1.0";
                document.getElementById('vectorizeSharpnessVal').innerText = "1.0";
                document.getElementById('vectorizeSimplify').value = "1.0";
                document.getElementById('vectorizeSimplifyVal').innerText = "1.0";
            }

            if (currentSourceImageData) {
                scheduleVectorizeUpdate();
            }
        }

        function applyVectorizeToCanvas() {
            if (vectorizeMode === 'textColor') {
                applyVectorizeTextColorToCanvas();
            } else if (vectorizeMode === 'quads') {
                applyVectorizeQuadsToCanvas();
            } else {
                applyVectorizeLinesToCanvas();
            }
        }

        function applyVectorizeTextColorToCanvas() {
            if (typeof isLayerLocked === 'function' && isLayerLocked(getActiveLayerId())) {
                if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
                return;
            }
            if (!vectorizeTextColorPoints.length) {
                alert(lang.vectorizeApplyNoTextColor || "Нет точек для применения! Сначала обработайте изображение.");
                return;
            }

            const worldDots = convertTextColorToWorldCoordinates(vectorizeTextColorPoints).items;
            const addedItems = [];
            const curLayer = (typeof getActiveLayerId === 'function') ? getActiveLayerId() : 1;
            const textPrefix = (typeof lang !== 'undefined' && lang.textObj) ? lang.textObj : "Текст";
            const wtScale = (typeof WT_TEXT_SIZE_SCALE === 'number') ? WT_TEXT_SIZE_SCALE : 0.018;
            const wtBaseline = (typeof WT_TEXT_BASELINE_OFFSET === 'number') ? WT_TEXT_BASELINE_OFFSET : 0.43;
            const wtXOffEm = (typeof WT_TEXT_X_OFFSET_EM === 'number') ? WT_TEXT_X_OFFSET_EM : 0.018;
            const wtCircleScale = (typeof WT_SYMBOL_CIRCLE_SCALE === 'number') ? WT_SYMBOL_CIRCLE_SCALE : 0.96;
            const wtCircleXOffEm = (typeof WT_SYMBOL_CIRCLE_X_OFFSET_EM === 'number') ? WT_SYMBOL_CIRCLE_X_OFFSET_EM : (0.5 * (1 - wtCircleScale));
            const wtCircleYOffEm = (typeof WT_SYMBOL_CIRCLE_Y_OFFSET_EM === 'number') ? WT_SYMBOL_CIRCLE_Y_OFFSET_EM : -(0.3555 - wtCircleScale * 0.3166);
            const wtDotRadiusEm = (754.0 / 2048) * wtCircleScale;
            const wtDotCenterEm = 648.5 / 2048;
            const wtDotTotalEm = 2043.0 / 2048;
            const renderedXShiftEm = wtXOffEm + wtCircleXOffEm - 0.5 * (1 - wtCircleScale) * wtDotTotalEm;
            const renderedYShiftEm = wtBaseline + wtCircleYOffEm - wtCircleScale * wtDotCenterEm;
            let idCounter = 0;

            for (const d of worldDots) {
                while (objects.has(idCounter.toString())) idCounter++;
                const objIdStr = (idCounter++).toString();
                const wtSize = d.radWt / (wtScale * wtDotRadiusEm);
                const fontSizeSight = wtSize * wtScale;
                const posX = d.pos.x - renderedXShiftEm * fontSizeSight;
                const posY = d.pos.y - renderedYShiftEm * fontSizeSight;
                const object = {
                    name: textPrefix + " " + objIdStr,
                    type: "text",
                    text: "┒",
                    pos: { x: rnd(posX), y: rnd(posY) },
                    size: rnd(wtSize),
                    align: 0,
                    move: false,
                    color: { r: d.color.r, g: d.color.g, b: d.color.b, a: 255 },
                    highlight: false,
                    selected: false,
                    layer: curLayer
                };
                objects.set(objIdStr, object);
                addedItems.push({ id: objIdStr, object: object });
            }

            pushEvent("add_multiple", addedItems);

            refreshObjectsList(true);
            hideVectorizePreview();
        }

        function applyVectorizeLinesToCanvas() {
            if (typeof isLayerLocked === 'function' && isLayerLocked(getActiveLayerId())) {
                if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
                return;
            }
            if (!vectorizeLines.length) {
                alert("Нет линий для применения! Сначала обработайте изображение.");
                return;
            }

            const worldLines = convertLinesToWorldCoordinates(vectorizeLines, currentProcessedWidth, currentProcessedHeight);
            const addedItems = [];
            const curLayer = (typeof getActiveLayerId === 'function') ? getActiveLayerId() : 1;

            for (const line of worldLines) {
                const objIdStr = nextId().toString();
                const object = {
                    name: lang.line + objIdStr,
                    type: "line",
                    start: { x: rnd(line.start.x), y: rnd(line.start.y) },
                    end: { x: rnd(line.end.x), y: rnd(line.end.y) },
                    selected: false,
                    layer: curLayer
                };
                objects.set(objIdStr, object);
                addedItems.push({ id: objIdStr, object: object });
            }

            pushEvent("add_multiple", addedItems);

            refreshObjectsList(true);
            hideVectorizePreview();
        }

        function applyVectorizeQuadsToCanvas() {
            if (typeof isLayerLocked === 'function' && isLayerLocked(getActiveLayerId())) {
                if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
                return;
            }
            if (!vectorizeQuads.length) {
                alert("Нет квадов для применения! Сначала обработайте изображение.");
                return;
            }

            const worldQuads = convertQuadsToWorldCoordinates(vectorizeQuads, currentQuadsOutWidth, currentQuadsOutHeight);
            const addedItems = [];
            const curLayer = (typeof getActiveLayerId === 'function') ? getActiveLayerId() : 1;

            for (const q of worldQuads) {
                const objIdStr = nextId().toString();
                const object = {
                    name: (lang.quad || "Квад ") + objIdStr,
                    type: "quad",
                    pos1: { x: rnd(q.pos1.x), y: rnd(q.pos1.y) },
                    pos2: { x: rnd(q.pos2.x), y: rnd(q.pos2.y) },
                    pos3: { x: rnd(q.pos3.x), y: rnd(q.pos3.y) },
                    pos4: { x: rnd(q.pos4.x), y: rnd(q.pos4.y) },
                    selected: false,
                    layer: curLayer
                };
                objects.set(objIdStr, object);
                addedItems.push({ id: objIdStr, object: object });
            }

            pushEvent("add_multiple", addedItems);

            refreshObjectsList(true);
            hideVectorizePreview();
        }

        function setupVectorizeEvents() {
            const targetSlider = document.getElementById('vectorizeTargetLines');
            const targetVal = document.getElementById('vectorizeTargetVal');
            const maxLinesSpan = document.getElementById('vectorizeMaxLines');
            const sensitivity = document.getElementById('vectorizeSensitivity');
            const denoise = document.getElementById('vectorizeDenoise');
            const sharpness = document.getElementById('vectorizeSharpness');
            const sharpnessVal = document.getElementById('vectorizeSharpnessVal');
            const simplify = document.getElementById('vectorizeSimplify');
            const simplifyVal = document.getElementById('vectorizeSimplifyVal');
            const processBtn = document.getElementById('vectorizeProcessBtn');
            const autoBtn = document.getElementById('vectorizeAutoBtn');
            const resetBtn = document.getElementById('vectorizeResetBtn');
            const applyBtn = document.getElementById('vectorizeApplyBtn');

            if (maxLinesSpan) maxLinesSpan.innerText = targetSlider.max;

            targetSlider.addEventListener('input', () => {
                targetVal.innerText = targetSlider.value;
                if (tool === 'vectorize') scheduleVectorizeUpdate();
            });

            sensitivity.addEventListener('change', () => {
                if (tool === 'vectorize') scheduleVectorizeUpdate();
            });
            denoise.addEventListener('change', () => {
                if (tool === 'vectorize') scheduleVectorizeUpdate();
            });

            sharpness.addEventListener('input', () => {
                sharpnessVal.innerText = sharpness.value;
                if (tool === 'vectorize') scheduleVectorizeUpdate();
            });

            simplify.addEventListener('input', () => {
                simplifyVal.innerText = simplify.value;
                if (tool === 'vectorize') scheduleVectorizeUpdate();
            });

            processBtn.onclick = () => processVectorize();
            autoBtn.onclick = () => autoOptimizeVectorize();
            resetBtn.onclick = resetSettings;
            applyBtn.onclick = () => applyVectorizeToCanvas();

            const quadsTarget = document.getElementById('vectorizeQuadsTarget');
            const quadsTargetVal = document.getElementById('vectorizeQuadsTargetVal');
            const quadsMaxSpan = document.getElementById('vectorizeQuadsMaxLines');
            const quadsBlur = document.getElementById('vectorizeQuadsBlur');
            const quadsBlurVal = document.getElementById('vectorizeQuadsBlurVal');
            const quadsThresh = document.getElementById('vectorizeQuadsThresh');
            const quadsThreshVal = document.getElementById('vectorizeQuadsThreshVal');
            const quadsDenoise = document.getElementById('vectorizeQuadsDenoiseCheckbox');
            const quadsSmooth = document.getElementById('vectorizeQuadsSmoothCheckbox');
            const quadsIgnoreAlpha = document.getElementById('vectorizeQuadsIgnoreAlphaCheckbox');

            if (quadsMaxSpan) quadsMaxSpan.innerText = quadsTarget.max;

            quadsTarget.addEventListener('input', () => {
                quadsTargetVal.innerText = quadsTarget.value;
                if (tool === 'vectorize') scheduleVectorizeUpdate();
            });

            quadsBlur.addEventListener('input', () => {
                quadsBlurVal.innerText = quadsBlur.value;
                if (tool === 'vectorize') scheduleVectorizeUpdate();
            });

            quadsThresh.addEventListener('input', () => {
                quadsThreshVal.innerText = quadsThresh.value;
                if (tool === 'vectorize') scheduleVectorizeUpdate();
            });

            quadsDenoise.addEventListener('change', () => {
                if (tool === 'vectorize') scheduleVectorizeUpdate();
            });

            if (quadsSmooth) {
                quadsSmooth.addEventListener('change', () => {
                    if (tool === 'vectorize') scheduleVectorizeUpdate();
                });
            }

            if (quadsIgnoreAlpha) {
                quadsIgnoreAlpha.addEventListener('change', () => {
                    if (tool === 'vectorize') scheduleVectorizeUpdate();
                });
            }

            const tcTarget = document.getElementById('vectorizeTextColorTarget');
            const tcTargetVal = document.getElementById('vectorizeTextColorTargetVal');
            const tcMaxSpan = document.getElementById('vectorizeTextColorMaxCount');
            const tcDetail = document.getElementById('vectorizeTextColorDetail');
            const tcDetailNum = document.getElementById('vectorizeTextColorDetailNumber');

            if (tcMaxSpan && tcTarget) tcMaxSpan.innerText = tcTarget.max;

            if (tcTarget) {
                tcTarget.addEventListener('input', () => {
                    const val = parseInt(tcTarget.value, 10);
                    if (tcTargetVal) tcTargetVal.innerText = val;
                    if (!isVectorizing && vectorizeTextColorFull.length > 0 && val <= vectorizeTextColorFull.length) {
                        vectorizeTextColorPoints = vectorizeTextColorFull.slice(0, val);
                        const countEl = document.getElementById('vectorizeLineCount');
                        if (countEl) countEl.innerText = vectorizeTextColorPoints.length;
                        const conv = convertTextColorToWorldCoordinates(vectorizeTextColorPoints);
                        vectorizePreviewTextColor = conv.items;
                        vectorizePreviewTextColorBounds = conv.bounds;
                        isTextColorPreviewActive = true;
                        showVectorizeTextColorPreview();
                    }
                });
            }

            function syncTextColorDetail(rawVal, fromNumberInput) {
                const val = parseFloat(rawVal);
                if (isNaN(val)) return;
                const clamped = Math.max(0.1, Math.min(2.5, Math.round(val * 100) / 100));
                if (tcDetail) tcDetail.value = clamped;
                if (!fromNumberInput && tcDetailNum) tcDetailNum.value = clamped;
            }

            if (tcDetail) {
                tcDetail.addEventListener('input', () => {
                    syncTextColorDetail(tcDetail.value, false);
                });
            }

            if (tcDetailNum) {
                tcDetailNum.addEventListener('input', () => {
                    const val = parseFloat(tcDetailNum.value);
                    if (!isNaN(val)) {
                        syncTextColorDetail(val, true);
                    }
                });
                tcDetailNum.addEventListener('change', () => {
                    let val = parseFloat(tcDetailNum.value);
                    if (isNaN(val)) val = 1.0;
                    const clamped = Math.max(0.1, Math.min(2.5, Math.round(val * 100) / 100));
                    tcDetailNum.value = clamped;
                    if (tcDetail) tcDetail.value = clamped;
                });
            }
        }

        function setVectorizeMode(mode) {
            if (mode !== 'lines' && mode !== 'quads' && mode !== 'textColor') return;
            if (vectorizeMode === mode) return;

            vectorizeMode = mode;

            const linesBtn = document.getElementById('vectorizeModeLinesBtn');
            const quadsBtn = document.getElementById('vectorizeModeQuadsBtn');
            const tcBtn = document.getElementById('vectorizeModeTextColorBtn');
            const linesSettings = document.getElementById('vectorizeLinesSettings');
            const quadsSettings = document.getElementById('vectorizeQuadsSettings');
            const tcSettings = document.getElementById('vectorizeTextColorSettings');
            const autoBtn = document.getElementById('vectorizeAutoBtn');
            const createdLabel = document.getElementById('vectorizeLinesCreatedLabel');
            const countEl = document.getElementById('vectorizeLineCount');
            const statusDiv = document.getElementById('vectorizeStatus');

            function applyBtnStyle(btn, active) {
                if (!btn) return;
                if (active) {
                    btn.style.background = 'var(--input-bg)';
                    btn.style.border = '1px solid transparent';
                } else {
                    btn.style.background = 'transparent';
                    btn.style.border = '1px solid var(--border-col)';
                }
            }

            applyBtnStyle(linesBtn, mode === 'lines');
            applyBtnStyle(quadsBtn, mode === 'quads');
            applyBtnStyle(tcBtn, mode === 'textColor');

            if (linesSettings) linesSettings.style.display = (mode === 'lines') ? 'flex' : 'none';
            if (quadsSettings) quadsSettings.style.display = (mode === 'quads') ? 'flex' : 'none';
            if (tcSettings) tcSettings.style.display = (mode === 'textColor') ? 'flex' : 'none';
            if (autoBtn) autoBtn.style.display = (mode === 'textColor') ? 'none' : '';
            if (createdLabel) {
                createdLabel.innerHTML = (mode === 'textColor')
                    ? (lang.vectorizeTextColorCreatedLabel || 'Точек создано')
                    : (lang.vectorizeLinesCreatedLabel || 'Линий создано');
            }

            hideVectorizePreview();
            if (countEl) countEl.innerText = '0';
            if (statusDiv) statusDiv.innerHTML = '';

            if (currentSourceImageData && mode !== 'textColor') {
                scheduleVectorizeUpdate();
            }
        }
        window.setVectorizeMode = setVectorizeMode;
        window.getVectorizeMode = () => vectorizeMode;

        let panelVisible = false;
        function toggleVectorizePanel(forceShow) {
            if (forceShow === true) {
                panelVisible = true;
                vectorizePanel.style.display = 'flex';
                if (loadImageFromReference() && vectorizeMode !== 'textColor') {
                    scheduleVectorizeUpdate();
                }
            } else if (forceShow === false) {
                panelVisible = false;
                vectorizePanel.style.display = 'none';
                hideVectorizePreview();
            } else {
                panelVisible = !panelVisible;
                vectorizePanel.style.display = panelVisible ? 'flex' : 'none';
                if (panelVisible) {
                    if (loadImageFromReference() && vectorizeMode !== 'textColor') {
                        scheduleVectorizeUpdate();
                    }
                } else {
                    hideVectorizePreview();
                }
            }
        }

        function checkToolChange() {
            if (tool !== 'vectorize') {
                if (vectorizePanel.style.display === 'flex') {
                    vectorizePanel.style.display = 'none';
                    panelVisible = false;
                }
                hideVectorizePreview();
            }
        }

        setInterval(checkToolChange, 100);

        setupVectorizeEvents();

        window.vectorizeTempLines = null;
        window.vectorizeTempQuads = null;
        window.vectorizeTempTextColor = null;
        window.vectorizeTempTextColorBounds = null;

        window.hideVectorizePreview = hideVectorizePreview;
    }
})();
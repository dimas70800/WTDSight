let objects = new Map; // All drawn stuff
window.objects = objects;

// Lines drawing mode
let startPos = null;

// Quads drawing mode
let quadPos = [];

let drawing = false;

function clearIntermediateDrawing() {
    quadPos = [];
    if (typeof clearHatchState === 'function') {
        clearHatchState();
    }
    if (typeof cancelEraser === 'function') {
        cancelEraser();
    }
    if (typeof cancelBrush === 'function') {
        cancelBrush();
    }
}

function nextId() {
    let i = 0;
    while (objects.has(i.toString())) {
        i++;
    }
    return i;
}

function clearEverything() {
    if (confirm(lang === ru ? "Рисунок будет полностью стёрт, продолжить?" : "The drawing will be entirely cleared, continue?")) {
        const curLayers = (typeof getLayers === 'function') ? getLayers() : [];
        const hasLockedLayers = curLayers.some(l => l.locked);
        const hasUnlockedLayers = curLayers.some(l => !l.locked);

        if (hasLockedLayers && !hasUnlockedLayers) {
            if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
            return;
        }

        for (const [id, obj] of objects) {
            const layerId = obj.layer || 1;
            if (typeof isLayerLocked !== 'function' || !isLayerLocked(layerId)) {
                objects.delete(id);
            }
        }

        if (typeof clearUnlockedLayers === 'function') {
            clearUnlockedLayers();
        }

        clearEvents();
        refreshObjectsList();
        if (typeof unselectAnyObjects === 'function') unselectAnyObjects();

        if (hasLockedLayers && typeof notifyLayerLocked === 'function') {
            notifyLayerLocked();
        }
    }
}

function startDrawing(pos) {
    if (typeof isLayerLocked === 'function' && isLayerLocked(getActiveLayerId())) {
        if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
        return;
    }

    switch (tool) {
        case "lines":
            startPos = startPos = {
                x: Math.round(pos.x * 1000000) / 1000000,
                y: Math.round(pos.y * 1000000) / 1000000
            };
            break;
    }

    drawing = true;
}

function endDrawing(pos) {
    if (tool !== "lines" && tool !== "quads") return;
    if (tool === "lines" && startPos == null) return;

    const roundedPos = {
        x: Math.round(pos.x * 1000000) / 1000000,
        y: Math.round(pos.y * 1000000) / 1000000
    };

    const objIdStr = nextId().toString();
    const currentLayerId = (typeof getActiveLayerId === 'function') ? getActiveLayerId() : 1;

    switch (tool) {
        case "lines":
            const object =
            {
                name: lang.line + " " + objIdStr,
                type: "line",
                start: startPos,
                end: roundedPos,
                selected: false,
                layer: currentLayerId
            };

            objects.set(objIdStr, object);
            pushEvent("add", { id: objIdStr, object: object });

            break;

        case "quads":
            if (quadPos.length < 3) {
                quadPos.push(roundedPos);
            }
            else {
                // Check if convex

                function cross(pm, p1, p2) {
                    const x1 = p1.x - pm.x;
                    const y1 = p1.y - pm.y;

                    const x2 = p2.x - pm.x;
                    const y2 = p2.y - pm.y;

                    return (x1 * y2) - (y1 * x2);
                }

                function isConvex(p) {
                    let prevCross = 0;

                    for (let i = 0; i < 4; i++) {
                        const curCross = cross(p[i], p[(i + 1) % 4], p[(i + 2) % 4]);
                        if (curCross != 0) {
                            if (curCross * prevCross < 0) {
                                return false;
                            }

                            prevCross = curCross;
                        }
                    }

                    return true;
                }

                const isObjectConvex = isConvex([quadPos[0], quadPos[1], quadPos[2], roundedPos]);

                // Draw only if convex

                if (isObjectConvex) {
                    const object =
                    {
                        name: lang.quad + " " + objIdStr,
                        type: "quad",
                        pos1: quadPos[0],
                        pos2: quadPos[1],
                        pos3: quadPos[2],
                        pos4: roundedPos,
                        selected: false,
                        layer: currentLayerId
                    };

                    objects.set(objIdStr, object);
                    pushEvent("add", { id: objIdStr, object: object });

                    quadPos = [];
                }
                else {
                    alert(lang === ru ? "Четырёхугольники должны быть только выпуклыми!" : "Quads must only be convex!");

                    quadPos = [];
                }
            }

            break;
    }

    refreshObjectsList(true);
    startPos = null;
    drawing = false;
}

function clearDrawing() {
    startPos = null;
    drawing = false;
    if (typeof clearHatchState === 'function') {
        clearHatchState();
    }
}

function getMassTransform() {
    const massX = parseFloat(el("massX").value);
    const massY = -parseFloat(el("massY").value);
    const massR = parseFloat(el("massR").value) * (2.0 * Math.PI / 360.0);
    const massSX = parseFloat(el("massSX").value);
    const massSY = parseFloat(el("massSY").value);

    return { x: massX, y: massY, r: massR, sx: massSX, sy: massSY };
}

function applyMassTransform() {
    const mass = getMassTransform();

    for (const [id, object] of objects) {
        switch (object.type) {
            case "line":
                object.start = massTransformPoint(object.start, mass.x, mass.y, mass.r, mass.sx, mass.sy);
                object.end = massTransformPoint(object.end, mass.x, mass.y, mass.r, mass.sx, mass.sy);

                break;

            case "quad":
                object.pos1 = massTransformPoint(object.pos1, mass.x, mass.y, mass.r, mass.sx, mass.sy);
                object.pos2 = massTransformPoint(object.pos2, mass.x, mass.y, mass.r, mass.sx, mass.sy);
                object.pos3 = massTransformPoint(object.pos3, mass.x, mass.y, mass.r, mass.sx, mass.sy);
                object.pos4 = massTransformPoint(object.pos4, mass.x, mass.y, mass.r, mass.sx, mass.sy);

                break;

            case "text":
                object.pos = massTransformPoint(object.pos, mass.x, mass.y, mass.r, mass.sx, mass.sy);
                if (mass.sx !== 1 || mass.sy !== 1) {
                    const baseSize = (typeof object.size === 'number' && object.size > 0) ? object.size : 10;
                    object.size = Math.max(0.0001, Math.round(baseSize * ((mass.sx + mass.sy) / 2) * 10000000) / 10000000);
                }

                break;
        }
    }

    el("massX").value = "0";
    el("massY").value = "0";
    el("massR").value = "0";
    el("massSX").value = "1";
    el("massSY").value = "1";
    if (typeof invalidateStaticSceneCache === 'function') invalidateStaticSceneCache();
}

const objectsList = el("objectsList");

let lastClickedListId = null;

function refreshObjectsList(scrollDown) {
    el("objCount").textContent = objects.size;
    objectsList.innerHTML = "";

    const hasMultiSelection = typeof selectedObjectsSet !== 'undefined' && selectedObjectsSet.size > 0;
    const fragment = document.createDocumentFragment();

    for (const [id, obj] of objects) {
        const span = document.createElement("span");
        span.textContent = obj.name;
        span.className = "objectRow";
        span.dataset.id = id;

        const isSelected = hasMultiSelection
            ? selectedObjectsSet.has(id)
            : (selectedId === id);

        if (isSelected) span.classList.add("selected");

        span.onclick = (e) => { handleObjectRowClick(id, e); };
        fragment.appendChild(span);
    }

    objectsList.appendChild(fragment);

    if (scrollDown) objectsList.scrollTop = objectsList.scrollHeight;
}

function handleObjectRowClick(id, e) {
    const targetObj = objects.get(id);
    if (targetObj) {
        const layerId = targetObj.layer || 1;
        if (typeof isLayerLocked === 'function' && isLayerLocked(layerId)) {
            if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
            return;
        }
    }

    const isShift = e && e.shiftKey;
    const isCtrl = e && (e.ctrlKey || e.metaKey);

    const orderedIds = Array.from(objects.keys());

    if (isShift && lastClickedListId !== null && objects.has(lastClickedListId)) {
        const fromIdx = orderedIds.indexOf(lastClickedListId);
        const toIdx = orderedIds.indexOf(id);

        if (fromIdx !== -1 && toIdx !== -1) {
            const start = Math.min(fromIdx, toIdx);
            const end = Math.max(fromIdx, toIdx);
            const rangeIds = orderedIds.slice(start, end + 1);
            selectObjectsByIds(rangeIds);
            return;
        }
    }

    if (isCtrl) {
        const currentIds = new Set(
            typeof selectedObjectsSet !== 'undefined' ? selectedObjectsSet : []
        );

        if (currentIds.size === 0 && selectedId !== null) {
            currentIds.add(selectedId);
        }

        if (currentIds.has(id)) {
            currentIds.delete(id);
        } else {
            currentIds.add(id);
        }

        lastClickedListId = id;

        if (currentIds.size <= 1) {
            const remainingId = currentIds.size === 1 ? Array.from(currentIds)[0] : null;
            if (typeof clearSelection === 'function') clearSelection();
            showInfo(remainingId);
        } else {
            selectObjectsByIds(Array.from(currentIds));
        }
        return;
    }

    lastClickedListId = id;
    showInfo(id);
}

function unselectAnyObjects() {
    if (typeof clearSelection === 'function') {
        clearSelection();
    }
}

let selectedId = null;

function showInfo(id) {
    if (typeof selectedObjectsSet !== 'undefined' && selectedObjectsSet.size > 0) {
        clearSelection();
    }

    const infoMenu = el("infoMenu");
    const table = el("infoTable");
    table.innerHTML = "";
    el("selObjectTitle").innerHTML = lang.selObjectTitle;
    el("infoDeleteButton").innerHTML = lang.infoDeleteButton;

    function addInput(name, value, isNumber, callback) {
        const tr = document.createElement("tr");
        const tdName = document.createElement("td");
        const tdInput = document.createElement("td");
        table.appendChild(tr);
        tr.appendChild(tdName);
        tr.appendChild(tdInput);

        tdName.innerHTML = name + ":";

        const input = document.createElement("input");
        tdInput.appendChild(input);
        input.value = value;
        input.style.userSelect = "auto";
        input.type = isNumber ? "number" : "text";
        input.onchange = () => { callback(input.value); };
    }

    if (objects.has(selectedId)) objects.get(selectedId).selected = false;
    if (typeof invalidateStaticSceneCache === 'function') invalidateStaticSceneCache();

    hide(el("infoDeleteButton"));

    if (id == null) {
        hide(infoMenu);
        selectedId = null;
        return;
    }
    show(infoMenu);

    selectedId = id;
    if (id == null) return;

    show(el("infoDeleteButton"));

    const obj = objects.get(id);
    obj.selected = true;

    const propOrder = obj.type === 'line'
        ? ["name", "start", "end"]
        : (obj.type === 'quad'
            ? ["name", "pos1", "pos2", "pos3", "pos4"]
            : (obj.type === 'text' ? ["name", "text", "size", "color", "pos"] : Object.keys(obj)));

    for (const property of propOrder) {
        if (!(property in obj)) continue;
        switch (property) {
            case "name":
                addInput(lang.nameInfo, obj.name, false, (v) => {
                    if (v.trim().length === 0) return;
                    obj.name = v;
                });
                refreshObjectsList();
                break;

            // text
            case "text":
                addInput(lang.textContentInfo || "Текст", obj.text, false, (v) => {
                    obj.text = String(v).replace(/[\r\n]+/g, '');
                });
                break;

            case "size":
                addInput(lang.textSizeInfo || "Размер", obj.size, true, (v) => {
                    const num = parseFloat(v);
                    if (isNaN(num) || num <= 0) return;
                    obj.size = num;
                });
                break;

            case "color": {
                const tr = document.createElement("tr");
                const tdName = document.createElement("td");
                const tdInput = document.createElement("td");
                table.appendChild(tr);
                tr.appendChild(tdName);
                tr.appendChild(tdInput);
                tdName.innerHTML = (lang.textColorInfo || "Цвет") + ":";

                const c = obj.color || { r: 0, g: 0, b: 0, a: 255 };
                const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
                const colorInput = document.createElement("input");
                colorInput.type = "color";
                colorInput.value = "#" + toHex(c.r) + toHex(c.g) + toHex(c.b);
                colorInput.style.width = "44px";
                colorInput.style.height = "26px";
                colorInput.style.padding = "0";
                colorInput.style.border = "1px solid var(--border-col)";
                colorInput.style.borderRadius = "4px";
                colorInput.style.background = "transparent";
                colorInput.style.cursor = "pointer";
                colorInput.oninput = () => {
                    const hex = colorInput.value;
                    if (!obj.color) obj.color = { r: 0, g: 0, b: 0, a: 255 };
                    obj.color.r = parseInt(hex.substr(1, 2), 16);
                    obj.color.g = parseInt(hex.substr(3, 2), 16);
                    obj.color.b = parseInt(hex.substr(5, 2), 16);
                };

                tdInput.appendChild(colorInput);
                break;
            }

            case "pos":
                addInput(lang.textPosX || "Положение X", obj.pos.x, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.pos.x = parseFloat(v);
                });
                addInput(lang.textPosY || "Положение Y", obj.pos.y, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.pos.y = parseFloat(v);
                });
                break;

            // lines
            case "start":
                addInput(lang.startX, obj.start.x, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.start.x = parseFloat(v);
                });
                addInput(lang.startY, obj.start.y, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.start.y = parseFloat(v);
                });
                break;

            case "end":
                addInput(lang.endX, obj.end.x, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.end.x = parseFloat(v);
                });
                addInput(lang.endY, obj.end.y, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.end.y = parseFloat(v);
                });
                break;

            // quads
            case "pos1":
                addInput(lang.pos1X, obj.pos1.x, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.pos1.x = parseFloat(v);
                });
                addInput(lang.pos1Y, obj.pos1.y, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.pos1.y = parseFloat(v);
                });
                break;

            case "pos2":
                addInput(lang.pos2X, obj.pos2.x, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.pos2.x = parseFloat(v);
                });
                addInput(lang.pos2Y, obj.pos2.y, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.pos2.y = parseFloat(v);
                });
                break;

            case "pos3":
                addInput(lang.pos3X, obj.pos3.x, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.pos3.x = parseFloat(v);
                });
                addInput(lang.pos3Y, obj.pos3.y, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.pos3.y = parseFloat(v);
                });
                break;

            case "pos4":
                addInput(lang.pos4X, obj.pos4.x, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.pos4.x = parseFloat(v);
                });
                addInput(lang.pos4Y, obj.pos4.y, true, (v) => {
                    if (isNaN(parseFloat(v))) return;
                    obj.pos4.y = parseFloat(v);
                });
                break;
        }
    }

    el("infoDeleteButton").onclick = () => {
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
        }
    }
}

function formatWTTextBlkLine(obj) {
    const escapedText = String(obj.text ?? "").replace(/[\r\n]+/g, "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const alignVal = Number.isFinite(obj.align) ? obj.align : 0;
    const moveVal = obj.move ? "true" : "false";
    const sizeVal = Number.isFinite(obj.size) ? obj.size : 10;
    const c = obj.color || { r: 255, g: 255, b: 255, a: 255 };
    const hlVal = obj.highlight ? "yes" : "no";
    return `text {text:t="${escapedText}";align:i=${alignVal};pos:p2=${obj.pos.x},${obj.pos.y};move:b=${moveVal};size:r=${sizeVal};color:c=${c.r}, ${c.g}, ${c.b}, ${c.a};highlight:b=${hlVal};}`;
}

function exportToClipboard() {
    let string = "";

    let areLinesPresent = false;
    let areQuadsPresent = false;
    let areTextsPresent = false;

    objects.forEach((obj, k, m) => {
        if (obj.type === "line") areLinesPresent = true;
        else if (obj.type === "quad") areQuadsPresent = true;
        else if (obj.type === "text") areTextsPresent = true;
    });

    if (areLinesPresent) {
        // Lines
        string += "drawLines{\r\n";
        for (const [id, object] of objects) {
            if (object.type !== "line") continue;

            string += "  line {line:p4=";

            string += object.start.x + ",";
            string += object.start.y + ",";
            string += object.end.x + ",";
            string += object.end.y + ";";

            string += "move:b=false;}\r\n";
        }
        string += "\r\n}\r\n";
    }

    if (areQuadsPresent) {
        // Quads
        string += "drawQuads{\r\n";
        for (const [id, object] of objects) {
            if (object.type !== "quad") continue;

            string += "  quad {";

            string += "tl:p2 = " + object.pos1.x + "," + object.pos1.y + ";";
            string += "tr:p2 = " + object.pos2.x + "," + object.pos2.y + ";";
            string += "br:p2 = " + object.pos3.x + "," + object.pos3.y + ";";
            string += "bl:p2 = " + object.pos4.x + "," + object.pos4.y + ";";

            string += "}\r\n"; //move:b=false;
        }
        string += "\r\n}\r\n";
    }

    if (areTextsPresent) {
        string += "drawTexts{\r\n";
        for (const [id, object] of objects) {
            if (object.type !== "text") continue;
            string += "  " + formatWTTextBlkLine(object) + "\r\n";
        }
        string += "\r\n}\r\n";
    }

    if (objects.size === 0) {
        alert(lang === ru ? "Нечего экспортировать!" : "There is nothing to export!");
    }
    else {
        navigator.clipboard.writeText(string);

        if (confirm(lang === ru ? "Скопировано в буфер обмена! Сохранить копию в файл?" : "Copied to the clipboard! Save a copy to a file?")) {
            saveExport(string);
        }
    }
}

function deleteObject(id) {
    if (id == null) return;

    if (selectedObjectsSet.has(id)) {
        selectedObjectsSet.delete(id);
    }

    if (selectedObjectsSet.size === 0) {
        selectionRect = null;
        updateSelectionInfo();
    }

    objects.delete(id);
    refreshObjectsList();
    showInfo(null);
}

let snapping = false;
let mobileSnappingActive = false;

function toggleMobileSnapping() {
    mobileSnappingActive = !mobileSnappingActive;
    const btn = document.getElementById("snapBtn");
    if (btn) {
        btn.style.background = mobileSnappingActive ? "#228025" : "var(--bg-main-panel)";
    }
}

let isCtrlUsedInCombo = false;
let altGrActive = false;

const modifierOnlyCodes = new Set(['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight']);

function checkHotkey(actionKey, e) {
    const hk = currentHotkeys[actionKey];

    if (modifierOnlyCodes.has(hk.code)) {
        if (e.repeat) return false;
        return e.code === hk.code;
    }

    return e.code === hk.code &&
        !!e.ctrlKey === !!hk.ctrl &&
        !!e.altKey === !!hk.alt &&
        !!e.shiftKey === !!hk.shift;
}

document.onkeydown = (e) => {
    if (e.ctrlKey && e.key !== 'Control') {
        isCtrlUsedInCombo = true;
    }
    else if (e.key === 'Control') {
        isCtrlUsedInCombo = false;
    }

    const activeElem = document.activeElement;
    if (activeElem.tagName === 'INPUT' || activeElem.tagName === 'TEXTAREA' || activeElem.isContentEditable) {
        if (e.code === "Escape") activeElem.blur();
        return;
    }

    if (typeof isRebinding !== 'undefined' && isRebinding !== null) return;

    if (checkHotkey('actionPreview', e)) {
        e.preventDefault();
        toggleSightPreview();
    }

    if (checkHotkey('actionLinesTool', e)) {
        e.preventDefault();
        switchTool('lines');
    }
    if (checkHotkey('actionCurveTool', e)) {
        e.preventDefault();
        switchTool('curve');
    }
    if (checkHotkey('actionBrushTool', e)) {
        e.preventDefault();
        switchTool('brush');
    }
    if (checkHotkey('actionEraserTool', e)) {
        e.preventDefault();
        switchTool('eraser');
    }
    if (checkHotkey('actionHatchTool', e)) {
        e.preventDefault();
        switchTool('hatch');
    }
    if (checkHotkey('actionFillTool', e)) {
        e.preventDefault();
        switchTool('fill');
    }
    if (checkHotkey('actionSelectTool', e)) {
        e.preventDefault();
        switchTool('select');
    }

    if (checkHotkey('actionCreate', e)) {
        e.preventDefault();
        switch (tool) {
            case 'hatch':
                document.getElementById('hatchCreateBtn')?.click();
                break;
            case 'fill':
                document.getElementById('fillCreateBtn')?.click();
                break;
            case 'shapes':
                document.getElementById('shapesCreateBtn')?.click();
                break;
            case 'text':
                document.getElementById('textCreateBtn')?.click();
                break;
        }
    }

    if (checkHotkey('actionCancel', e)) {
        e.preventDefault();
        switch (tool) {
            case 'hatch':
                document.getElementById('hatchCancelBtn')?.click();
                break;
            case 'fill':
                document.getElementById('fillCancelBtn')?.click();
                break;
            case 'shapes':
                document.getElementById('shapesCancelBtn')?.click();
                break;
            case 'text':
                document.getElementById('textCancelBtn')?.click();
                break;
        }
    }

    if (isAnimatingDrawing) {
        if (e.code === "Escape") stopDrawingAnimation();
        return;
    }

    if (checkHotkey('actionSave', e)) {
        e.preventDefault();
        forcedSave();
        showNotification(lang.savedNotificationText)
    }

    if (checkHotkey('actionRotLeft', e)) {
        changeVisualRotation(-15);
    }
    if (checkHotkey('actionRotRight', e)) {
        changeVisualRotation(15);
    }
    if (checkHotkey('actionUndo', e)) {
        e.preventDefault();
        popEvent();
        refreshObjectsList();
    }

    if (checkHotkey('actionRedo', e)) {
        e.preventDefault();
        popRedo();
        refreshObjectsList();
    }


    if (checkHotkey('actionDelete', e)) {
        e.preventDefault();
        deleteCurrentSelection();
    }

    if (e.code === "AltRight") {
        altGrActive = true;
    }

    if (e.code === "ControlLeft") {
        if (altGrActive) return;

        snapping = true;
    }

    if (checkHotkey('actionClearSel', e)) {
        e.preventDefault();
        unselectAnyObjects();
    }
};

document.onkeyup = (e) => {
    const activeElem = document.activeElement;
    if (activeElem && (activeElem.tagName === 'INPUT' || activeElem.tagName === 'TEXTAREA' || activeElem.isContentEditable)) {
        if (e.key === 'Control' && !isCtrlUsedInCombo) {
            activeElem.blur();
        }
    }
    if (e.code === "AltRight") {
        altGrActive = false;
    }
    if (e.code === "ControlLeft") {
        snapping = false;

        if (!isCtrlUsedInCombo && typeof canvasHover !== 'undefined' && canvasHover && (selectedId !== null || selectedObjectsSet.size > 0)) {
            unselectAnyObjects();
        }

        isCtrlUsedInCombo = false;
    }
};


function snappingPos(mouse, maxPixelRadius = Infinity, ignoreId = null) {
    let closestPos = null;
    let closestSqrMag = Infinity;

    let maxSqrMag = Infinity;
    if (maxPixelRadius !== Infinity) {
        const radiusSight = maxPixelRadius / screenZoom / getBaseScale();
        maxSqrMag = radiusSight * radiusSight;
    }

    let snapInfo = null;

    function comp(pos, info = null) {
        const sqrMag = v2sqrmag(mouse, pos);
        if (sqrMag < closestSqrMag && sqrMag <= maxSqrMag) {
            closestPos = pos;
            closestSqrMag = sqrMag;
            snapInfo = info;
        }
    }

    for (const [id, obj] of objects) {
        if (id === ignoreId) continue;

        switch (obj.type) {
            case "line":
                comp(obj.start);
                comp(obj.end);
                break;
            case "quad":
                comp(obj.pos1);
                comp(obj.pos2);
                comp(obj.pos3);
                comp(obj.pos4);

                if (tool !== "hatch" && tool !== "fill") {
                    comp({ x: (obj.pos1.x + obj.pos2.x) * 0.5, y: (obj.pos1.y + obj.pos2.y) * 0.5 }, { isEdge: true, p1: obj.pos1, p2: obj.pos2, quad: obj });
                    comp({ x: (obj.pos2.x + obj.pos3.x) * 0.5, y: (obj.pos2.y + obj.pos3.y) * 0.5 }, { isEdge: true, p1: obj.pos2, p2: obj.pos3, quad: obj });
                    comp({ x: (obj.pos3.x + obj.pos4.x) * 0.5, y: (obj.pos3.y + obj.pos4.y) * 0.5 }, { isEdge: true, p1: obj.pos3, p2: obj.pos4, quad: obj });
                    comp({ x: (obj.pos4.x + obj.pos1.x) * 0.5, y: (obj.pos4.y + obj.pos1.y) * 0.5 }, { isEdge: true, p1: obj.pos4, p2: obj.pos1, quad: obj });
                    break;
                }
                break;
            case "text":
                comp(obj.pos);
                break;
        }
    }

    if (closestPos != null) {
        const result = {
            x: Math.round(closestPos.x * 1000000) / 1000000,
            y: Math.round(closestPos.y * 1000000) / 1000000
        };
        if (snapInfo) result.snapInfo = snapInfo;
        return result;
    }
    return null;
}

function pointToSegmentDistSqr(p, v, w) {
    const l2 = v2sqrmag(v, w);
    if (l2 === 0) return v2sqrmag(p, v);
    let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
    t = Math.max(0, Math.min(1, t));
    const proj = { x: v.x + t * (w.x - v.x), y: v.y + t * (w.y - v.y) };
    return v2sqrmag(p, proj);
}

let lastMiddleClickWorld = null;

function getObjectDistanceSqr(mouse, obj) {
    if (obj.type === "line") {
        return pointToSegmentDistSqr(mouse, obj.start, obj.end);
    } else if (obj.type === "quad") {
        if (typeof isPointInQuad === "function" && isPointInQuad(mouse, obj)) {
            return 0;
        }
        const d1 = pointToSegmentDistSqr(mouse, obj.pos1, obj.pos2);
        const d2 = pointToSegmentDistSqr(mouse, obj.pos2, obj.pos3);
        const d3 = pointToSegmentDistSqr(mouse, obj.pos3, obj.pos4);
        const d4 = pointToSegmentDistSqr(mouse, obj.pos4, obj.pos1);
        return Math.min(d1, d2, d3, d4);
    } else if (obj.type === "text") {
        if (typeof getWTTextHitDistSqr === "function") {
            return getWTTextHitDistSqr(mouse, obj);
        }
        return v2sqrmag(mouse, obj.pos);
    }
    return Infinity;
}

function selectNearest(mouse) {
    if (objects.size === 0) return;

    const oldSelectionEl = document.getElementById('oldSelectionCheckBox');
    const isOldMode = oldSelectionEl ? oldSelectionEl.checked : false;

    if (isOldMode) {
        let closestId = null;
        let closestSqrMag = Infinity;

        function compOld(pos, id) {
            const sqrMag = v2sqrmag(mouse, pos);
            if (sqrMag < closestSqrMag) {
                closestId = id;
                closestSqrMag = sqrMag;
            }
        }

        for (const [id, obj] of objects) {
            const layerId = obj.layer || 1;
            if (typeof isLayerVisible === 'function' && !isLayerVisible(layerId)) continue;
            switch (obj.type) {
                case "line":
                    compOld(v2avg([obj.start, obj.end]), id);
                    break;
                case "quad":
                    compOld(v2avg([obj.pos1, obj.pos2, obj.pos3, obj.pos4]), id);
                    break;
                case "text":
                    compOld(obj.pos, id);
                    break;
            }
        }

        if (closestId == null) return;

        const targetObj = objects.get(closestId);
        if (targetObj && typeof isLayerLocked === 'function' && isLayerLocked(targetObj.layer || 1)) {
            if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
            return;
        }

        clearSelection();
        showInfo(closestId);

    } else {
        const curLayers = (typeof getLayers === 'function') ? getLayers() : null;
        const layerRankMap = new Map();
        if (curLayers && curLayers.length > 0) {
            for (let i = 0; i < curLayers.length; i++) {
                layerRankMap.set(curLayers[i].id, curLayers.length - i);
            }
        }

        let list = [];
        let drawIdx = 0;
        for (const [id, obj] of objects) {
            const layerId = obj.layer || 1;
            if (typeof isLayerVisible === 'function' && !isLayerVisible(layerId)) {
                drawIdx++;
                continue;
            }
            const distSqr = getObjectDistanceSqr(mouse, obj);
            const layerRank = layerRankMap.has(layerId) ? layerRankMap.get(layerId) : 0;
            const typeRank = obj.type === 'quad' ? 2 : (obj.type === 'text' ? 1 : 0);
            list.push({ id: id, type: obj.type, distSqr: distSqr, typeRank: typeRank, layerRank: layerRank, drawIdx: drawIdx });
            drawIdx++;
        }

        if (list.length === 0) return;

        list.sort((a, b) => {
            if (a.distSqr !== b.distSqr) return a.distSqr - b.distSqr;
            if (b.typeRank !== a.typeRank) return b.typeRank - a.typeRank;
            if (b.layerRank !== a.layerRank) return b.layerRank - a.layerRank;
            return b.drawIdx - a.drawIdx;
        });

        const dpr = window.devicePixelRatio || 1;
        const scalePx = screenZoom * getBaseScale();
        const exactRadiusSight = (4 * dpr) / scalePx;
        const exactThresholdSqr = exactRadiusSight * exactRadiusSight;
        const hitRadiusSight = (20 * dpr) / scalePx;
        const thresholdSqr = hitRadiusSight * hitRadiusSight;

        let overlappingItems = list[0].distSqr <= exactThresholdSqr
            ? list.filter(item => item.distSqr <= (item.type === 'line' ? thresholdSqr : exactThresholdSqr))
            : list.filter(item => item.distSqr <= thresholdSqr);

        if (overlappingItems.length === 0) {
            overlappingItems = [list[0]];
        }

        const isSameClickSpot = lastMiddleClickWorld !== null &&
            Math.hypot(mouse.x - lastMiddleClickWorld.x, mouse.y - lastMiddleClickWorld.y) * scalePx <= 12 * dpr;
        lastMiddleClickWorld = { x: mouse.x, y: mouse.y };

        let targetId = overlappingItems[0].id;

        if (isSameClickSpot && selectedId !== null) {
            const currentIndex = overlappingItems.findIndex(item => item.id === selectedId);
            if (currentIndex !== -1) {
                const nextIndex = (currentIndex + 1) % overlappingItems.length;
                targetId = overlappingItems[nextIndex].id;
            }
        }

        const targetObj = objects.get(targetId);
        if (targetObj && typeof isLayerLocked === 'function' && isLayerLocked(targetObj.layer || 1)) {
            if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
            return;
        }

        clearSelection();
        showInfo(targetId);
    }
}

function generateHorizontalAxis() {
    if (typeof isLayerLocked === 'function' && isLayerLocked(getActiveLayerId())) {
        if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
        return;
    }

    let minX = Infinity, maxX = -Infinity;

    function checkIntersection(p1, p2) {
        if (Math.abs(p1.y) < 1e-6 && Math.abs(p2.y) < 1e-6) return;
        if (Math.abs(p1.x) < 1e-6 && Math.abs(p2.x) < 1e-6) return;

        if (p1.y * p2.y <= 0 && p1.y !== p2.y) {
            let intersectX = p1.x + (p2.x - p1.x) * (0 - p1.y) / (p2.y - p1.y);
            if (intersectX >= -1.5 && intersectX <= 1.5) {
                minX = Math.min(minX, intersectX);
                maxX = Math.max(maxX, intersectX);
            }
        }
    }

    for (const [id, obj] of objects) {
        if (obj.type === "line") {
            checkIntersection(obj.start, obj.end);
        } else if (obj.type === "quad") {
            checkIntersection(obj.pos1, obj.pos2);
            checkIntersection(obj.pos2, obj.pos3);
            checkIntersection(obj.pos3, obj.pos4);
            checkIntersection(obj.pos4, obj.pos1);
        }
    }

    let newObjects = [];
    const curLayer = (typeof getActiveLayerId === 'function') ? getActiveLayerId() : 1;

    function addAxisLine(p1, p2) {
        if (Math.abs(p1.x - p2.x) < 1e-5 && Math.abs(p1.y - p2.y) < 1e-5) return;

        const objIdStr = nextId().toString();
        const object = {
            name: (typeof lang !== 'undefined' && lang.line ? lang.line : "Axis Line") + " " + objIdStr,
            type: "line",
            start: { x: Math.round(p1.x * 1000000) / 1000000, y: Math.round(p1.y * 1000000) / 1000000 },
            end: { x: Math.round(p2.x * 1000000) / 1000000, y: Math.round(p2.y * 1000000) / 1000000 },
            selected: false,
            layer: curLayer
        };
        objects.set(objIdStr, object);
        newObjects.push({ id: objIdStr, object: object });
    }

    if (minX !== Infinity) {
        if (minX > -1.5) addAxisLine({ x: -1.5, y: 0 }, { x: minX, y: 0 });
        if (maxX < 1.5) addAxisLine({ x: maxX, y: 0 }, { x: 1.5, y: 0 });
    } else {
        addAxisLine({ x: -1.5, y: 0 }, { x: 1.5, y: 0 });
    }

    if (newObjects.length > 0) {
        pushEvent("add_multiple", newObjects);
        refreshObjectsList(true);
    }
}

function generateVerticalAxis() {
    if (typeof isLayerLocked === 'function' && isLayerLocked(getActiveLayerId())) {
        if (typeof notifyLayerLocked === 'function') notifyLayerLocked();
        return;
    }

    let minY = Infinity, maxY = -Infinity;

    function checkIntersection(p1, p2) {
        if (Math.abs(p1.y) < 1e-6 && Math.abs(p2.y) < 1e-6) return;
        if (Math.abs(p1.x) < 1e-6 && Math.abs(p2.x) < 1e-6) return;

        if (p1.x * p2.x <= 0 && p1.x !== p2.x) {
            let intersectY = p1.y + (p2.y - p1.y) * (0 - p1.x) / (p2.x - p1.x);
            if (intersectY >= -1.5 && intersectY <= 1.5) {
                minY = Math.min(minY, intersectY);
                maxY = Math.max(maxY, intersectY);
            }
        }
    }

    for (const [id, obj] of objects) {
        if (obj.type === "line") {
            checkIntersection(obj.start, obj.end);
        } else if (obj.type === "quad") {
            checkIntersection(obj.pos1, obj.pos2);
            checkIntersection(obj.pos2, obj.pos3);
            checkIntersection(obj.pos3, obj.pos4);
            checkIntersection(obj.pos4, obj.pos1);
        }
    }

    let newObjects = [];
    const curLayer = (typeof getActiveLayerId === 'function') ? getActiveLayerId() : 1;

    function addAxisLine(p1, p2) {
        if (Math.abs(p1.x - p2.x) < 1e-5 && Math.abs(p1.y - p2.y) < 1e-5) return;

        const objIdStr = nextId().toString();
        const object = {
            name: (typeof lang !== 'undefined' && lang.line ? lang.line : "Axis Line") + " " + objIdStr,
            type: "line",
            start: { x: Math.round(p1.x * 1000000) / 1000000, y: Math.round(p1.y * 1000000) / 1000000 },
            end: { x: Math.round(p2.x * 1000000) / 1000000, y: Math.round(p2.y * 1000000) / 1000000 },
            selected: false,
            layer: curLayer
        };
        objects.set(objIdStr, object);
        newObjects.push({ id: objIdStr, object: object });
    }

    if (minY !== Infinity) {
        if (minY > -1.5) addAxisLine({ x: 0, y: -1.5 }, { x: 0, y: minY });
        if (maxY < 1.5) addAxisLine({ x: 0, y: maxY }, { x: 0, y: 1.5 });
    } else {
        addAxisLine({ x: 0, y: -1.5 }, { x: 0, y: 1.5 });
    }

    if (newObjects.length > 0) {
        pushEvent("add_multiple", newObjects);
        refreshObjectsList(true);
    }
}

function transformAllObjects(type, axis, useCenter = false) {
    if (objects.size === 0) return;

    let centerX = 0;
    let centerY = 0;

    if (type === 'transfer' || useCenter) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [id, obj] of objects) {
            const pts = obj.type === 'line' ? [obj.start, obj.end] : (obj.type === 'text' ? [obj.pos] : [obj.pos1, obj.pos2, obj.pos3, obj.pos4]);
            for (let p of pts) {
                if (p.x < minX) minX = p.x;
                if (p.y < minY) minY = p.y;
                if (p.x > maxX) maxX = p.x;
                if (p.y > maxY) maxY = p.y;
            }
        }
        centerX = minX + (maxX - minX) / 2;
        centerY = minY + (maxY - minY) / 2;
    }

    const initialData = [];
    for (const [id, obj] of objects) {
        initialData.push({
            id: id,
            object: obj,
            prevData: getObjectMoveData(obj)
        });
    }

    for (const [id, obj] of objects) {
        const pts = obj.type === 'line' ? [obj.start, obj.end] : (obj.type === 'text' ? [obj.pos] : [obj.pos1, obj.pos2, obj.pos3, obj.pos4]);

        for (let p of pts) {
            if (type === 'transfer') {
                if (axis === 'horz') p.x -= 2 * centerX;
                if (axis === 'vert') p.y -= 2 * centerY;
            } else if (type === 'mirror') {
                if (axis === 'horz') {
                    p.x = useCenter ? centerX - (p.x - centerX) : -p.x;
                } else if (axis === 'vert') {
                    p.y = useCenter ? centerY - (p.y - centerY) : -p.y;
                }
            }
        }
    }

    const moveEventData = initialData.map(item => ({
        id: item.id,
        prevData: item.prevData,
        newData: getObjectMoveData(item.object)
    }));
    pushEvent("move_multiple", { objectsData: moveEventData });

    if (typeof updateSelectionInfo === 'function') updateSelectionInfo();
    if (typeof transformState !== 'undefined' && transformState.active === false && typeof updateTransformBoxFromSelection === 'function') {
        updateTransformBoxFromSelection();
    }
    if (typeof invalidateStaticSceneCache === 'function') invalidateStaticSceneCache();
}

let isOptimizingSight = false;

function applyOptimizationResults(results) {
    if (!results || results.length === 0) return;

    const deletedObjects = [];
    const newObjectsToAdd = [];
    const rndCoord = (v) => Math.round(v * 1000000) / 1000000;

    for (const res of results) {
        for (const id of res.originalIds) {
            const oldObj = objects.get(id);
            if (oldObj) {
                deletedObjects.push({ id, object: oldObj });
            }
        }

        const layerNewObjects = [];
        for (const q of res.optimizedQuads) {
            layerNewObjects.push({
                type: 'quad',
                pos1: { x: rndCoord(q.pos1.x), y: rndCoord(q.pos1.y) },
                pos2: { x: rndCoord(q.pos2.x), y: rndCoord(q.pos2.y) },
                pos3: { x: rndCoord(q.pos3.x), y: rndCoord(q.pos3.y) },
                pos4: { x: rndCoord(q.pos4.x), y: rndCoord(q.pos4.y) },
                layer: res.layerId,
                selected: false,
                origOrder: q.origOrder !== undefined ? q.origOrder : 0
            });
        }

        for (const l of res.optimizedLines) {
            layerNewObjects.push({
                type: 'line',
                start: { x: rndCoord(l.p1.x), y: rndCoord(l.p1.y) },
                end: { x: rndCoord(l.p2.x), y: rndCoord(l.p2.y) },
                layer: res.layerId,
                selected: false,
                origOrder: l.origOrder !== undefined ? l.origOrder : 0
            });
        }

        layerNewObjects.sort((a, b) => a.origOrder - b.origOrder);
        for (const item of layerNewObjects) {
            delete item.origOrder;
            newObjectsToAdd.push(item);
        }
    }

    let hasChanges = deletedObjects.length !== newObjectsToAdd.length;
    if (!hasChanges) {
        for (let i = 0; i < deletedObjects.length; i++) {
            const oldObj = deletedObjects[i].object;
            const newObj = newObjectsToAdd[i];
            if (!newObj || oldObj.type !== newObj.type) {
                hasChanges = true;
                break;
            }
            if (oldObj.type === 'line') {
                const sameDir = Math.abs(oldObj.start.x - newObj.start.x) <= 1e-5 &&
                                Math.abs(oldObj.start.y - newObj.start.y) <= 1e-5 &&
                                Math.abs(oldObj.end.x - newObj.end.x) <= 1e-5 &&
                                Math.abs(oldObj.end.y - newObj.end.y) <= 1e-5;
                const oppDir = Math.abs(oldObj.start.x - newObj.end.x) <= 1e-5 &&
                               Math.abs(oldObj.start.y - newObj.end.y) <= 1e-5 &&
                               Math.abs(oldObj.end.x - newObj.start.x) <= 1e-5 &&
                               Math.abs(oldObj.end.y - newObj.start.y) <= 1e-5;
                if (!sameDir && !oppDir) {
                    hasChanges = true;
                    break;
                }
            } else if (oldObj.type === 'quad') {
                let matched = false;
                const oldPts = [oldObj.pos1, oldObj.pos2, oldObj.pos3, oldObj.pos4];
                const newPts = [newObj.pos1, newObj.pos2, newObj.pos3, newObj.pos4];
                for (let shift = 0; shift < 4; shift++) {
                    let allMatch = true;
                    for (let v = 0; v < 4; v++) {
                        const oP = oldPts[(v + shift) % 4];
                        const nP = newPts[v];
                        if (Math.abs(oP.x - nP.x) > 1e-5 || Math.abs(oP.y - nP.y) > 1e-5) {
                            allMatch = false;
                            break;
                        }
                    }
                    if (allMatch) { matched = true; break; }
                }
                if (!matched) {
                    hasChanges = true;
                    break;
                }
            }
        }
    }

    if (!hasChanges) {
        if (typeof showNotification === 'function') {
            showNotification(typeof lang !== 'undefined' && lang === ru
                ? "Оптимизация не требуется: все объекты уже оптимизированы"
                : "Optimization not needed: all objects are already optimal");
        }
        return;
    }

    const originalKeys = Array.from(objects.keys());
    const deletedIdsSet = new Set(deletedObjects.map(item => item.id));

    for (const item of deletedObjects) {
        objects.delete(item.id);
    }

    const addedObjects = [];
    for (const item of newObjectsToAdd) {
        const newId = nextId().toString();
        const namePrefix = item.type === 'line'
            ? ((typeof lang !== 'undefined' && lang.line) ? lang.line : "Линия")
            : ((typeof lang !== 'undefined' && lang.quad) ? lang.quad : "Четырёхугольник");
        const objName = namePrefix + " " + newId;
        const fullObject = item.type === 'line' ? {
            name: objName,
            type: 'line',
            start: item.start,
            end: item.end,
            selected: false,
            layer: item.layer
        } : {
            name: objName,
            type: 'quad',
            pos1: item.pos1,
            pos2: item.pos2,
            pos3: item.pos3,
            pos4: item.pos4,
            selected: false,
            layer: item.layer
        };
        objects.set(newId, fullObject);
        addedObjects.push({ id: newId, object: fullObject });
    }

    const reorderedMap = new Map();
    let addIndex = 0;
    for (const oldId of originalKeys) {
        if (deletedIdsSet.has(oldId)) {
            if (addIndex < addedObjects.length) {
                const added = addedObjects[addIndex++];
                reorderedMap.set(added.id, added.object);
            }
        } else if (objects.has(oldId)) {
            reorderedMap.set(oldId, objects.get(oldId));
        }
    }
    while (addIndex < addedObjects.length) {
        const added = addedObjects[addIndex++];
        reorderedMap.set(added.id, added.object);
    }

    objects.clear();
    for (const [id, obj] of reorderedMap) {
        objects.set(id, obj);
    }

    if (typeof unselectAnyObjects === 'function') unselectAnyObjects();
    if (typeof showInfo === 'function') showInfo(null);

    if (typeof captureDeleteAnchors === 'function') captureDeleteAnchors(deletedObjects, originalKeys);
    pushEvent("replace_multiple", { added: addedObjects, deleted: deletedObjects });
    refreshObjectsList(true);

    const savedCount = deletedObjects.length - addedObjects.length;
    const msg = (typeof lang !== 'undefined' && lang === ru)
        ? (savedCount > 0
            ? `Оптимизировано: ${deletedObjects.length} → ${addedObjects.length} объектов (сокращено на ${savedCount})`
            : `Оптимизировано: ${deletedObjects.length} объектов`)
        : (savedCount > 0
            ? `Optimized: ${deletedObjects.length} → ${addedObjects.length} objects (-${savedCount})`
            : `Optimized: ${deletedObjects.length} objects`);

    if (typeof showNotification === 'function') {
        showNotification(msg);
    }
}

function optimizeSight() {
    if (isOptimizingSight) return;

    if (typeof objects === 'undefined' || objects.size === 0) {
        if (typeof showNotification === 'function') {
            showNotification(typeof lang !== 'undefined' && lang === ru ? "Нет объектов для оптимизации" : "No objects to optimize");
        }
        return;
    }

    const isLockedFn = typeof isLayerLocked === 'function' ? isLayerLocked : (() => false);

    const layerGroups = new Map();
    let totalUnlocked = 0;

    for (const [id, obj] of objects) {
        if (!obj) continue;
        if (obj.type !== 'line' && obj.type !== 'quad') continue;
        const layerId = obj.layer || 1;
        if (isLockedFn(layerId)) continue;

        totalUnlocked++;
        if (!layerGroups.has(layerId)) {
            layerGroups.set(layerId, { lines: [], quads: [], originalIds: [] });
        }
        const grp = layerGroups.get(layerId);
        const order = grp.originalIds.length;
        grp.originalIds.push(id);
        if (obj.type === 'line') {
            grp.lines.push({
                start: { x: obj.start.x, y: obj.start.y },
                end: { x: obj.end.x, y: obj.end.y },
                origOrder: order
            });
        } else if (obj.type === 'quad') {
            grp.quads.push({
                pos1: { x: obj.pos1.x, y: obj.pos1.y },
                pos2: { x: obj.pos2.x, y: obj.pos2.y },
                pos3: { x: obj.pos3.x, y: obj.pos3.y },
                pos4: { x: obj.pos4.x, y: obj.pos4.y },
                origOrder: order
            });
        }
    }

    if (totalUnlocked === 0) {
        if (typeof notifyLayerLocked === 'function') {
            notifyLayerLocked();
        } else if (typeof showNotification === 'function') {
            showNotification(typeof lang !== 'undefined' && lang === ru ? "Все слои заблокированы" : "All layers are locked");
        }
        return;
    }

    const optBtn = document.getElementById("optimizeSightButton");
    function resetOptimizerUI() {
        isOptimizingSight = false;
        if (optBtn) {
            optBtn.disabled = false;
            optBtn.style.opacity = "";
            optBtn.style.cursor = "";
            optBtn.innerText = (typeof lang !== 'undefined' && lang.optimizeSightButton) 
                ? lang.optimizeSightButton 
                : (typeof lang !== 'undefined' && lang === ru ? "Оптимизировать" : "Optimize");
        }
    }

    if (optBtn) {
        optBtn.disabled = true;
        optBtn.style.opacity = "0.6";
        optBtn.style.cursor = "wait";
        optBtn.innerText = (typeof lang !== 'undefined' && lang.optimizeSightButtonLoading) 
            ? lang.optimizeSightButtonLoading 
            : (typeof lang !== 'undefined' && lang === ru ? "Оптимизация..." : "Optimizing...");
    }
    isOptimizingSight = true;

    const layersPayload = [];
    for (const [layerId, grp] of layerGroups) {
        layersPayload.push({
            layerId: layerId,
            lines: grp.lines,
            quads: grp.quads,
            originalIds: grp.originalIds
        });
    }

    let worker = null;
    try {
        worker = new Worker('scripts/magicwand-worker.js');
    } catch (e) {
        console.error("Could not instantiate optimizer worker:", e);
        resetOptimizerUI();
        if (typeof showNotification === 'function') {
            showNotification(typeof lang !== 'undefined' && lang === ru ? "Не удалось запустить оптимизацию" : "Failed to start optimization");
        }
        return;
    }

    worker.onmessage = function (e) {
        const msg = e.data;
        if (!msg) return;

        if (msg.type === 'progress') {
            if (optBtn && msg.total > 1) {
                const label = (typeof lang !== 'undefined' && lang === ru ? "Оптимизация" : "Optimizing");
                optBtn.innerText = `${label} (${msg.current}/${msg.total})...`;
            }
            return;
        }

        if (msg.type === 'done') {
            worker.terminate();
            resetOptimizerUI();
            applyOptimizationResults(msg.results);
        } else if (msg.type === 'error') {
            worker.terminate();
            resetOptimizerUI();
            console.error("Optimizer worker reported error:", msg.message);
            if (typeof showNotification === 'function') {
                showNotification(typeof lang !== 'undefined' && lang === ru ? "Ошибка при оптимизации" : "Optimization error");
            }
        }
    };

    worker.onerror = function (err) {
        worker.terminate();
        resetOptimizerUI();
        console.error("Optimizer worker error:", err);
        if (typeof showNotification === 'function') {
            showNotification(typeof lang !== 'undefined' && lang === ru ? "Ошибка в потоке оптимизации" : "Error in optimizer worker");
        }
    };

    worker.postMessage({
        type: 'optimize',
        layers: layersPayload
    });
}

window.optimizeSight = optimizeSight;




let events = [];
let redoEvents = [];
const capacity = 500;

function applyObjectCoordinates(obj, coords) {
    if (!obj || !coords) return;

    if (obj.type === "line") {
        obj.start.x = coords.start.x;
        obj.start.y = coords.start.y;
        obj.end.x = coords.end.x;
        obj.end.y = coords.end.y;
    } else if (obj.type === "quad") {
        obj.pos1.x = coords.pos1.x;
        obj.pos1.y = coords.pos1.y;
        obj.pos2.x = coords.pos2.x;
        obj.pos2.y = coords.pos2.y;
        obj.pos3.x = coords.pos3.x;
        obj.pos3.y = coords.pos3.y;
        obj.pos4.x = coords.pos4.x;
        obj.pos4.y = coords.pos4.y;
    } else if (obj.type === "text") {
        obj.pos.x = coords.pos.x;
        obj.pos.y = coords.pos.y;
        if (coords.size !== undefined) obj.size = coords.size;
    }
}

function cloneObjectCoordinates(coords) {
    if (!coords) return null;
    if (coords.type === "line" || coords.start) {
        return {
            type: "line",
            start: { x: coords.start.x, y: coords.start.y },
            end: { x: coords.end.x, y: coords.end.y }
        };
    } else if (coords.type === "quad" || coords.pos1) {
        return {
            type: "quad",
            pos1: { x: coords.pos1.x, y: coords.pos1.y },
            pos2: { x: coords.pos2.x, y: coords.pos2.y },
            pos3: { x: coords.pos3.x, y: coords.pos3.y },
            pos4: { x: coords.pos4.x, y: coords.pos4.y }
        };
    } else if (coords.type === "text" || coords.pos) {
        return {
            type: "text",
            pos: { x: coords.pos.x, y: coords.pos.y },
            size: coords.size
        };
    }
    return coords;
}

function getObjectVertexCoord(obj, index) {
    if (!obj) return 0;
    if (obj.type === 'line') {
        switch (index) {
            case 0: return obj.start.x;
            case 1: return obj.start.y;
            case 2: return obj.end.x;
            case 3: return obj.end.y;
        }
    } else if (obj.type === 'quad') {
        switch (index) {
            case 0: return obj.pos1.x;
            case 1: return obj.pos1.y;
            case 2: return obj.pos2.x;
            case 3: return obj.pos2.y;
            case 4: return obj.pos3.x;
            case 5: return obj.pos3.y;
            case 6: return obj.pos4.x;
            case 7: return obj.pos4.y;
        }
    } else if (obj.type === 'text') {
        return index === 0 ? obj.pos.x : (index === 1 ? obj.pos.y : 0);
    }
    return 0;
}

function setObjectVertexCoord(obj, index, value) {
    if (!obj) return;
    if (obj.type === 'line') {
        switch (index) {
            case 0: obj.start.x = value; break;
            case 1: obj.start.y = value; break;
            case 2: obj.end.x = value; break;
            case 3: obj.end.y = value; break;
        }
    } else if (obj.type === 'quad') {
        switch (index) {
            case 0: obj.pos1.x = value; break;
            case 1: obj.pos1.y = value; break;
            case 2: obj.pos2.x = value; break;
            case 3: obj.pos2.y = value; break;
            case 4: obj.pos3.x = value; break;
            case 5: obj.pos3.y = value; break;
            case 6: obj.pos4.x = value; break;
            case 7: obj.pos4.y = value; break;
        }
    } else if (obj.type === 'text') {
        if (index === 0) obj.pos.x = value;
        else if (index === 1) obj.pos.y = value;
    }
}

function captureDeleteAnchors(items, source = objects) {
    if (!items || !items.length || !source) return;
    const byId = new Map();
    for (const it of items) byId.set(it.id, it);

    const ordered = [], pending = [];
    for (const entry of (source instanceof Map ? source.keys() : source)) {
        const k = Array.isArray(entry) ? entry[0] : entry;
        if (byId.has(k)) {
            const it = byId.get(k);
            byId.delete(k);
            ordered.push(it);
            pending.push(it);
        } else if (pending.length) {
            for (const it of pending) it.insertBefore = k;
            pending.length = 0;
            if (byId.size === 0) break;
        }
    }
    for (const it of pending) it.insertBefore = null;
    if (ordered.length === items.length && items.length > 1) {
        items.length = 0;
        for (const it of ordered) items.push(it);
    }
}

function restoreObjectsWithAnchors(items, targetMap = objects) {
    if (!items || !items.length) return;
    const beforeMap = new Map(), tail = [];
    for (const item of items) {
        if (!item || targetMap.has(item.id)) continue;
        item.object.selected = false;
        if (item.insertBefore != null && targetMap.has(item.insertBefore)) {
            let b = beforeMap.get(item.insertBefore);
            if (!b) beforeMap.set(item.insertBefore, b = []);
            b.push(item);
        } else {
            tail.push(item);
        }
    }
    if (beforeMap.size === 0) {
        for (const it of tail) targetMap.set(it.id, it.object);
        return;
    }
    const prev = Array.from(targetMap.entries());
    targetMap.clear();
    for (const [k, v] of prev) {
        const b = beforeMap.get(k);
        if (b) for (const it of b) targetMap.set(it.id, it.object);
        targetMap.set(k, v);
    }
    for (const it of tail) targetMap.set(it.id, it.object);
}

function applyObjectsOrder(orderIds) {
    if (!Array.isArray(orderIds) || orderIds.length === 0) return;
    const nextEntries = [];
    const seen = new Set();
    for (let i = 0; i < orderIds.length; i++) {
        const id = orderIds[i];
        if (objects.has(id) && !seen.has(id)) {
            nextEntries.push([id, objects.get(id)]);
            seen.add(id);
        }
    }
    for (const [id, obj] of objects) {
        if (!seen.has(id)) nextEntries.push([id, obj]);
    }
    objects.clear();
    for (let i = 0; i < nextEntries.length; i++) {
        objects.set(nextEntries[i][0], nextEntries[i][1]);
    }
}

function pushEvent(type, data) {
    redoEvents = [];
    events.push({ type, data });
    if (events.length > capacity) events.shift();
}

function popEvent() {
    if (events.length === 0) return;

    const event = events.pop();
    const { type, data } = event;

    let redoEvent = null;

    switch (type) {
        case 'add': {
            const { id, object } = data;
            if (!objects.has(id)) break;
            objects.delete(id);
            if (selectedId === id) {
                unselectAnyObjects();
                showInfo(null);
            }
            redoEvent = { type: 'add', data: { id, object } };
            break;
        }
        case 'delete': {
            const { id, object, insertBefore } = data;
            if (objects.has(id)) break;
            restoreObjectsWithAnchors([{ id, object, insertBefore }]);
            redoEvent = { type: 'delete', data: data };
            break;
        }
        case 'move': {
            const { id, posPulled, prevValue } = data;
            const obj = objects.get(id);
            if (!obj) break;

            const currentValue = getObjectVertexCoord(obj, posPulled);
            setObjectVertexCoord(obj, posPulled, prevValue);

            redoEvent = {
                type: 'move',
                data: { id, posPulled, prevValue: currentValue, newValue: prevValue }
            };
            break;
        }
        case 'add_multiple': {
            for (const item of data) {
                if (objects.has(item.id)) {
                    objects.delete(item.id);
                    if (typeof selectedId !== 'undefined' && selectedId === item.id) {
                        unselectAnyObjects();
                        showInfo(null);
                    }
                }
            }
            redoEvent = { type: 'add_multiple', data: data };
            break;
        }

        case 'delete_multiple': {
            restoreObjectsWithAnchors(data);
            redoEvent = { type: 'delete_multiple', data: data };
            break;
        }
        case 'replace_multiple': {
            if (data.added && data.added.length > 0) {
                captureDeleteAnchors(data.added, objects);
                for (const item of data.added) {
                    if (objects.has(item.id)) {
                        objects.delete(item.id);
                    }
                }
            }
            if (data.deleted && data.deleted.length > 0) {
                restoreObjectsWithAnchors(data.deleted);
            }

            if (typeof unselectAnyObjects === 'function') unselectAnyObjects();
            if (typeof showInfo === 'function') showInfo(null);

            redoEvent = { type: 'replace_multiple', data: data };
            break;
        }
        case 'move_multiple': {
            const { objectsData } = data;
            const newRedoData = [];

            for (const item of objectsData) {
                const obj = objects.get(item.id);
                if (!obj) continue;

                newRedoData.push({
                    id: item.id,
                    prevData: cloneObjectCoordinates(item.prevData),
                    newData: cloneObjectCoordinates(item.newData)
                });

                applyObjectCoordinates(obj, item.prevData);
            }

            redoEvent = {
                type: 'move_multiple',
                data: { objectsData: newRedoData }
            };
            break;
        }
        case 'delete_layer': {
            const { layer, index, deletedObjects } = data;
            if (typeof getLayers === 'function') {
                const curLayers = getLayers();
                if (!curLayers.some(l => l.id === layer.id)) {
                    if (index !== undefined && index >= 0 && index <= curLayers.length) {
                        curLayers.splice(index, 0, { ...layer });
                    } else {
                        curLayers.push({ ...layer });
                    }
                }
            }
            if (typeof setActiveLayerId === 'function') {
                setActiveLayerId(layer.id);
            }

            if (deletedObjects && deletedObjects.length > 0) {
                restoreObjectsWithAnchors(deletedObjects);
            }

            if (typeof renderLayersUI === 'function') renderLayersUI();
            if (typeof saveLayersToStorage === 'function') saveLayersToStorage();

            redoEvent = { type: 'delete_layer', data: data };
            break;
        }
        case 'reorder': {
            if (data && data.prevOrder) {
                applyObjectsOrder(data.prevOrder);
                redoEvent = { type: 'reorder', data: data };
            }
            break;
        }
        case 'ref_edit': {
            if (typeof applyRefEditHistory === 'function') {
                applyRefEditHistory(data, false);
                redoEvent = { type: 'ref_edit', data: data };
            }
            break;
        }
        default:
            break;
    }

    if (redoEvent) {
        redoEvents.push(redoEvent);
        if (redoEvents.length > capacity) redoEvents.shift();
    }

    if (typeof syncLayersFromObjects === 'function') {
        syncLayersFromObjects(false);
    }

    refreshObjectsList();
}

function clearEvents() {
    events = [];
    redoEvents = [];
}
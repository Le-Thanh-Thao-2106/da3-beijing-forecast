(() => {
  "use strict";

  const INITIAL_ANGLE = -.28;
  const MAX_ZOOM = 5;
  const PALETTE = {
    low: { light: "#8feed7", face: "#168a76", shade: "#116859" },
    mid: { light: "#ffdc89", face: "#d59925", shade: "#a76c13" },
    high: { light: "#ffc2a2", face: "#ce674e", shade: "#a64134" },
    missing: { light: "#e0e9e7", face: "#839792", shade: "#5e726e" },
  };
  const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
  const level = (value) => !Number.isFinite(value) ? "missing" : value < 35 ? "low" : value < 75 ? "mid" : "high";
  const reading = (value) => Number.isFinite(value) ? number.format(value) + " µg/m³" : "Chưa có số đo";
  const button = (id) => document.getElementById(id);

  window.stationPmLevel = level;
  window.mountBeijingMap = (openStation) => {
    const canvas = button("beijing-map");
    const stage = button("map-stage");
    const context = canvas.getContext("2d");
    const pin = button("map-pin");
    const nameLayer = button("map-labels");
    const nameButtons = new Map();
    const stationDetails = new Map();
    const zoomIn = button("zoom-in");
    const zoomOut = button("zoom-out");
    const zoomValue = button("zoom-value");
    const overview = { rows: new Map(), selected: null, stations: null, rings: null };
    let angle = INITIAL_ANGLE;
    let flat = false;
    let zoomed = false;
    let zoom3d = 1;
    let shiftX = 0;
    let shiftY = 0;
    let picking = [];
    let drag = null;
    let frameHandle = 0;
    let limit = 100;
    let heat = null;

    function requestDraw() {
      if (frameHandle) return;
      frameHandle = requestAnimationFrame(() => {
        frameHandle = 0;
        draw();
      });
    }

    function pinStation(name) {
      overview.selected = name;
      const site = stationDetails.get(name);
      pin.hidden = !site;
      if (site) {
        const [lon, lat] = site.coordinates;
        button("map-pin-name").textContent = name + " · " + site.district;
        button("map-pin-reading").textContent = reading(overview.rows.get(name)?.pm25);
        button("map-pin-location").textContent = `${lat.toFixed(3)}°B, ${lon.toFixed(3)}°Đ ↗`;
        button("map-pin-location").href = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=14/${lat}/${lon}`;
      }
      requestDraw();
    }

    const points = (path, vertices) => {
      path.moveTo(...vertices[0]);
      for (const vertex of vertices.slice(1)) path.lineTo(...vertex);
      path.closePath();
    };

    function shape(vertices, fill, stroke, strokeWidth = 1) {
      const path = new Path2D();
      points(path, vertices);
      context.fillStyle = fill;
      context.fill(path);
      if (stroke) {
        context.lineWidth = strokeWidth;
        context.strokeStyle = stroke;
        context.stroke(path);
      }
    }

    function heatLayer() {
      const raster = document.createElement("canvas");
      raster.width = raster.height = 130;
      const drawHeat = raster.getContext("2d");
      const field = drawHeat.createImageData(raster.width, raster.height);
      const sites = [...overview.stations]
        .map(([name, point]) => [...point, overview.rows.get(name)?.pm25])
        .filter(([, , value]) => Number.isFinite(value));
      const stops = [[10, 32, 185, 170], [34, 89, 205, 154], [51, 239, 219, 102],
        [74, 242, 170, 68], [110, 218, 97, 66], [180, 171, 67, 70]];
      for (let y = 0; y < raster.height; y++) {
        for (let x = 0; x < raster.width; x++) {
          const px = (x + .5) * 2.4 / raster.width - 1.2;
          const py = (y + .5) * 2.4 / raster.height - 1.2;
          let subtotal = 0, weight = 0, nearest = Infinity;
          for (const [sx, sy, value] of sites) {
            const distance = (px - sx) ** 2 + (py - sy) ** 2;
            nearest = Math.min(nearest, distance);
            const localWeight = 1 / (distance + .002) ** 1.45;
            weight += localWeight;
            subtotal += value * localWeight;
          }
          const opacity = Math.max(0, Math.min(1, (0.62 - Math.sqrt(nearest)) / .28));
          if (!opacity) continue;
          const value = subtotal / weight;
          const upper = stops.findIndex(([limit]) => value <= limit);
          const hi = stops[upper] ?? stops.at(-1), lo = stops[upper - 1] ?? hi;
          const fraction = lo === hi ? 0 : (value - lo[0]) / (hi[0] - lo[0]);
          const index = (y * raster.width + x) * 4;
          for (let c = 1; c <= 3; c++) field.data[index + c - 1] = lo[c] + (hi[c] - lo[c]) * fraction;
          field.data[index + 3] = 226 * opacity;
        }
      }
      drawHeat.putImageData(field, 0, 0);
      return raster;
    }

    function showNameLabels(width, height) {
      const sorted = [...picking].sort((a, b) => a.base[0] - b.base[0]);
      for (const [side, markers] of [sorted.slice(0, 6), sorted.slice(6)].entries()) {
        markers.sort((a, b) => a.base[1] - b.base[1]);
        const left = side === 0 ? 12 : width - 120;
        const edge = side === 0 ? left + 108 : left;
        for (const [index, marker] of markers.entries()) {
          const y = 73 + index * (height - 135) / 5;
          const label = nameButtons.get(marker.name);
          label.style.left = left + "px";
          label.style.top = y - 12 + "px";
          label.firstChild.style.background = marker.palette.face;
          label.setAttribute("aria-pressed", String(marker.selected));
          context.beginPath();
          context.moveTo(edge, y);
          context.lineTo(edge + (side === 0 ? 9 : -9), y);
          context.lineTo(...marker.base);
          context.strokeStyle = marker.selected ? "#235246" : "#4e796e7d";
          context.lineWidth = marker.selected ? 1.25 : .85;
          context.stroke();
          context.beginPath();
          context.arc(...marker.base, marker.selected ? 3 : 2, 0, 2 * Math.PI);
          context.fillStyle = marker.selected ? "#235246" : "#376b5d";
          context.fill();
        }
      }
    }

    function draw() {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      if (!width || !height || !overview.rings || !context) return;
      const density = Math.min(devicePixelRatio || 1, 2);
      const pixelWidth = Math.round(width * density);
      const pixelHeight = Math.round(height * density);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      context.setTransform(density, 0, 0, density, 0, 0);
      context.clearRect(0, 0, width, height);
      const tilt = flat ? 1 : .51;
      const cosine = Math.cos(flat ? 0 : angle);
      const sine = Math.sin(flat ? 0 : angle);
      const plan = ([x, y]) => [x * cosine - y * sine, x * sine + y * cosine];
      const footprint = overview.rings.flatMap((ring) => ring.map(plan));
      const xs = footprint.map(([x]) => x);
      const ys = footprint.map(([, y]) => y * tilt);
      const maxX = Math.max(...xs), minX = Math.min(...xs);
      const maxY = Math.max(...ys) + (flat ? 0 : .044);
      const altitude = (value) => flat || !Number.isFinite(value) ? 0 : Math.max(0, value) / limit * .36;
      const capHeights = [...overview.stations].map(([name, point]) =>
        plan(point)[1] * tilt - altitude(overview.rows.get(name)?.pm25));
      const minY = Math.min(...ys, ...capHeights);
      const fullWidth = width >= 630 && !(zoomed && flat);
      const wide = fullWidth && (flat || zoom3d === 1);
      const magnification = flat ? 1 : zoom3d;
      const scale = zoomed && flat
        ? Math.min((width - 50) / .35, (height - 54) / .23)
        : magnification * Math.min((width - (fullWidth ? 248 : 48)) / (maxX - minX), (height - 43) / (maxY - minY));
      const center = zoomed && flat ? overview.cityCenter : [(maxX + minX) / 2, (maxY + minY) / (2 * tilt)];
      const offsetX = width / 2 - center[0] * scale + (flat ? 0 : shiftX);
      const offsetY = height / 2 - center[1] * tilt * scale + (flat ? 0 : shiftY);
      const project = (point, z = 0) => {
        const [x, depth] = plan(point);
        return [offsetX + x * scale, offsetY + (depth * tilt - z) * scale];
      };

      const backdrop = context.createRadialGradient(width * .51, height * .40, 0, width * .51, height * .40, Math.max(width, height) * .66);
      backdrop.addColorStop(0, "#f8fcfa");
      backdrop.addColorStop(1, "#dfece8");
      context.fillStyle = backdrop;
      context.fillRect(0, 0, width, height);
      context.fillStyle = "#2b6a5d22";
      for (let y = 14; y < height; y += 16) {
        for (let x = 14; x < width; x += 16) context.fillRect(x, y, 1.2, 1.2);
      }

      if (!flat) {
        const edges = overview.rings.flatMap((ring) => ring.slice(0, -1).map((point, index) => [point, ring[index + 1]]));
        edges.sort((a, b) => plan(a[0])[1] + plan(a[1])[1] - plan(b[0])[1] - plan(b[1])[1]);
        const shadow = new Path2D();
        for (const ring of overview.rings) points(shadow, ring.map((point) => project(point, -.07)));
        context.shadowColor = "#1d4e456b";
        context.shadowBlur = 19;
        context.shadowOffsetY = 5;
        context.fillStyle = "#5f8f83";
        context.fill(shadow, "evenodd");
        context.shadowColor = "transparent";
        context.shadowBlur = 0;
        context.shadowOffsetY = 0;
        for (const [a, b] of edges) {
          const dx = plan(b)[0] - plan(a)[0];
          const edge = dx > 0 ? "#548c7e" : "#6c9c8e";
          shape([project(a), project(b), project(b, -.044), project(a, -.044)], edge, edge, .7);
        }
      }

      const surface = new Path2D();
      for (const ring of overview.rings) points(surface, ring.map((point) => project(point)));
      const terrain = context.createLinearGradient(0, 40, width * .66, height * .9);
      terrain.addColorStop(0, "#c4e0d5");
      terrain.addColorStop(.63, "#e0eee1");
      terrain.addColorStop(1, "#b2d6c9");
      context.fillStyle = terrain;
      context.fill(surface, "evenodd");
      context.save();
      context.clip(surface, "evenodd");
      heat ??= heatLayer();
      context.save();
      context.transform(scale * cosine, scale * sine * tilt, -scale * sine, scale * cosine * tilt, offsetX, offsetY);
      context.globalAlpha = .50;
      context.drawImage(heat, -1.2, -1.2, 2.4, 2.4);
      context.restore();
      for (const [name, district] of Object.entries(overview.districts)) {
        const outline = new Path2D();
        for (const ring of district.rings) points(outline, ring.map((point) => project(point)));
        if (name === stationDetails.get(overview.selected)?.district) {
          context.fillStyle = "#ffffff35";
          context.fill(outline, "evenodd");
        }
        context.strokeStyle = "#3166597a";
        context.lineWidth = .85;
        context.stroke(outline);
      }
      context.textAlign = "center";
      context.textBaseline = "middle";
      const smallDistricts = new Set(["Dongcheng", "Xicheng", "Shijingshan", "Fengtai"]);
      for (const [name, district] of Object.entries(overview.districts)) {
        if (!district.label || (!zoomed && smallDistricts.has(name))) continue;
        context.font = "600 10px system-ui";
        context.strokeStyle = "#f1f8ecdd";
        context.lineWidth = 2.7;
        context.strokeText(name, ...project(district.label));
        context.fillStyle = "#305144";
        context.fillText(name, ...project(district.label));
      }
      context.restore();
      context.strokeStyle = "#5d9384";
      context.lineWidth = 1.3;
      context.stroke(surface);
      if (flat && !zoomed) {
        const [x, y] = project(overview.cityCenter);
        const w = scale * .34, h = scale * .23;
        context.setLineDash([3, 3]);
        context.strokeStyle = "#245d52aa";
        context.strokeRect(x - w / 2, y - h / 2, w, h);
        context.setLineDash([]);
      }

      picking = [];
      const sortedStations = [...overview.stations].sort((a, b) => plan(a[1])[1] - plan(b[1])[1]);
      for (const [name, point] of sortedStations) {
        const value = overview.rows.get(name)?.pm25;
        const palette = PALETTE[level(value)];
        const base = project(point);
        const z = altitude(value);
        const tip = project(point, z);
        const half = Math.max(.011, 3.1 / scale);
        const selected = overview.selected === name;
        const radius = flat ? (Number.isFinite(value) ? 3.5 + Math.sqrt(Math.max(0, value) / limit) * (zoomed ? 6 : 3) : 4) : 3.3;
        if (flat) {
          context.beginPath();
          context.arc(...base, radius + 3, 0, 2 * Math.PI);
          context.fillStyle = palette.face + "30";
          context.fill();
        } else {
          context.beginPath();
          context.ellipse(...base, 8, 4, 0, 0, 2 * Math.PI);
          context.fillStyle = "#24584d29";
          context.fill();
        }
        if (z > .006) {
          const corners = [[-half, -half], [half, -half], [half, half], [-half, half]]
            .map(([dx, dy]) => [point[0] + dx, point[1] + dy]);
          const faces = corners.map((a, index) => [a, corners[(index + 1) % corners.length]]);
          faces.sort((a, b) => plan(a[0])[1] + plan(a[1])[1] - plan(b[0])[1] - plan(b[1])[1]);
          for (const [index, [a, b]] of faces.entries()) {
            shape([project(a), project(b), project(b, z), project(a, z)], index % 2 ? palette.face : palette.shade);
          }
          shape(corners.map((corner) => project(corner, z)), palette.light, "#f3faed", .6);
        }
        context.beginPath();
        context.arc(...tip, radius, 0, 2 * Math.PI);
        context.fillStyle = flat ? palette.face : palette.light;
        context.fill();
        context.lineWidth = 1.35;
        context.strokeStyle = "#fbfffc";
        context.stroke();
        picking.push({ name, base, tip, selected, radius, palette });
      }
      const selected = picking.find((marker) => marker.selected);
      if (selected) {
        context.beginPath();
        context.arc(...selected.tip, selected.radius + 3, 0, 2 * Math.PI);
        context.strokeStyle = "#163f37";
        context.lineWidth = 1.7;
        context.stroke();
      }
      const occupied = [];
      const offsets = [[0, -17], [15, -15], [-15, -15], [22, 0], [-22, 0], [19, 16], [-19, 16], [0, 22]];
      context.font = "700 10px system-ui";
      context.textAlign = "center";
      context.textBaseline = "middle";
      for (const marker of wide ? [] : [...picking].sort((a, b) => Number(b.selected) - Number(a.selected))) {
        const { name, tip: [x, y], palette, selected } = marker;
        if (x < 0 || x > width || y < 0 || y > height) continue;
        const clear = ([cx, cy]) => cx > 14 && cx < width - 14 && cy > 14 && cy < height - 16
          && !(cy < 44 && cx > width - 118)
          && !(!flat && cy < 62 && cx > 33 && cx < 181)
          && !occupied.some(([ox, oy]) => Math.hypot(cx - ox, cy - oy) < 23)
          && !picking.some(({ tip: [tx, ty], radius }) => Math.hypot(cx - tx, cy - ty) < radius + 11);
        const candidates = [1, 1.7, 2.6].flatMap((scale) => offsets.map(([dx, dy]) => [x + dx * scale, y + dy * scale]));
        const badge = candidates.find(clear) ?? [Math.min(width - 14, Math.max(14, x)), Math.min(height - 16, Math.max(14, y - 14))];
        occupied.push(badge);
        marker.badge = badge;
        context.beginPath();
        context.moveTo(x, y);
        context.lineTo(...badge);
        context.strokeStyle = selected ? "#173c31" : "#315b4faa";
        context.lineWidth = 1;
        context.stroke();
        context.beginPath();
        context.arc(...badge, 9.3, 0, 2 * Math.PI);
        context.fillStyle = selected ? "#193e34" : "#fffffff7";
        context.fill();
        context.lineWidth = selected ? 1.8 : 1.5;
        context.strokeStyle = selected ? "#ffffff" : palette.face;
        context.stroke();
        context.fillStyle = selected ? "#ffffff" : "#153e32";
        context.fillText(stationDetails.get(name).number, badge[0], badge[1] + .2);
      }
      nameLayer.hidden = !wide;
      if (wide) showNameLabels(width, height);
      if (!flat && zoom3d >= 1.9) {
        const labels = [];
        context.font = "650 11px system-ui";
        context.textAlign = "left";
        for (const { name, badge } of [...picking].sort((a, b) => Number(b.selected) - Number(a.selected))) {
          if (!badge) continue;
          const [x, y] = badge;
          if (y < 62 || y > height - 51) continue;
          const length = context.measureText(name).width;
          const start = [x + 13, x - 13 - length].find((left) => left >= 8 && left + length <= width - 8
            && !occupied.some(([bx, by]) => Math.abs(by - y) < 13 && bx + 11 > left && bx - 11 < left + length)
            && !labels.some(([lx, ly, size]) => Math.abs(ly - y) < 13 && lx + size + 4 > left && lx - 4 < left + length));
          if (start === undefined) continue;
          labels.push([start, y, length]);
          context.lineWidth = 3;
          context.strokeStyle = "#f6fffa";
          context.strokeText(name, start, y);
          context.fillStyle = "#133e33";
          context.fillText(name, start, y);
        }
      }
      canvas.dataset.visibleStations = String(wide ? picking.length : occupied.length);
      const compass = [25, 37];
      const north = plan([0, -1]);
      const orient = (forward, side) => [
        compass[0] + north[0] * forward - north[1] * side,
        compass[1] + north[1] * forward + north[0] * side,
      ];
      shape([orient(12, 0), orient(-4, -4), orient(-1, 0)], "#245d52");
      shape([orient(12, 0), orient(-4, 4), orient(-1, 0)], "#69978e");
      context.font = "700 10px system-ui";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillStyle = "#244531";
      context.fillText("B", ...orient(21, 0));
      if (flat) {
        const distance = zoomed ? 5 : 20;
        const length = scale * distance / overview.kmPerUnit;
        const x = width - length - 13, y = height - 13;
        context.beginPath();
        context.moveTo(x, y - 4);
        context.lineTo(x, y);
        context.lineTo(x + length, y);
        context.lineTo(x + length, y - 4);
        context.strokeStyle = "#285c51";
        context.lineWidth = 1.2;
        context.stroke();
        context.fillText(distance + " km", x + length / 2, y - 8);
      }
    }

    function locate(event) {
      const rectangle = canvas.getBoundingClientRect();
      const x = event.clientX - rectangle.left;
      const y = event.clientY - rectangle.top;
      const badge = picking.find(({ badge }) => badge && Math.hypot(x - badge[0], y - badge[1]) <= 10);
      if (badge) return badge.name;
      let best = null;
      let distance = 15;
      for (const marker of [...picking].reverse()) {
        const top = Math.hypot(x - marker.tip[0], y - marker.tip[1]);
        const column = Math.abs(x - marker.tip[0]) + 6;
        const inside = y >= marker.tip[1] && y <= marker.base[1];
        const current = inside ? Math.min(top, column) : top;
        if (current < distance) {
          distance = current;
          best = marker.name;
        }
      }
      return best;
    }

    function setView(nextFlat, nextAngle = angle) {
      flat = nextFlat;
      angle = nextAngle;
      canvas.dataset.flat = String(flat);
      button("map-2d").setAttribute("aria-pressed", String(flat));
      button("map-3d").setAttribute("aria-pressed", String(!flat));
      button("rotate-left").disabled = flat;
      button("rotate-right").disabled = flat;
      button("map-rotation").hidden = flat;
      button("map-zoom").hidden = !flat;
      button("map-zoom").setAttribute("aria-pressed", String(zoomed));
      button("map-zoom").textContent = zoomed ? "Toàn Bắc Kinh" : "Phóng to trung tâm";
      button("zoom-controls").hidden = flat || !overview.rings;
      button("map-caption").textContent = flat ? "16 quận · Chọn trạm để xem vị trí" : "16 quận · 12 trạm · Chiều cao cột theo PM2.5";
      updateZoom();
    }

    function updateZoom() {
      const percent = Math.round(zoom3d * 100) + "%";
      if (zoomValue.textContent !== percent) zoomValue.textContent = percent;
      zoomOut.disabled = zoom3d === 1;
      zoomIn.disabled = zoom3d === MAX_ZOOM;
      canvas.dataset.zoom = String(zoom3d);
      const gesture = zoom3d === 1 ? "Kéo để xoay" : "Kéo để di chuyển";
      button("map-scale").textContent = flat ? "Chọn điểm để xem trạm." : `${gesture} · 0–${number.format(limit)} µg/m³`;
      requestDraw();
    }

    function pan(x, y) {
      const boundX = (zoom3d - 1) * stage.clientWidth / 2;
      const boundY = (zoom3d - 1) * stage.clientHeight / 2;
      shiftX = Math.max(-boundX, Math.min(boundX, x));
      shiftY = Math.max(-boundY, Math.min(boundY, y));
    }

    function zoomTo(value, x = stage.clientWidth / 2, y = stage.clientHeight / 2) {
      if (flat || !overview.rings) return false;
      const next = Math.max(1, Math.min(MAX_ZOOM, value));
      if (next === zoom3d) return false;
      const factor = next / zoom3d;
      zoom3d = next;
      // Keep the ground point under the pointer fixed as the view scales.
      pan(factor * shiftX + (1 - factor) * (x - stage.clientWidth / 2),
        factor * shiftY + (1 - factor) * (y - stage.clientHeight / 2));
      updateZoom();
      return true;
    }

    button("map-3d").addEventListener("click", () => setView(false));
    button("map-2d").addEventListener("click", () => setView(true));
    button("rotate-left").addEventListener("click", () => setView(false, angle - Math.PI / 10));
    button("rotate-right").addEventListener("click", () => setView(false, angle + Math.PI / 10));
    button("reset-map").addEventListener("click", () => {
      zoomTo(1);
      setView(flat, INITIAL_ANGLE);
    });
    zoomIn.addEventListener("click", () => zoomTo(zoom3d * 1.28));
    zoomOut.addEventListener("click", () => zoomTo(zoom3d / 1.28));
    stage.addEventListener("wheel", (event) => {
      if (flat || event.ctrlKey || event.metaKey || !event.deltaY) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1;
      const delta = Math.max(-160, Math.min(160, event.deltaY * unit));
      const rect = canvas.getBoundingClientRect();
      if (zoomTo(zoom3d * Math.exp(-delta / 430), event.clientX - rect.left, event.clientY - rect.top)) {
        event.preventDefault();
      }
    }, { passive: false });
    canvas.addEventListener("keydown", (event) => {
      if (flat || event.ctrlKey || event.metaKey || event.altKey) return;
      const arrows = { ArrowLeft: [36, 0], ArrowRight: [-36, 0], ArrowUp: [0, 36], ArrowDown: [0, -36] };
      if (event.key === "+" || event.key === "=") zoomTo(zoom3d * 1.28);
      else if (event.key === "-") zoomTo(zoom3d / 1.28);
      else if (arrows[event.key] && zoom3d > 1) {
        pan(shiftX + arrows[event.key][0], shiftY + arrows[event.key][1]);
        requestDraw();
      } else return;
      event.preventDefault();
    });
    button("map-zoom").addEventListener("click", () => {
      zoomed = !zoomed;
      setView(true);
      if (!zoomed || !overview.stations) return;
      const [x, y] = overview.cityCenter;
      const inCenter = ([lon, lat]) => Math.abs(x - lon) <= .17 && Math.abs(y - lat) <= .105;
      if (overview.stations.has(overview.selected) && inCenter(overview.stations.get(overview.selected))) return;
      const central = [...overview.stations]
        .filter(([, point]) => inCenter(point))
        .sort(([a], [b]) => (overview.rows.get(b)?.pm25 ?? -1) - (overview.rows.get(a)?.pm25 ?? -1));
      if (!central.length) return;
      const [name] = central[0];
      pinStation(name);
      canvas.dispatchEvent(new CustomEvent("station-selected", { detail: name }));
    });
    button("map-pin-detail").addEventListener("click", () => { if (overview.selected) openStation(overview.selected); });
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      drag = { x: event.clientX, y: event.clientY, angle, shiftX, shiftY, moved: false };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!drag || flat) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if ((zoom3d > 1 ? Math.hypot(dx, dy) : Math.abs(dx)) <= 3 && !drag.moved) return;
      drag.moved = true;
      canvas.classList.add("is-dragging");
      if (zoom3d > 1) pan(drag.shiftX + dx, drag.shiftY + dy);
      else angle = drag.angle + dx * .012;
      requestDraw();
    });
    canvas.addEventListener("pointerup", (event) => {
      if (drag && !drag.moved) {
        const station = locate(event);
        if (station) {
          pinStation(station);
          canvas.dispatchEvent(new CustomEvent("station-selected", { detail: station }));
        }
      }
      drag = null;
      canvas.classList.remove("is-dragging");
    });
    canvas.addEventListener("pointercancel", () => {
      drag = null;
      canvas.classList.remove("is-dragging");
    });
    new ResizeObserver(requestDraw).observe(stage);

    const ready = fetch("/static/data/beijing.json", { signal: AbortSignal.timeout(10000) })
      .then((response) => {
        if (!response.ok) throw new Error("Map data unavailable");
        return response.json();
      }).then(({ boundary, stations, districts, stationDistricts }) => {
        const rings = boundary.type === "Polygon" ? boundary.coordinates : boundary.coordinates.flat();
        const coordinates = rings.flat();
        const longitude = coordinates.map(([lon]) => lon);
        const latitude = coordinates.map(([, lat]) => lat);
        const minLon = Math.min(...longitude), maxLon = Math.max(...longitude);
        const minLat = Math.min(...latitude), maxLat = Math.max(...latitude);
        const centerLat = (minLat + maxLat) / 2;
        const centerLon = (minLon + maxLon) / 2;
        const factor = Math.cos(centerLat * Math.PI / 180);
        const size = Math.max((maxLon - minLon) * factor, maxLat - minLat) / 2;
        const normalize = ([lon, lat]) => [(lon - centerLon) * factor / size, (centerLat - lat) / size];
        overview.cityCenter = normalize([116.345, 39.936]);
        overview.kmPerUnit = size * 111.2;
        overview.rings = rings.map((ring) => ring.map(normalize));
        overview.stations = new Map(Object.entries(stations).map(([name, coordinate]) => [name, normalize(coordinate)]));
        for (const [index, name] of Object.keys(stations).sort().entries()) {
          const site = { number: index + 1, district: stationDistricts[name], coordinates: stations[name] };
          stationDetails.set(name, site);
          const label = document.createElement("button");
          label.type = "button";
          label.className = "map-name";
          label.dataset.station = name;
          label.append(document.createElement("i"), name);
          label.setAttribute("aria-label", name + ", quận " + site.district);
          label.addEventListener("click", () => {
            pinStation(name);
            canvas.dispatchEvent(new CustomEvent("station-selected", { detail: name }));
          });
          nameButtons.set(name, label);
          nameLayer.append(label);
        }
        overview.districts = Object.fromEntries(Object.entries(districts).map(([name, district]) => [name, {
          rings: district.rings.map((ring) => ring.map(normalize)),
          label: district.label && normalize(district.label),
        }]));
        canvas.dataset.stationCount = String(overview.stations.size);
        button("map-message").hidden = true;
        setView(flat);
        pinStation(overview.selected);
      }).catch(() => {
        button("map-message").textContent = "Không tải được bản đồ. Bạn vẫn có thể chọn trạm trong danh sách.";
      });

    return {
      ready,
      stationNames: () => [...stationDetails.keys()],
      stationInfo: (name) => stationDetails.get(name),
      update(observations) {
        if (observations.length !== overview.rows.size || observations.some(({ station, pm25 }) => overview.rows.get(station)?.pm25 !== pm25)) {
          heat = null;
          requestDraw();
        }
        overview.rows = new Map(observations.map((row) => [row.station, row]));
        const max = Math.max(0, ...observations.filter((row) => Number.isFinite(row.pm25)).map((row) => row.pm25));
        limit = Math.max(100, Math.ceil(max / 50) * 50);
        setView(flat);
        pinStation(overview.selected);
      },
      select: pinStation,
    };
  };
})();

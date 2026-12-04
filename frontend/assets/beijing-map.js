(() => {
  "use strict";

  const INITIAL_ANGLE = -.48;
  const PALETTE = {
    low: { light: "#55ba9e", face: "#168875", shade: "#126558" },
    mid: { light: "#f8d889", face: "#dbad40", shade: "#a26d26" },
    high: { light: "#f4ae72", face: "#c47736", shade: "#93511e" },
    missing: { light: "#dbe5dd", face: "#85978e", shade: "#63786f" },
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
    const overview = { rows: new Map(), selected: null, stations: null, rings: null };
    let angle = INITIAL_ANGLE;
    let flat = false;
    let picking = [];
    let drag = null;
    let frameHandle = 0;
    let limit = 100;

    function requestDraw() {
      if (frameHandle) return;
      frameHandle = requestAnimationFrame(() => {
        frameHandle = 0;
        draw();
      });
    }

    function pinStation(name) {
      overview.selected = name;
      pin.hidden = !name;
      if (name) {
        button("map-pin-name").textContent = name;
        button("map-pin-reading").textContent = reading(overview.rows.get(name)?.pm25);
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
      const tilt = flat ? 1 : .55;
      const cosine = Math.cos(flat ? 0 : angle);
      const sine = Math.sin(flat ? 0 : angle);
      const plan = ([x, y]) => [x * cosine - y * sine, x * sine + y * cosine];
      const footprint = overview.rings.flatMap((ring) => ring.map(plan));
      const xs = footprint.map(([x]) => x);
      const ys = footprint.map(([, y]) => y * tilt);
      const maxX = Math.max(...xs), minX = Math.min(...xs);
      const maxY = Math.max(...ys) + (flat ? 0 : .075);
      const altitude = (value) => flat || !Number.isFinite(value) ? 0 : Math.max(0, value) / limit * .60;
      const capHeights = [...overview.stations].map(([name, point]) =>
        plan(point)[1] * tilt - altitude(overview.rows.get(name)?.pm25));
      const minY = Math.min(...ys, ...capHeights);
      const scale = Math.min((width - 46) / (maxX - minX), (height - 68) / (maxY - minY));
      const offsetX = (width - (maxX + minX) * scale) / 2;
      const offsetY = (height - (maxY + minY) * scale) / 2;
      const project = (point, z = 0) => {
        const [x, depth] = plan(point);
        return [offsetX + x * scale, offsetY + (depth * tilt - z) * scale];
      };

      const backdrop = context.createRadialGradient(width * .51, height * .40, 0, width * .51, height * .40, Math.max(width, height) * .66);
      backdrop.addColorStop(0, "#eff7ec");
      backdrop.addColorStop(1, "#d4e7d4");
      context.fillStyle = backdrop;
      context.fillRect(0, 0, width, height);

      if (!flat) {
        const edges = overview.rings.flatMap((ring) => ring.slice(0, -1).map((point, index) => [point, ring[index + 1]]));
        edges.sort((a, b) => plan(a[0])[1] + plan(a[1])[1] - plan(b[0])[1] - plan(b[1])[1]);
        for (const [a, b] of edges) {
          shape([project(a), project(b), project(b, -.075), project(a, -.075)], "#75a286", "#75a286");
        }
      }

      const surface = new Path2D();
      for (const ring of overview.rings) points(surface, ring.map((point) => project(point)));
      const terrain = context.createLinearGradient(0, 40, width * .66, height * .9);
      terrain.addColorStop(0, "#bbdabe");
      terrain.addColorStop(.6, "#cce4cc");
      terrain.addColorStop(1, "#b6d6bb");
      context.fillStyle = terrain;
      context.shadowColor = flat ? "transparent" : "#436d4c44";
      context.shadowBlur = flat ? 0 : 12;
      context.shadowOffsetY = flat ? 0 : 6;
      context.fill(surface, "evenodd");
      context.shadowColor = "transparent";
      context.shadowBlur = 0;
      context.shadowOffsetY = 0;
      context.save();
      context.clip(surface, "evenodd");
      context.strokeStyle = "#edf7eccc";
      context.lineWidth = 1;
      context.beginPath();
      for (let line = -1.4; line <= 1.4; line += .12) {
        context.moveTo(...project([line, -1.4]));
        context.lineTo(...project([line, 1.4]));
        context.moveTo(...project([-1.4, line]));
        context.lineTo(...project([1.4, line]));
      }
      context.stroke();
      context.restore();
      context.strokeStyle = "#669775";
      context.lineWidth = 1.55;
      context.stroke(surface);

      picking = [];
      const sortedStations = [...overview.stations].sort((a, b) => plan(a[1])[1] - plan(b[1])[1]);
      for (const [name, point] of sortedStations) {
        const value = overview.rows.get(name)?.pm25;
        const palette = PALETTE[level(value)];
        const base = project(point);
        const z = altitude(value);
        const tip = project(point, z);
        const half = Math.max(.014, 4.5 / scale);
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
        const selected = overview.selected === name;
        context.beginPath();
        context.arc(...tip, selected ? 7.5 : z > .006 ? 3.4 : 5.4, 0, 2 * Math.PI);
        context.fillStyle = palette.light;
        context.fill();
        context.lineWidth = selected ? 2.4 : 1.35;
        context.strokeStyle = selected ? "#173b2a" : "#f8fff8";
        context.stroke();
        picking.push({ name, base, tip });
      }
      const compass = [30, 30];
      const north = plan([0, -1]);
      context.beginPath();
      context.moveTo(...compass);
      context.lineTo(compass[0] + north[0] * 15, compass[1] + north[1] * 15);
      context.strokeStyle = "#365e48";
      context.lineWidth = 2;
      context.stroke();
      context.font = "bold 11px system-ui";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillStyle = "#244531";
      context.fillText("B", compass[0] + north[0] * 24, compass[1] + north[1] * 24);
    }

    function locate(event) {
      const rectangle = canvas.getBoundingClientRect();
      const x = event.clientX - rectangle.left;
      const y = event.clientY - rectangle.top;
      let best = null;
      let distance = 18;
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
      button("map-scale").textContent = flat ? "Bản đồ nhìn từ trên xuống." : `Thang chiều cao hiện tại: 0–${number.format(limit)} µg/m³.`;
      requestDraw();
    }

    button("map-3d").addEventListener("click", () => setView(false));
    button("map-2d").addEventListener("click", () => setView(true));
    button("rotate-left").addEventListener("click", () => setView(false, angle - Math.PI / 10));
    button("rotate-right").addEventListener("click", () => setView(false, angle + Math.PI / 10));
    button("reset-map").addEventListener("click", () => setView(flat, INITIAL_ANGLE));
    button("map-pin-detail").addEventListener("click", () => { if (overview.selected) openStation(overview.selected); });
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      drag = { x: event.clientX, angle, moved: false };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!drag || flat) return;
      const shift = event.clientX - drag.x;
      if (Math.abs(shift) <= 3 && !drag.moved) return;
      drag.moved = true;
      canvas.classList.add("is-dragging");
      angle = drag.angle + shift * .012;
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

    fetch("/static/data/beijing.json", { signal: AbortSignal.timeout(10000) })
      .then((response) => {
        if (!response.ok) throw new Error("Map data unavailable");
        return response.json();
      }).then(({ boundary, stations }) => {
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
        overview.rings = rings.map((ring) => ring.map(normalize));
        overview.stations = new Map(Object.entries(stations).map(([name, coordinate]) => [name, normalize(coordinate)]));
        canvas.dataset.stationCount = String(overview.stations.size);
        button("map-message").hidden = true;
        setView(false);
      }).catch(() => {
        button("map-message").textContent = "Không tải được bản đồ. Bạn vẫn có thể chọn trạm trong danh sách.";
      });

    return {
      update(observations) {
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

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function createCurveChart(canvas, handles, changePoint) {
  const plotElement = canvas.parentElement;
  let points = [];
  let temperature;
  let editable = false;
  let plot;
  let drag;

  function releaseDrag() {
    const { pointerId } = drag;
    drag = null;
    delete plotElement.dataset.dragging;
    if (plotElement.hasPointerCapture(pointerId)) plotElement.releasePointerCapture(pointerId);
  }

  function render(nextPoints, nextTemperature, canEdit) {
    if (drag && (!canEdit || nextPoints !== points || nextPoints[drag.index] !== drag.point)) releaseDrag();
    points = nextPoints;
    temperature = nextTemperature;
    editable = canEdit;
    plot = drawCurve(canvas, points, temperature, drag?.range);

    const count = editable && plot ? points.length : 0;
    if (handles.children.length !== count) {
      handles.replaceChildren(...Array.from({ length: count }, () => {
        const handle = document.createElement("span");
        handle.className = "curve-handle";
        return handle;
      }));
    }
    Array.from(handles.children).forEach((handle, index) => {
      handle.style.left = plot.x(points[index].temp) + "px";
      handle.style.top = plot.y(points[index].pwm) + "px";
      handle.toggleAttribute("data-active", drag?.index === index);
    });
  }

  function pointerPosition(event) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * canvas.clientWidth / rect.width,
      y: (event.clientY - rect.top) * canvas.clientHeight / rect.height,
    };
  }

  function movePoint(event) {
    if (drag?.pointerId !== event.pointerId || !plot) return;
    const position = pointerPosition(event);
    const { index, point, offsetX, offsetY } = drag;
    const previous = points[index - 1];
    const next = points[index + 1];
    const min = Math.max(-32768, plot.low * 10, previous ? Math.round(previous.temp * 10) + 1 : -Infinity);
    const max = Math.min(32767, plot.high * 10, next ? Math.round(next.temp * 10) - 1 : Infinity);
    const temp = min <= max
      ? clamp(Math.round(plot.temperatureAt(position.x - offsetX) * 10), min, max) / 10
      : point.temp;
    const pwm = clamp(Math.round(plot.pwmAt(position.y - offsetY) * 10), 0, 1000) / 10;
    if (temp !== point.temp || pwm !== point.pwm) changePoint(index, temp, pwm);
  }

  function endDrag(event) {
    if (drag?.pointerId !== event.pointerId) return;
    releaseDrag();
    render(points, temperature, editable);
  }

  plotElement.addEventListener("pointerdown", event => {
    if (drag || !editable || !plot || !event.isPrimary || event.button !== 0
      || !event.target.closest(".curve-handle")) return;

    const position = pointerPosition(event);
    let index = 0;
    let nearest = Infinity;
    points.forEach((point, candidate) => {
      const distance = Math.hypot(position.x - plot.x(point.temp), position.y - plot.y(point.pwm));
      if (distance < nearest) {
        index = candidate;
        nearest = distance;
      }
    });
    const point = points[index];
    drag = {
      pointerId: event.pointerId,
      index,
      point,
      range: { low: plot.low, high: plot.high },
      offsetX: position.x - plot.x(point.temp),
      offsetY: position.y - plot.y(point.pwm),
    };
    event.preventDefault();
    plotElement.setPointerCapture(event.pointerId);
    plotElement.dataset.dragging = "";
    render(points, temperature, editable);
  });
  plotElement.addEventListener("pointermove", movePoint);
  plotElement.addEventListener("pointerup", event => {
    movePoint(event);
    endDrag(event);
  });
  plotElement.addEventListener("pointercancel", endDrag);
  plotElement.addEventListener("lostpointercapture", endDrag);

  return render;
}

function drawCurve(canvas, points, temperature, range) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const context = canvas.getContext("2d");
  if (!context || !width || !height) return;

  const scale = window.devicePixelRatio || 1;
  const deviceWidth = Math.round(width * scale);
  const deviceHeight = Math.round(height * scale);
  if (canvas.width !== deviceWidth || canvas.height !== deviceHeight) {
    canvas.width = deviceWidth;
    canvas.height = deviceHeight;
  }
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, width, height);

  const colors = getComputedStyle(canvas);
  const foreground = colors.getPropertyValue("--md-on-surface-variant").trim();
  const grid = colors.getPropertyValue("--md-outline-variant").trim();
  const primary = colors.getPropertyValue("--md-primary").trim();
  const fill = colors.getPropertyValue("--md-primary-container").trim();
  const surface = colors.getPropertyValue("--md-surface-container-low").trim();
  const marker = colors.getPropertyValue("--chart-marker").trim();

  const liveSample = Number.isFinite(temperature) ? [temperature] : [];
  const low = range?.low ?? Math.floor(Math.min(20, ...liveSample, ...points.map(point => point.temp - 5)) / 10) * 10;
  const high = range?.high ?? Math.ceil(Math.max(80, ...liveSample, ...points.map(point => point.temp + 5)) / 10) * 10;
  const left = 34;
  const right = width - 16;
  const top = 14;
  const bottom = height - 24;
  const x = value => left + (value - low) / (high - low) * (right - left);
  const y = value => bottom - value / 100 * (bottom - top);

  context.font = "12px system-ui, sans-serif";
  context.fillStyle = foreground;
  context.strokeStyle = grid;
  context.lineWidth = 1;
  context.textBaseline = "middle";
  context.textAlign = "right";
  for (let percent = 0; percent <= 100; percent += 25) {
    const row = y(percent);
    context.fillText(String(percent), left - 8, row);
    context.beginPath();
    context.moveTo(left, row);
    context.lineTo(right, row);
    context.stroke();
  }

  const columns = width < 380 ? 3 : 6;
  context.textAlign = "center";
  context.textBaseline = "top";
  for (let index = 0; index <= columns; index++) {
    const tick = Math.round(low + (high - low) * index / columns);
    const column = x(tick);
    context.fillText(String(tick), column, bottom + 8);
    context.beginPath();
    context.moveTo(column, top);
    context.lineTo(column, bottom);
    context.stroke();
  }

  if (points.length) {
    const first = points[0];
    const last = points.at(-1);
    const trace = () => {
      context.moveTo(left, y(first.pwm));
      for (const point of points) context.lineTo(x(point.temp), y(point.pwm));
      context.lineTo(right, y(last.pwm));
    };

    const gradient = context.createLinearGradient(0, top, 0, bottom);
    gradient.addColorStop(0, fill);
    gradient.addColorStop(1, surface);
    context.beginPath();
    trace();
    context.lineTo(right, bottom);
    context.lineTo(left, bottom);
    context.closePath();
    context.fillStyle = gradient;
    context.fill();

    context.beginPath();
    trace();
    context.strokeStyle = primary;
    context.lineWidth = 2.5;
    context.lineJoin = "round";
    context.stroke();
  }

  if (Number.isFinite(temperature)) {
    const column = x(temperature);
    context.beginPath();
    context.setLineDash([4, 4]);
    context.strokeStyle = marker;
    context.lineWidth = 1.5;
    context.moveTo(column, top);
    context.lineTo(column, bottom);
    context.stroke();
    context.setLineDash([]);
  }

  for (const point of points) {
    context.beginPath();
    context.arc(x(point.temp), y(point.pwm), 4.5, 0, Math.PI * 2);
    context.fillStyle = surface;
    context.strokeStyle = primary;
    context.lineWidth = 2.5;
    context.fill();
    context.stroke();
  }

  return {
    low, high, x, y,
    temperatureAt: column => low + (column - left) / (right - left) * (high - low),
    pwmAt: row => (bottom - row) / (bottom - top) * 100,
  };
}

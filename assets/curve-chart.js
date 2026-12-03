export function drawCurve(canvas, points, temperature) {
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

  const samples = points.map(point => point.temp);
  if (Number.isFinite(temperature)) samples.push(temperature);
  const low = Math.floor(Math.min(20, ...samples) / 10) * 10;
  const high = Math.ceil(Math.max(80, ...samples) / 10) * 10;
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
}

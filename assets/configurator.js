import { connectUsbreeze, CurveChangedError, sameCurve } from "./usbreeze-hid.js";
import { drawCurve } from "./curve-chart.js";

const element = id => document.getElementById(id);
const ui = {
  connection: element("connection-state"),
  connect: element("connect"),
  connectLabel: element("connect-label"),
  connectIcon: element("connect-icon"),
  demo: element("demo"),
  notice: element("notice"),
  noticeText: element("notice-text"),
  temperature: element("temperature"),
  rpmCount: element("rpm-count"),
  rpmTotal: element("rpm-total"),
  hostCount: element("host-count"),
  channels: element("channel-count"),
  fans: element("fans"),
  fanTemplate: element("fan-template"),
  editorFan: element("editor-fan"),
  sensorName: element("sensor-name"),
  controlMode: element("control-mode"),
  curveMessage: element("curve-message"),
  curveMessageText: element("curve-message-text"),
  retryCurve: element("retry-curve"),
  editorBody: element("editor-body"),
  chart: element("curve-chart"),
  chartTemperature: element("chart-temperature"),
  form: element("curve-form"),
  pointCount: element("point-count"),
  addPoint: element("add-point"),
  sensorPicker: element("sensor-picker"),
  sensorSelect: element("sensor-select"),
  points: element("points"),
  pointTemplate: element("point-template"),
  formError: element("form-error"),
  saveNote: element("save-note"),
  reset: element("reset"),
  save: element("save"),
  saveLabel: element("save-label"),
  snackbar: element("snackbar"),
};

const wholeNumber = new Intl.NumberFormat("zh-CN");
const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });

function sampleController() {
  const temperature = 42.6;
  const rpm = [1240, 978, 1160, 860, 1485, 0, 755, 0];
  const curves = rpm.map((_, index) => ({
    sensor: 0,
    points: [
      { temp: 30, pwm: 25 + index },
      { temp: 45, pwm: 42 + index },
      { temp: 60, pwm: 68 + index },
      { temp: 80, pwm: 100 },
    ],
  }));
  return {
    info: { fanCount: rpm.length, sensorCount: 1, curvePointsMax: 4 },
    readStatus() {
      return {
        temps: [temperature],
        fans: curves.map(({ points }, index) => {
          const host = index === 4;
          const edge = points.findIndex(point => point.temp >= temperature);
          let pwm = points.at(-1).pwm;
          if (edge === 0) pwm = points[0].pwm;
          if (edge > 0) {
            const left = points[edge - 1];
            const right = points[edge];
            pwm = left.pwm + (right.pwm - left.pwm) * (temperature - left.temp) / (right.temp - left.temp);
          }
          return { rpm: rpm[index], pwm: host ? 62 : pwm, host };
        }),
      };
    },
    readCurve(fan) {
      return structuredClone(curves[fan]);
    },
    saveCurve(fan, draft) {
      curves[fan] = structuredClone(draft);
      return this.readCurve(fan);
    },
  };
}

function createSession(controller, demo = false) {
  return {
    controller,
    demo,
    online: true,
    fan: 0,
    curves: new Map(),
    readErrors: new Map(),
    reading: new Set(),
    status: null,
    statusError: "",
  };
}

const demoSession = createSession(sampleController(), true);
let session = demoSession;
let lastDeviceSession;
let connecting = false;
let saving = false;
let pollTimer;
let snackbarTimer;

function fanName(index) {
  return "FAN " + (index + 1);
}

function sensorName(index) {
  if (index === 0) return "STM32 芯片温度";
  return "温度传感器 " + (index + 1);
}

function curveEntry() {
  return session.curves.get(session.fan);
}

function notice(message = "") {
  ui.notice.hidden = !message;
  ui.noticeText.textContent = message;
}

function snackbar(message) {
  clearTimeout(snackbarTimer);
  ui.snackbar.textContent = message;
  ui.snackbar.hidden = false;
  snackbarTimer = setTimeout(() => { ui.snackbar.hidden = true; }, 4500);
}

function renderConnection() {
  const state = connecting ? "busy" : session.demo ? "demo" : session.online ? "connected" : "lost";
  const labels = { busy: "连接处理中", demo: "演示模式", connected: "已连接", lost: "未连接" };
  const canDisconnect = !session.demo && session.online;

  ui.connection.dataset.state = state;
  ui.connection.textContent = labels[state];
  ui.connectLabel.textContent = canDisconnect ? "断开设备" : "连接设备";
  ui.connectIcon.textContent = canDisconnect ? "\ue4fa" : "\ue1e0";
  ui.connect.disabled = connecting || saving;
  ui.demo.hidden = session.online;
  ui.demo.disabled = connecting || saving;
}

function renderStats() {
  const stats = session.online ? session.status : null;
  const temp = stats?.temps[0];
  ui.temperature.textContent = Number.isFinite(temp) ? decimal.format(temp) : "—";
  ui.rpmCount.textContent = stats ? wholeNumber.format(stats.fans.filter(fan => fan.rpm > 0).length) : "—";
  ui.rpmTotal.textContent = " / " + session.controller.info.fanCount + " 路";
  ui.hostCount.textContent = stats ? wholeNumber.format(stats.fans.filter(fan => fan.host).length) : "—";

  for (const [index, button] of Array.from(ui.fans.children).entries()) {
    const fan = stats?.fans[index];
    button.querySelector(".fan-rpm").textContent = fan ? wholeNumber.format(fan.rpm) + " RPM" : "— RPM";
    button.querySelector(".fan-pwm").textContent = fan ? decimal.format(fan.pwm) + "% PWM" : "— % PWM";
    button.setAttribute("aria-pressed", String(index === session.fan));
    button.disabled = saving;
  }

  const fan = stats?.fans[session.fan];
  ui.controlMode.hidden = !fan;
  ui.controlMode.textContent = fan?.host ? "主机接管" : "设备调速";
  ui.controlMode.dataset.host = String(Boolean(fan?.host));
  updateSaveNote();
  renderChart();
}

function renderChannels() {
  const count = session.controller.info.fanCount;
  const buttons = Array.from({ length: count }, (_, index) => {
    const button = ui.fanTemplate.content.firstElementChild.cloneNode(true);
    button.dataset.fan = index;
    button.querySelector(".fan-name").textContent = fanName(index);
    return button;
  });
  ui.channels.textContent = count + " 路";
  ui.fans.replaceChildren(...buttons);
  renderStats();
}

function renderChart() {
  const entry = curveEntry();
  if (!entry || ui.editorBody.hidden) return;
  const points = entry.draft.points;
  const ordered = points.every(({ temp, pwm }, index) =>
    Number.isFinite(temp) && Number.isFinite(pwm) && pwm >= 0 && pwm <= 100
    && (index === 0 || temp > points[index - 1].temp));
  const temp = session.online ? session.status?.temps[entry.draft.sensor] : null;
  ui.chartTemperature.hidden = !Number.isFinite(temp);
  drawCurve(ui.chart, ordered ? points : [], temp);
}

function renderEditor() {
  const entry = curveEntry();
  ui.editorFan.textContent = fanName(session.fan);
  const sensor = entry?.draft.sensor ?? 0;
  ui.sensorName.textContent = sensor < session.controller.info.sensorCount ? sensorName(sensor) : "请选择温度传感器";
  ui.editorBody.hidden = !entry;
  ui.curveMessage.hidden = Boolean(entry);

  if (!entry) {
    const error = session.readErrors.get(session.fan);
    ui.curveMessageText.textContent = error || (session.online ? "正在读取风扇曲线…" : "连接设备以读取这路风扇的曲线。");
    ui.retryCurve.hidden = !error || !session.online;
    return;
  }

  const sensors = session.controller.info.sensorCount;
  ui.sensorPicker.hidden = sensors === 1 && sensor === 0;
  ui.sensorSelect.replaceChildren(...Array.from({ length: sensors }, (_, index) =>
    new Option(sensorName(index), index, false, index === sensor)));
  if (sensor >= sensors) ui.sensorSelect.selectedIndex = -1;

  const cards = entry.draft.points.map(({ temp, pwm }, index) => {
    const card = ui.pointTemplate.content.firstElementChild.cloneNode(true);
    card.dataset.point = index;
    const label = "点 " + (index + 1);
    card.querySelector(".point-name").textContent = label;
    card.querySelector(".remove-point").setAttribute("aria-label", "删除" + label);
    const temperature = card.querySelector('input[name="temp"]');
    temperature.value = Number.isFinite(temp) ? temp : "";
    temperature.setAttribute("aria-label", label + " 温度（°C）");
    const output = card.querySelector('input[name="pwm"]');
    output.value = Number.isFinite(pwm) ? pwm : "";
    output.setAttribute("aria-label", label + " PWM（%）");
    return card;
  });
  ui.points.replaceChildren(...cards);
  updateForm();
}

function flagInvalid(input, invalid) {
  input.closest(".number-field").toggleAttribute("data-invalid", invalid);
  input.setAttribute("aria-invalid", String(invalid));
  if (invalid) input.setAttribute("aria-describedby", "form-error");
  else input.removeAttribute("aria-describedby");
}

function updateSaveNote() {
  const entry = curveEntry();
  let message = "";
  if (entry && !session.online) message = "重新连接设备后可保存。";
  else if (session.status?.fans[session.fan]?.host) message = "设备接管风扇后，离线曲线会生效。";
  else if (entry && !sameCurve(entry.saved, entry.draft)) message = "有未保存的修改";
  if (ui.saveNote.textContent !== message) ui.saveNote.textContent = message;
}

function updateForm() {
  const entry = curveEntry();
  if (!entry) return false;

  const { curvePointsMax, sensorCount } = session.controller.info;
  const { draft } = entry;
  const changed = !sameCurve(entry.saved, draft);
  const locked = connecting || saving || !session.online;
  let error = draft.points.length ? "" : "请添加至少一个曲线点。";
  let previous = -Infinity;
  for (const [index, card] of Array.from(ui.points.children).entries()) {
    const point = draft.points[index];
    const temp = card.querySelector('input[name="temp"]');
    const pwm = card.querySelector('input[name="pwm"]');
    const invalidTemp = !Number.isFinite(point.temp) || temp.validity.rangeUnderflow
      || temp.validity.rangeOverflow || temp.validity.stepMismatch;
    const outOfOrder = Number.isFinite(point.temp) && point.temp <= previous;
    const invalidPwm = !Number.isFinite(point.pwm) || point.pwm < 0 || point.pwm > 100 || pwm.validity.stepMismatch;
    if (invalidTemp) error ||= "请输入设备支持的温度，精确到 0.1°C。";
    else if (outOfOrder) error ||= "各点温度须从低到高排列。";
    if (invalidPwm) error ||= "PWM 须在 0–100% 之间，精确到 0.1%。";
    if (Number.isFinite(point.temp)) previous = point.temp;
    flagInvalid(temp, invalidTemp || outOfOrder);
    flagInvalid(pwm, invalidPwm);
    temp.disabled = locked;
    pwm.disabled = locked;
    card.querySelector(".remove-point").disabled = locked || draft.points.length <= 1;
  }

  if (draft.sensor < 0 || draft.sensor >= sensorCount) error ||= "请选择有效的温度传感器。";
  ui.sensorSelect.disabled = locked;
  ui.pointCount.textContent = draft.points.length + " / " + curvePointsMax;
  ui.addPoint.disabled = locked || draft.points.length >= curvePointsMax;
  ui.reset.disabled = locked || !changed;
  ui.save.disabled = locked || !changed || Boolean(error);
  ui.saveLabel.textContent = saving ? "正在保存…" : session.demo ? "保存演示曲线" : "保存到设备";
  ui.formError.textContent = error || entry.writeError || "";
  ui.formError.hidden = !ui.formError.textContent;
  updateSaveNote();
  renderChart();
  return !error && changed;
}

async function readCurve(current, fan) {
  if (!current.online || current.curves.has(fan) || current.reading.has(fan)) return;
  current.readErrors.delete(fan);
  current.reading.add(fan);
  const controller = current.controller;
  if (current === session && fan === session.fan) renderEditor();
  try {
    const saved = await controller.readCurve(fan);
    if (current.controller === controller) current.curves.set(fan, { saved, draft: structuredClone(saved) });
  } catch (error) {
    if (current.controller === controller) current.readErrors.set(fan, error.message || "读取风扇曲线失败。");
  } finally {
    current.reading.delete(fan);
    if (current === session && fan === session.fan) renderEditor();
  }
}

function pollStatus(current) {
  clearTimeout(pollTimer);
  const controller = current.controller;
  const isCurrent = () => current === session && current.online && current.controller === controller;

  async function refresh() {
    if (!isCurrent()) return;
    if (!saving) {
      try {
        const status = await controller.readStatus();
        if (!isCurrent()) return;
        current.status = status;
        if (current.statusError === ui.noticeText.textContent) notice();
        current.statusError = "";
      } catch (error) {
        if (!isCurrent()) return;
        current.status = null;
        const message = "读取设备状态失败。 " + error.message;
        if (current.statusError !== message) notice(message);
        current.statusError = message;
      }
      renderStats();
    }
    if (isCurrent() && !current.demo) pollTimer = setTimeout(refresh, 1000);
  }

  void refresh();
}

function showSession(current) {
  session = current;
  renderConnection();
  renderChannels();
  renderEditor();
  void readCurve(current, current.fan);
  pollStatus(current);
}

function markDisconnected() {
  clearTimeout(pollTimer);
  session.online = false;
  session.status = null;
  renderConnection();
  renderStats();
  renderEditor();
}

ui.connect.addEventListener("click", async () => {
  if (connecting || saving) return;
  if (!session.demo && session.online) {
    const controller = session.controller;
    connecting = true;
    markDisconnected();
    notice();
    await controller.close().catch(() => {});
    connecting = false;
    renderConnection();
    return;
  }

  if (!window.isSecureContext || !navigator.hid) {
    notice("请使用桌面 Chrome 或 Edge，通过 HTTPS 或 localhost 打开页面后连接 USBreeze。");
    return;
  }

  connecting = true;
  renderConnection();
  updateForm();
  notice();
  try {
    const controller = await connectUsbreeze(navigator.hid);
    if (!controller) return;

    const current = createSession(controller);
    const previous = lastDeviceSession;
    if (previous?.controller.device === controller.device
      && previous.controller.info.serial === controller.info.serial) {
      current.fan = previous.fan < controller.info.fanCount ? previous.fan : 0;
      for (const [fan, entry] of previous.curves) {
        if (fan < controller.info.fanCount && !sameCurve(entry.saved, entry.draft)) {
          current.curves.set(fan, entry);
        }
      }
    }
    lastDeviceSession = current;
    showSession(current);
  } catch (error) {
    notice("连接设备失败。 " + error.message);
  } finally {
    connecting = false;
    renderConnection();
    updateForm();
  }
});

navigator.hid?.addEventListener("disconnect", ({ device }) => {
  if (session.online && session.controller.device === device) {
    markDisconnected();
    notice("USBreeze 已断开。重新连接后可继续操作。");
  }
});

ui.demo.addEventListener("click", () => {
  notice();
  showSession(demoSession);
});

element("dismiss-notice").addEventListener("click", () => notice());

ui.fans.addEventListener("click", event => {
  const button = event.target.closest(".fan");
  if (!button || saving) return;
  session.fan = Number(button.dataset.fan);
  renderEditor();
  renderStats();
  void readCurve(session, session.fan);
});

ui.retryCurve.addEventListener("click", () => { void readCurve(session, session.fan); });

ui.points.addEventListener("input", event => {
  const input = event.target;
  const point = input.closest(".point");
  if (!point || saving) return;
  const entry = curveEntry();
  entry.draft.points[Number(point.dataset.point)][input.name] = input.valueAsNumber;
  entry.writeError = "";
  updateForm();
});

ui.points.addEventListener("click", event => {
  const button = event.target.closest(".remove-point");
  if (!button || saving) return;
  const entry = curveEntry();
  const index = Number(button.closest(".point").dataset.point);
  if (entry.draft.points.length <= 1) return;
  entry.draft.points.splice(index, 1);
  entry.writeError = "";
  renderEditor();
  ui.points.children[Math.min(index, entry.draft.points.length - 1)]?.querySelector("input").focus();
});

ui.sensorSelect.addEventListener("change", () => {
  const entry = curveEntry();
  entry.draft.sensor = Number(ui.sensorSelect.value);
  entry.writeError = "";
  ui.sensorName.textContent = sensorName(entry.draft.sensor);
  updateForm();
});

ui.addPoint.addEventListener("click", () => {
  const entry = curveEntry();
  const points = entry.draft.points;
  if (points.length >= session.controller.info.curvePointsMax || saving) return;
  const last = points.at(-1);
  points.push({
    temp: Number.isFinite(last?.temp) ? Math.min(3276.7, Math.round(last.temp * 10 + 100) / 10) : 30,
    pwm: Number.isFinite(last?.pwm) ? last.pwm : 25,
  });
  entry.writeError = "";
  renderEditor();
  ui.points.lastElementChild?.querySelector("input").focus();
});

ui.reset.addEventListener("click", () => {
  const entry = curveEntry();
  entry.draft = structuredClone(entry.saved);
  entry.writeError = "";
  renderEditor();
  if (!ui.addPoint.disabled) ui.addPoint.focus();
  else ui.points.querySelector("input")?.focus();
});

ui.form.addEventListener("submit", async event => {
  event.preventDefault();
  if (ui.save.disabled || !updateForm()) return;
  const current = session;
  const fan = current.fan;
  const entry = curveEntry();
  saving = true;
  entry.writeError = "";
  renderConnection();
  renderStats();
  updateForm();
  try {
    const saved = await current.controller.saveCurve(fan, entry.draft, entry.saved);
    entry.saved = saved;
    entry.draft = structuredClone(saved);
    if (current === session) {
      snackbar(current.demo ? "演示曲线已保存" : "曲线已读回核对，设备已接收保存请求");
      pollStatus(current);
    }
  } catch (error) {
    if (error instanceof CurveChangedError) entry.saved = error.curve;
    entry.writeError = error.message || "保存失败，请重试。";
  } finally {
    saving = false;
    renderConnection();
    renderStats();
    renderEditor();
    if (current === session && current.demo) pollStatus(current);
  }
});

new ResizeObserver(renderChart).observe(ui.chart);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderChart);
showSession(demoSession);

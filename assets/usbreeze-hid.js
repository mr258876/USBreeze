const USBREEZE = { vendorId: 0x1d50, productId: 0x6193, usagePage: 0xff60, usage: 0x01 };
const HOST_OVERRIDE = 0x8000;

// Payload sizes come from Firmware/Src/USBD_User_HID_0.c. WebHID sends the ID separately.
const FAN_INFO = { id: 0x01, size: 15 };
const FAN_RPM = { id: 0x02, size: 18, capacity: 4, width: 4 };
const FAN_TEMP = { id: 0x03, size: 18, capacity: 8, width: 2 };
const FAN_PWM = { id: 0x04, size: 18, capacity: 8, width: 2 };
const CURVE_CONFIG = { id: 0x05, size: 4 };
const CURVE_POINTS = { id: 0x06, size: 19, capacity: 4 };

const UPDATE_RAM = 0x01;
const SAVE_FLASH = 0x02;

export function sameCurve(a, b) {
  return a.sensor === b.sensor && a.points.length === b.points.length
    && a.points.every((point, index) =>
      point.temp === b.points[index].temp && point.pwm === b.points[index].pwm);
}

export class CurveChangedError extends Error {
  constructor(curve) {
    super("设备上的曲线已更改。已更新读回值，你可以检查草稿后再次保存。");
    this.curve = curve;
  }
}

export async function connectUsbreeze(hid) {
  const devices = await hid.requestDevice({ filters: [USBREEZE] });
  if (devices.length === 0) return null;

  const device = devices.find(candidate =>
    candidate.vendorId === USBREEZE.vendorId
    && candidate.productId === USBREEZE.productId
    && candidate.collections.some(collection =>
      collection.usagePage === USBREEZE.usagePage && collection.usage === USBREEZE.usage));
  if (!device) throw new Error("找不到 USBreeze 配置接口。请检查设备固件版本。");

  try {
    await device.open();
    const controller = new UsbreezeHid(device);
    await controller.readInfo();
    return controller;
  } catch (error) {
    if (device.opened) await device.close().catch(() => {});
    throw error;
  }
}

class UsbreezeHid {
  #pending = Promise.resolve();
  #prefixOnRead;

  constructor(device) {
    this.device = device;
  }

  async readInfo() {
    const data = await this.#receive(FAN_INFO);
    this.info = {
      serial: data.getUint32(2, true),
      fanCount: data.getUint8(6),
      pwmMax: data.getUint16(8, true),
      sensorCount: data.getUint8(10),
      curvePointsMax: data.getUint8(12),
    };
    if (!this.info.fanCount || !this.info.sensorCount
      || !(data.getUint8(7) & 1) || !(data.getUint8(11) & 1)
      || !this.info.pwmMax || this.info.pwmMax >= HOST_OVERRIDE
      || !this.info.curvePointsMax || this.info.curvePointsMax > CURVE_POINTS.capacity) {
      throw new Error("设备返回了不兼容的风扇参数。请检查配置接口和固件版本。");
    }
  }

  readStatus() {
    return this.#run(async () => {
      const rpms = await this.#readChunks(FAN_RPM, this.info.fanCount,
        (data, offset) => data.getUint32(offset, true));
      const levels = await this.#readChunks(FAN_PWM, this.info.fanCount,
        (data, offset) => data.getUint16(offset, true));
      const temps = await this.#readChunks(FAN_TEMP, this.info.sensorCount, (data, offset) => {
        const temperature = data.getInt16(offset, true);
        return temperature === -32768 ? null : temperature / 10;
      });

      return {
        temps,
        fans: levels.map((level, index) => ({
          rpm: rpms[index],
          pwm: (level & 0x7fff) * 100 / this.info.pwmMax,
          host: Boolean(level & HOST_OVERRIDE),
        })),
      };
    });
  }

  readCurve(fan) {
    return this.#run(() => this.#readCurve(fan));
  }

  saveCurve(fan, draft, baseline) {
    return this.#run(async () => {
      const desired = {
        sensor: draft.sensor,
        points: draft.points.map(({ temp, pwm }) => ({
          temp: Math.round(temp * 10) / 10,
          pwm: Math.round(pwm * this.info.pwmMax / 100) * 100 / this.info.pwmMax,
        })),
      };
      this.#validateCurve(desired);
      const before = await this.#readCurve(fan);
      if (!sameCurve(before, baseline) && !sameCurve(before, desired)) {
        throw new CurveChangedError(before);
      }

      let readback = before;
      if (!sameCurve(before, desired)) {
        try {
          await this.#applyCurve(fan, desired, before.points.length);
          readback = await this.#readCurve(fan);
          if (!sameCurve(readback, desired)) throw new Error("读回的曲线与草稿不一致。");
        } catch (error) {
          await this.#restoreCurve(fan, before);
          throw error;
        }
      }

      await this.#send(CURVE_CONFIG, Uint8Array.of(fan, SAVE_FLASH, 0, 0));
      return readback;
    });
  }

  close() {
    return this.#run(async () => {
      if (this.device.opened) await this.device.close();
    });
  }

  #run(operation) {
    // The firmware shares query offsets across requests. Keep each SET/GET pair together.
    const result = this.#pending.then(operation);
    this.#pending = result.catch(() => {});
    return result;
  }

  #send(report, payload) {
    return this.device.sendFeatureReport(report.id, payload);
  }

  async #receive(report) {
    const data = await this.device.receiveFeatureReport(report.id);
    // Learn the host framing from FAN_INFO and reject truncated numbered reports.
    this.#prefixOnRead ??= data.byteLength > report.size;
    if (!this.#prefixOnRead && data.byteLength === report.size) return data;
    if (this.#prefixOnRead && data.byteLength >= report.size + 1 && data.getUint8(0) === report.id) {
      return new DataView(data.buffer, data.byteOffset + 1, report.size);
    }
    throw new Error("Feature Report 0x" + report.id.toString(16).padStart(2, "0")
      + " 长度或编号不匹配。请检查设备固件。");
  }

  async #readChunks(report, total, decode) {
    const values = [];
    while (values.length < total) {
      const offset = values.length;
      const query = new Uint8Array(report.size);
      query[0] = offset;
      await this.#send(report, query);
      const data = await this.#receive(report);
      const count = data.getUint8(1);
      if (data.getUint8(0) !== offset || !count || count > Math.min(report.capacity, total - offset)) {
        throw new Error("设备返回了意外的数据分片。若 FanControl 正在使用设备，请关闭后重试。");
      }
      for (let index = 0; index < count; index++) {
        values.push(decode(data, 2 + index * report.width));
      }
    }
    return values;
  }

  async #readCurve(fan) {
    await this.#send(CURVE_CONFIG, Uint8Array.of(fan, 0, 0, 0));
    const config = await this.#receive(CURVE_CONFIG);
    const count = config.getUint8(2);
    if (config.getUint8(0) !== fan || count > this.info.curvePointsMax) {
      throw new Error("设备返回了意外的风扇曲线配置。请重新读取。");
    }

    const points = [];
    if (count > 0) {
      // An explicit selector avoids depending on the firmware's auto-advance cursor.
      const query = new Uint8Array(CURVE_POINTS.size);
      query[0] = fan;
      await this.#send(CURVE_POINTS, query);
      const data = await this.#receive(CURVE_POINTS);
      if (data.getUint8(0) !== fan || data.getUint8(1) !== 0
        || data.getUint8(2) < count || data.getUint8(2) > CURVE_POINTS.capacity) {
        throw new Error("设备返回了意外的风扇曲线点。请重新读取。");
      }
      for (let index = 0; index < count; index++) {
        const offset = 3 + index * 4;
        points.push({
          temp: data.getInt16(offset, true) / 10,
          pwm: data.getInt16(offset + 2, true) * 100 / this.info.pwmMax,
        });
      }
    }
    return { sensor: config.getUint8(3), points };
  }

  #validateCurve(curve) {
    let previous = -Infinity;
    if (curve.sensor < 0 || curve.sensor >= this.info.sensorCount
      || !curve.points.length || curve.points.length > this.info.curvePointsMax) {
      throw new Error("曲线点数量或温度传感器超出设备支持范围。");
    }
    for (const { temp, pwm } of curve.points) {
      if (!Number.isFinite(temp) || temp < -3276.8 || temp > 3276.7 || temp <= previous
        || !Number.isFinite(pwm) || pwm < 0 || pwm > 100) {
        throw new Error("请检查曲线点的温度顺序和 PWM 范围。");
      }
      previous = temp;
    }
  }

  async #applyCurve(fan, curve, previousCount) {
    const config = Uint8Array.of(fan, UPDATE_RAM, curve.points.length, curve.sensor);
    const payload = new Uint8Array(CURVE_POINTS.size);
    payload.set([fan, 0, curve.points.length]);
    const view = new DataView(payload.buffer);
    curve.points.forEach(({ temp, pwm }, index) => {
      const offset = 3 + index * 4;
      view.setInt16(offset, Math.round(temp * 10), true);
      view.setInt16(offset + 2, Math.round(pwm * this.info.pwmMax / 100), true);
    });

    // Shrink first or grow last so the firmware only uses initialized points.
    if (curve.points.length < previousCount) await this.#send(CURVE_CONFIG, config);
    if (curve.points.length > 0) await this.#send(CURVE_POINTS, payload);
    if (curve.points.length >= previousCount) await this.#send(CURVE_CONFIG, config);
  }

  async #restoreCurve(fan, before) {
    if (!this.device.opened) return;
    try {
      const current = await this.#readCurve(fan);
      if (!sameCurve(current, before)) await this.#applyCurve(fan, before, current.points.length);
    } catch {
      // Preserve the original error. The next write will read the device before changing it.
    }
  }
}

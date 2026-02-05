# USBreeze HID Page

## Introduction

USBreeze is a dual-purpose USB HID device that manages both PC chassis fans and addressable RGB lighting.

While the Generic Desktop (Usage Page 0x01) defines Computer Chassis Device (0x0B) and a coarse RPM (0xC1) usage, these are insufficient for modern fan control: they lack autonomous mode configuration (e.g., on/off handover, temperature-to-PWM curves, safety fallbacks).

For RGB, we rely on LampArray (Usage Page 0x59) for host-driven frames/effects. However, LampArray likewise does not cover autonomous lighting configuration (device-side effects, channel routing, etc.).

This document defines a vendor-defined HID usage page to fill those gaps while remaining compatible with existing Generic Desktop RPM readings and LampArray host control.

## Goals & Scope

* Unify fan and RGB control under one HID interface with clear capability discovery.
* Provide autonomous mode configuration for both fans (curves, hysteresis, fallbacks) and RGB (device-side effects, channel maps).
* Support host override with fine granularity (per-fan/per-channel), plus safe USB-link loss behavior.
* Keep reports small and fixed-length (≤64 B typical) for full-speed HID interrupt endpoints.
* Preserve forward compatibility via capabilities bitfields and versioned info reports.

## Design Principles

* Vendor-defined Usage Page: 0xFF60.
* TLC (Top-Level Collection): USBreezeController (0x01)
  Two logical groups inside:

  * FAN (thermal sensing, RPM, PWM %, curves, host override)
  * RGB (channel maps, autonomous effects, debugging stream)
* Fixed-size reports with published maxima; actual counts provided by \*\_INFO reports. Unused slots are zero/invalid-filled.
* Endianness: little-endian.

## Report IDs (suggested)

| Group | Report ID | Name                | Type            | Purpose                            |
| ----- | --------: | ------------------- | --------------- | ---------------------------------- |
| FAN   |    `0x01` | FAN\_INFO           | **Feature R**   | discovery & limits                 |
|       |    `0x02` | FAN\_FAN\_RPM       | **Feature R/W** | temps/RPM snapshot request         |
|       |    `0x03` | FAN\_TEMP\_SENSOR   | **Feature R/W** | temperature snapshot               |
|       |    `0x04` | FAN\_CONTROL\_VALUE | **Feature R/W** | per-fan PWM% control (chunked)     |
|       |    `0x05` | FAN\_CURVE\_CFG     | **Feature R/W** | per-fan curve policy & flags       |
|       |    `0x06` | FAN\_CURVE\_POINTS  | **Feature R/W** | per-fan curve points (chunked)     |
| RGB   |    `0x07` | RGB\_INFO           | **Feature R**   | discovery & limits                 |
|       |    `0x08` | RGB\_HID\_CH\_MAP   | **Feature R/W** | HID logical ch → LED ID ranges     |
|       |    `0x09` | RGB\_PHY\_CH\_MAP   | **Feature R/W** | physical ch → LED ID ranges        |
|       |    `0x0A` | RGB\_DEBUG\_CTRL    | **Feature R/W** | debug on/off                       |
|       |    `0x0B` | RGB\_DEBUG\_PIXELS  | **Feature W**   | small debug pixel writes (chunked) |

## Report Strctures
### 1) FAN\_INFO — RID 0x01（Feature, R）

Collection: U_FAN_INFO (0x10)

读取一次即可得到容量与能力位，未用字段为 0。当前固件会填充：`fan_count`、`pwm_max_pct`、`temp_count`、`temp_caps`（bit0=1 表示温度为 0.1°C 量纲）。其余如 `fw_bcd`、`serial`、`fan_caps`、`curve_pts_max`、`rpm_poll_min_ms` 字段存在于报告中，可用于前向兼容。

| Usage                               | Name              | Note                                                 |
| ----------------------------------- | ----------------- | ---------------------------------------------------- |
| `U_FW_BCD (0x11)`                   | `fw_bcd`          | 固件版本（BCD）                                      |
| `U_DEVICE_SERIAL (0x12)`            | `serial`          | 序列号                                               |
| `U_FAN_COUNT (0x13)`                | `fan_count`       | 实际风扇数                                           |
| `U_FAN_CAPABILITIES (0x14)`         | `fan_caps`        | 位图：bit0 曲线，bit1 可使用RPM控制转速 |
| `U_FAN_PWM_MAX_PERCENT (0x15)`      | `pwm_max_pct`     | 通常 100                                             |
| `U_TEMP_SENSOR_COUNT (0x16)`        | `temp_count`      | 实际温度传感器数                                     |
| `U_TEMP_SENSOR_CAPABILITIES (0x17)` | `temp_caps`       | 位图：bit0=温度以 0.1°C 表示                                   |
| `U_FAN_CURVE_POINTS_MAX (0x18)`     | `curve_pts_max`   | 每条曲线最大点数                                     |
| `U_RPM_POLL_MIN_MS (0x19)`          | `rpm_poll_min_ms` | 最小轮询周期                                         |

### 2) FAN\_RPM — RID 0x02（Feature, R/W）

Collection: U\_FAN\_RPM (0x20)

分片快照：一次返回 N 个风扇的 RPM 值。**拉取式**：先 **SET\_REPORT** 写入 `id_offset` 与期望的 `in_packet`，随后 **GET\_REPORT** 返回从该偏移开始的实际 N 个转速并自动推进内部偏移，便于连续读取。

| Usage                        | 字段          | 说明         |
| ---------------------------- | ----------- | ---------- |
| `U_FAN_RPM_ID_OFFSET (0x21)` | `id_offset` | 起始风扇 ID    |
| `U_FAN_RPM_IN_PACKET (0x22)` | `in_packet` | 本片包含数量 N   |
| `U_FAN_RPM_VALUE (0x23)`     | `rpms[N]`   | 实际转速，空位填 0 |

### 3) TEMP\_SENSOR — RID 0x03（Feature, R/W）

Collection: U\_TEMP\_SENSOR (0x30)

与 RPM 报告同样的分片模式。

| Usage                            | 字段          | 说明                   |
| -------------------------------- | ----------- | -------------------- |
| `U_TEMP_SENSOR_ID_OFFSET (0x31)` | `id_offset` | 起始传感器 ID             |
| `U_TEMP_SENSOR_IN_PACKET (0x32)` | `in_packet` | 本片包含数量 N             |
| `U_TEMP_SENSOR_VALUE (0x33)`     | `temps[N]`  | 温度值，量纲为 0.1°C；无效填最小值 |


### 4) FAN\_CONTROL\_VALUE — RID 0x04（Feature, R/W）

Collection: U\_FAN\_CONTROL\_VALUE (0x40)

对若干风扇写入 PWM 覆写值（按 `pwm_max_pct` 标度）。

| Usage                            | 字段          | 说明                        |
| -------------------------------- | ----------- | ------------------------- |
| `U_FAN_CONTROL_ID_OFFSET (0x41)` | `id_offset` | 起始风扇 ID                   |
| `U_FAN_CONTROL_IN_PACKET (0x42)` | `in_packet` | N                         |
| `U_FAN_CONTROL_VALUE (0x43)`     | `values[N]` | PWM 值（0…`pwm_max_pct`），最高位代表控制状态（0：设备控制，1：主机接管控制） |

### 5) FAN\_CURVE\_CFG — RID 0x05（Feature, R/W）

Collection: U\_FAN\_CURVE\_CFG (0x50)

**工作流**：先 **SET\_REPORT** 写入 `fan_id`（以及可选的 `op_flags` 与 `curve_cfg`），随后 **GET\_REPORT** 返回该 `fan_id` 的 `curve_cfg`。未先 SET 的情况下，连续 GET 将依次返回 0…`fan_count`−1 的风扇配置（轮询式）。

`op_flags` 语义：bit0=更新设备中的曲线配置；bit1=将曲线保存到 Flash。

| Usage               | 字段          | 读写  | 说明                          |
| ------------------- | ----------- | --- | --------------------------- |
| `U_FAN_ID (0x1A)`   | `fan_id`    | R/W | 待查询/配置的风扇 ID                |
| `U_OP_FLAGS (0x51)` | `op_flags`  | R/W | 操作标志（bit0 更新；bit1 写入 Flash） |
| `U_CURVE_POINT_COUNT_TOTAL (0x52)` | `point_count_total` | R/W  | 总点数                                                  |
| `U_TEMP_SENSOR_ID (0x1B)`          | `temp_sensor_id`    | R/W  | 用于读取温度的温度传感器id                              |


### 6) FAN\_CURVE\_POINTS — RID 0x06（Feature, R/W，chunked）

Collection: U\_FAN\_CURVE\_POINTS (0x60)

传输曲线的实际点阵，**本固件以结构数组传输**：每个点包含一对 `(temp_c, pwm_pct)`，不拆分为两个独立数组。

实际的 (T, PWM) 点阵分片；写入/读取均可用此 RID。

| Usage                             | 字段           | 读写 | 说明                                                 |
| --------------------------------- | -------------- | ---- | ---------------------------------------------------- |
| `U_FAN_ID (0x1A)`                 | `fan_id`       | R/W  | 目标风扇                                             |
| `U_FAN_CURVE_POINTS_ID (0x1C)`    | `curve_id`     | R/W  | 曲线控制点编号                                       |
| `U_CURVE_POINT_OFFSET (0x61)`     | `point_offset` | R/W  | 起始点索引                                           |
| `U_CURVE_POINTS_IN_PACKET (0x62)` | `in_packet`    | R/W  | 本片点数 N（写入时=你要写的 N；读取时=设备返回的 N） |
| `U_CURVE_POINT_TEMP (0x63)`       | `temps[N]`     | R/W  | 摄氏整数度（°C）                                     |
| `U_CURVE_POINT_PWM (0x64)`        | `pwms[N]`      | R/W  | 对应 PWM%（0–100）                                   |


> 建议温度单调递增；设备可在段内做线性插值。


## Minimal Usage Summary (for headers)
```c
#define USAGE_PAGE_USBREEZE        0xFF60
#define U_USBREEZE_CONTROLLER      0x01  // TL Collection

// FAN (0x10–0x5F)
#define U_FAN_INFO_REPORT          0x10 // CL
#define U_FW_BCD                   0x11 // SV
#define U_DEVICE_SERIAL            0x12 // SV
#define U_FAN_COUNT                0x13 // SV
#define U_FAN_CAPABILITIES         0x14 // SV
#define U_FAN_PWM_MAX_PERCENT      0x15 // SV
#define U_TEMP_SENSOR_COUNT        0x16 // SV
#define U_TEMP_SENSOR_CAPABILITIES 0x17 // SV
#define U_FAN_CURVE_POINTS_MAX     0x18 // SV
#define U_RPM_POLL_MIN_MS          0x19 // SV
#define U_FAN_ID                   0x1A // DV
#define U_TEMP_SENSOR_ID           0x1B // DV
#define U_FAN_CURVE_POINT_ID       0x1C // DV

#define U_FAN_RPM_REPORT           0x20 // CL
#define U_FAN_RPM_ID_OFFSET        0x21 // DV
#define U_FAN_RPMS_IN_PACKET       0x22 // DV
#define U_FAN_RPM_VALUE            0x23 // DV

#define U_TEMP_SENSOR_REPORT       0x30 // CL
#define U_TEMP_SENSOR_ID_OFFSET    0x31 // DV
#define U_TEMP_SENSORS_IN_PACKET   0x32 // DV
#define U_TEMP_SENSOR_VALUE        0x33 // DV

#define U_FAN_CONTROL_VALUE_REPORT 0x40 // CL
#define U_FAN_CONTROL_ID_OFFSET    0x41 // DV
#define U_FAN_CONTROLS_IN_PACKET   0x42 // DV
#define U_FAN_CONTROL_VALUE        0x43 // DV

#define U_FAN_CURVE_CFG_REPORT     0x50 // CL
#define U_OP_FLAGS                 0x51 // DV
#define U_CURVE_POINT_COUNT_TOTAL  0x52 // DV

#define U_FAN_CURVE_POINTS_REPORT  0x60 // CL
#define U_CURVE_POINT_ID_OFFSET    0x61 // DV
#define U_CURVE_POINTS_IN_PACKET   0x62 // DV
#define U_CURVE_POINT_TEMP         0x63 // DV
#define U_CURVE_POINT_PWM          0x64 // DV

// RGB (0xEF–0xA0)
#define U_RGB_INFO                 0xE0 // CL
#define U_HID_CHANNEL_COUNT        0xE1 // SV
#define U_PHY_CHANNEL_COUNT        0xE2 // SV
#define U_LED_CAPACITY             0xE3 // SV
#define U_RGB_DEBUG_DATA_FORMAT    0xE4 // SV
#define U_HID_CHANNEL_ID           0xE5 // DV
#define U_PHY_CHANNEL_ID           0xE6 // DV

#define U_RGB_HID_CH_MAP           0xD0 // CL
#define U_HID_CH_ENABLED           0xD1 // DV
#define U_HID_CH_RANGE_START       0xD2 // DV
#define U_HID_CH_LED_COUNT         0xD3 // DV

#define U_RGB_PHY_CH_MAP           0xC0 // CL
#define U_PHY_CH_ENABLED           0xC1 // DV
#define U_PHY_CH_RANGE_START       0xC2 // DV
#define U_PHY_CH_LED_COUNT         0xC3 // DV

#define U_RGB_DEBUG_CTRL           0xB0 // CL
#define U_DEBUG_ENABLE             0xB1 // DV

#define U_RGB_DEBUG_PIXELS         0xA0 // CL
#define U_FRAME_SEQ                0xA1 // DV
#define U_LED_OFFSET               0xA2 // DV
#define U_LED_COUNT                0xA3 // DV
#define U_PIXEL_DATA               0xA4 // DV

```


## License & Contribution

This usage page is vendor-defined for USBreeze devices. Contributions welcome via PRs; extensions must not break existing usages or repurpose capability bits.

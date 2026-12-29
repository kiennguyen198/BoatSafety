# BoatSafety

**Embedded safety monitoring and alerting for a near-shore model boat.** A course prototype using two ESP32 nodes, point-to-point LoRa, a custom PCB, a 3D-printed hull and a local monitoring dashboard.

[![Software checks](https://github.com/kiennguyen198/BoatSafety/actions/workflows/check.yml/badge.svg)](https://github.com/kiennguyen198/BoatSafety/actions/workflows/check.yml)

<p align="center"><img src="docs/media/boat-side-photo.jpg" alt="Assembled PLA model boat with cabin, electronics box and stern water compartment" width="720"></p>
<p align="center"><em>Assembled prototype: printed hull and cabin, electronics compartment, water tray and pump.</em></p>

[Demo](#demo) · [Architecture](#system-architecture) · [Firmware](#firmware-and-alert-logic) · [Hardware](#pcb-and-electronics) · [CAD](#mechanical-design) · [Dashboard](#shore-dashboard) · [Build and test](#build-and-test)

## Project overview

- Monitor water ingress with two float switches, attitude with MPU6050, gas/smoke indication with MQ-2, temperature with DHT11, GPS location and an SOS input.
- Automatically command a 5 V pump when either float is wet; indicate warnings locally with an LED and critical alarms with a buzzer.
- Send telemetry to a fixed shore receiver over 433 MHz point-to-point LoRa (not LoRaWAN). Local actuation continues without the shore link.

This is an educational model for one boat, one water compartment and one shore station. It is not a certified maritime safety device.

## Demo

Three bench clips show the assembled prototype and a separate recording demonstrates the dashboard using simulated telemetry. Simulated alerts are not evidence of physical sensor activation.

### Bench highlights (11 s)

https://github.com/user-attachments/assets/8e23ed34-4031-451e-98c5-d66e6c105f0d

[Original video file](docs/media/bench-demo.mp4)

Existing overview of sustained-heel warning, SOS display and pump discharge. The short montage is not a measured end-to-end timing test.

### Sustained heel – physical bench test (19 s)

https://github.com/user-attachments/assets/9634d255-03e8-4f3c-91a7-735d58a6c0ed

[Original video file](docs/media/heel-alert-bench.mp4)

The model is held at an angle and the dashboard shows the sustained-heel warning.

### Water discharge – physical bench test (15 s)

https://github.com/user-attachments/assets/e08b1f44-6892-4dc8-8242-213e2bccf551

[Original video file](docs/media/pump-discharge-bench.mp4)

Water is discharged through the hose into a collection bottle. The clip does not establish the full automatic float-to-pump start/stop cycle.

### Dashboard alert scenarios – simulation (39 s)

https://github.com/user-attachments/assets/000e8c67-79b1-4040-9df9-a9e18d1299f2

[Original video file](docs/media/alert-simulation.mp4) · [Browser-compatible H.264 copy](docs/media/alert-simulation-web.mp4)

Controlled, simulated messages demonstrate high water, attitude and fire-warning states. No physical fire or capsize test is implied.

## System architecture

<p align="center"><img src="docs/diagrams/architecture.svg" alt="Block diagram showing independent local boat control and one-way LoRa telemetry to shore dashboard" width="900"></p>
<p align="center"><em>Boat-side decisions remain independent of the radio and web connection.</em></p>

[Editable draw.io architecture](docs/diagrams/architecture.drawio) · [ESP32 firmware](esp32_test/) · [Dashboard source](dashboard/)

| Subsystem | Implementation |
| --- | --- |
| Boat node | ESP32, dual floats, MPU6050, MQ-2, DHT11, GPS and SOS; pump driver, LED, buzzer. |
| Wireless link | Two SX1278 modules, 433 MHz, SF7, 125 kHz bandwidth, CRC. BS6 has 27 fields. |
| Shore node | ESP32 decodes telemetry; newline-delimited JSON v1 through USB Serial at 115200 baud. |
| Monitoring | Local Node.js / browser dashboard; alerts, sensor status, event history and CSV export. |

Nominal telemetry interval is 2 s, with early transmissions on important state changes. A missing GPS fix does not block other telemetry or SOS.

## Firmware and alert logic

<p align="center"><img src="docs/diagrams/firmware-flow.svg" alt="Firmware flowchart of sensor read, filter, alert engine, output, BS6 packet transmission and loop" width="900"></p>
<p align="center"><em>Simplified control flow, based on the final BS6 firmware.</em></p>

[Editable draw.io flowchart](docs/diagrams/firmware-flow.drawio) · [Alert engine](esp32_test/include/alert_engine.h) · [Packet codec](esp32_test/include/demo_protocol.h)

### Automatic pump (AUTO)

| LOW float | HIGH float | Pump command | Interpretation |
| --- | --- | --- | --- |
| Dry | Dry | OFF | Normal water level |
| Wet | Dry | ON | Water detected |
| Wet | Wet | ON | High-water warning after confirmation |
| Dry | Wet | ON | Inconsistent floats when level attitude is confirmed; otherwise prioritize high water |

The pump state shown on the dashboard is a GPIO command, not measured flow feedback. The system can raise a warning if high water persists with the pump commanded ON for 60 s.

### Alert rules

| Alert | Activation condition (prototype thresholds) |
| --- | --- |
| High water | HIGH float wet for 2 s, except confirmed contradictory level inputs. |
| Float inconsistency | HIGH wet, LOW dry, and level attitude confirmed for 3 s. |
| Sustained heel | Filtered heel ≥20° to the same side for 5 s; clears below 15° for 2 s. |
| Suspected capsize | Filtered inclination ≥75° for 3 s; clears below 60° for 3 s. |
| Suspected smoke / fire | MQ-2 raw ADC >700 for smoke; ≥1,000 with DHT11 ≥45°C for suspected fire, confirmed over two readings after MQ-2 warm-up. |
| SOS | Button press latches a local and transmitted alert until locally cleared or rebooted. |

Thresholds are model-demo settings, not calibrated hazard limits. Sensor validity, filtering, confirmation time and hysteresis help reduce short-motion false alarms.

## PCB and electronics

| KiCad copper layers (top and bottom) | Fabricated two-layer carrier PCB |
| --- | --- |
| <img src="docs/media/carrier-copper-layers.png" alt="KiCad top and bottom copper layer drawings" width="430"> | <img src="docs/media/carrier-fabricated-board.jpg" alt="Actual fabricated green PCB before soldering" width="430"> |

Custom 80 × 75 mm carrier PCB for the ESP32 and peripheral connectors. The PCB is fabricated; the 5 V pump is commanded through an external MOSFET driver. The MQ-2 analog input is scaled by a divider before the ESP32 ADC.

[KiCad project](hardware/) · [Connector map](hardware/connector_map.csv) · [Full schematic image](docs/media/carrier-schematic.png)

<p align="center"><img src="docs/media/boat-controls-and-water-tray.jpg" alt="Close-ups of actual local controls and stern water tray with two floats and pump" width="870"></p>
<p align="center"><em>Boat controls, dual-height float switches and pump assembly.</em></p>

## Mechanical design

| Dry-fit of the printed model | Printed hull, enclosure and components |
| --- | --- |
| <img src="mechanical/assembly/dry-fit.png" alt="Dry-fitted PLA hull and electronics enclosure" width="430"> | <img src="mechanical/assembly/printed-parts.png" alt="PLA parts laid out for assembly" width="430"> |

<p align="center"><img src="mechanical/assembly/slicer-plates.png" alt="Nine slicer plates laid out for fabrication" width="800"></p>
<p align="center"><em>23 STL models for 27 PLA pieces, arranged on nine print plates.</em></p>

The hull uses three printed sections, joined by splice plates and M3 fasteners. A 150 × 120 × 60 mm removable acrylic tray at the stern holds both floats and the pump. A separate 3 mm tray-cutting option is available.

[Mechanical design files](mechanical/) · [Full STEP assembly](mechanical/step/boat-assembly.step) · [STL print ZIP](mechanical/print/boatsafety-pla-stl.zip) · [Acrylic cutting pattern / drawing](mechanical/tray/)

## Shore dashboard

<p align="center"><img src="docs/media/dashboard-simulated-alert.png" alt="Dashboard showing a clearly labeled simulated suspected-fire warning in Vietnamese" width="900"></p>
<p align="center"><em>Example interface with SIMULATED telemetry, not a physical-fire test.</em></p>

- Separate indicators for USB connection, boat telemetry freshness and GPS fix; telemetry is stale after 6 s and lost after 15 s.
- Live visualization of float states, pump command, roll/pitch, temperature, smoke ADC, alert flags and valid GPS location when available; RSSI/SNR and last reception.
- Local event history and CSV export. The shore Node.js server provides the dashboard and local storage. The dashboard shows BS6 boat decisions rather than calculating them again from raw values.

## Build and test

Requirements: Python 3, C++17 compiler (g++ or $CXX), Node.js 24+, PlatformIO and a Chromium browser with Web Serial support.

```sh
git clone https://github.com/kiennguyen198/BoatSafety.git
cd BoatSafety
python scripts/check.py
pio run -d esp32_test -e esp32dev -e shore
node dashboard/server.mjs
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173), create a local account, and connect the shore ESP32 at 115200 baud. Flash each target with its corresponding PlatformIO environment after checking the board and port.

The [GitHub Actions workflow](https://github.com/kiennguyen198/BoatSafety/actions/runs/46354901031) passed the C++/JavaScript software checks and builds of both firmware targets. Host tests exercise controlled inputs and the BS6/JSON contract; they are distinct from physical validation.

## Bench evidence and next steps

| Observed or verified | Remaining verification |
| --- | --- |
| Two-layer PCB fabricated; model hull and tray assembled. | Power rail behavior at pump startup, repeatable electrical and water-seal tests. |
| Sustained-heel warning shown on shore dashboard. | False-alert rate in real waves and measured response latency. |
| Water discharged through hose into a bottle. | Complete automatic float-to-pump start/stop cycle and measured flow. |
| SOS state shown in bench montage. | Repeat synchronized SOS press-to-receive test; measure delivery and latency. |
| Software checks and both firmware builds passed. | Outdoor GPS fix and distance-dependent LoRa delivery; buoyancy and hull leak rate. |

## Project credit

Group course project for Embedded Systems Design (CE224), University of Information Technology, VNU-HCM. Portfolio repository maintained by Nguyen Trung Kien. The first commits import the course prototype, followed by reproducible build/test improvements. Third-party notices remain with their respective assets and KiCad libraries.

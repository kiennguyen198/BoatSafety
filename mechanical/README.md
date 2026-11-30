# BoatSafety mechanical files

The PLA hull is split into three sections. The electronics enclosure sits amidships. A removable acrylic tray at the stern holds the two float switches and the pump.

![Photo of the dry-fitted PLA hull, enclosure lid and stern opening](assembly/dry-fit.png)

## CAD and fabrication

| Purpose | Files |
| --- | --- |
| Inspect the installed layout | [Full boat assembly (STEP, 47 MiB)](step/boat-assembly.step), including modeled electronics, hoses and wiring for layout reference. |
| Inspect the printed pieces | [Print-parts assembly (STEP)](step/printed-parts.step). |
| Print the PLA parts | [STL package (ZIP)](print/boatsafety-pla-stl.zip), [individual STL files](print/stl/) and [quantities and dimensions (CSV)](print/parts.csv). |
| Cut the acrylic tray | [Tray assembly (STEP)](tray/acrylic-tray.step), [drawing (PDF)](tray/acrylic-tray-drawing.pdf) and [cutting pattern for 2 mm acrylic](tray/acrylic-2mm-cut.dxf). A [separate 3 mm pattern](tray/acrylic-3mm-alternative.dxf) is included. |
| Print the decals | [Dark-hull A4 sheet (PDF)](assembly/decals-dark-hull-a4.pdf) and [editable SVG](assembly/decals-dark-hull.svg). Print at 100% and check the 50 mm reference. |

## Printing and assembly

The PLA package contains **23 STL files for 27 pieces**. Print four rub rails and two decorative life rings. Print one of each remaining part. The largest part spans 196 mm. Import in millimeters and check the supplied orientations, adhesion and support in the slicer.

![Slicer screenshot showing the PLA parts arranged across nine print plates](assembly/slicer-plates.png)

Join the three hull sections and deck panels with their splice plates and M3 fasteners. Dry-fit the enclosure, lid and cabin before installing the controls. Fit the 150 × 120 × 60 mm acrylic tray in the stern opening and place the two float brackets at different heights. See the [KiCad project and connector map](../hardware/) for the electrical layout.

![Photo of the printed hull sections, deck panels, enclosure parts, rails and brackets before assembly](assembly/printed-parts.png)

The [bench demo](../docs/media/bench-demo.mp4) shows the prototype on a table. Buoyancy and hull leak rate remain unmeasured.

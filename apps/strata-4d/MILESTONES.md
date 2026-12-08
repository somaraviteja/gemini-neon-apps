# Strata 4D — Milestone Roadmap

## Wave 1 — Foundation & Museum-Grade Core (Completed)

- [x] **M01 — Project Scaffolding & Single-File Pipeline**
  - Vite + TypeScript + Three.js + `vite-plugin-singlefile` + Vitest setup producing a zero-CDN, self-contained `dist/index.html`.
- [x] **M02 — Deep-Time Planetary Tectonics & Crustal Evolution Kernel (`src/sim/geology.ts`)**
  - Deterministic seeded tectonic & stratigraphic simulation evolving 500 Ma → 0 Ma across 5 geological epochs (`Precambrian Rift`, `Plate Convergence`, `Orogenic Uplift`, `Erosion & Basins`, `Modern Relief`).
  - Convergent continental collision & crustal doubling, oceanic subduction trench & continuous plunging cold basalt slab, divergent rifting with stepped normal faults & mantle superplume, and tri-radial supercontinent breakup.
- [x] **M03 — Multi-Layer 3D Stratigraphic Column, Hydrology & Orographic Rain-Shadow Climate**
  - 7 strictly conserved contiguous horizons (`Asthenosphere/Mantle`, `Basalt Oceanic Crust`, `Granite Continental Basement`, `Folded Sandstone`, `Marine Fossil Limestone`, `Upper Shale`, `Alluvial Topsoil`) plus intrusive `Magma Plumes` and `Subducting Cold Slabs`.
  - Causal windward-to-leeward atmospheric moisture advection solver generating vivid windward rainforests and stark leeward rain-shadow deserts, plus D8 steepest-descent river drainage incision.
- [x] **M04 — Interactive 3D Planetary Diorama & Signature Geological "Cake-Slicer" (`src/viz/StrataScene.ts`, `src/viz/shaders.ts`)**
  - Custom GLSL terrain surface shader (5 view modes: `Natural Biomes`, `Hypsometric & Contours`, `Tectonic Stress & Plates`, `Rain Shadow & Winds`, `Subsurface Magma X-Ray`).
  - Custom GLSL stratigraphic cross-section cutaway shader backed by Float32 DataTextures rendering folded bedding laminations, fossil seams, incandescent animated magma plumes, plunging cold basalt slabs, thrust/normal fault traces, and translucent ocean slices across X-Cut, Z-Cut, Free Azimuth (0°–360°), and 90° Corner Wedge Peel modes with direct 3D handle dragging.
- [x] **M05 — Instant-Wow Presets, Synchronized 2D Cross-Section Inspector & Deep-Time Scrubber (`src/main.ts`, `src/viz/CrossSectionCanvas.ts`)**
  - 4 geological presets (`Himalayan Continental Collision`, `Pacific Subduction Trench & Volcanic Arc`, `East African Rift Valley`, `Ancient Supercontinent Breakup`) with synchronized 2D stratigraphic & rainfall cross-section canvas, live hover rock-column probe, and 500 Ma → Present playback controls.
- [x] **M06 — Automated Verification & Single-File Release Validation (`tests/geology.test.ts`)**
  - Comprehensive Vitest suite verifying deterministic seed reproducibility, stratigraphic conservation & ordering invariants across all presets/epochs, tectonic uplift & slab geometry, orographic rain-shadow moisture drop, arbitrary-azimuth cross-section accuracy, and smooth timeline interpolation; clean `tsc` + single-file `dist/index.html` build.

---

## Wave 2 — Physics Depth, Subsurface Volumetrics & Scientific Inspection

- [x] **M07 — True 3D Volumetric Magma Diapirs & Slab Ribbons in X-Ray Mode**
  - Sculpted 3D translucent volumetric magma diapir meshes (`createVolumetricMagmaMaterial`) and dual-surface plunging cold oceanic basalt slab ribbons (`createVolumetricSlabMaterial`) floating inside the ghostly translucent crustal shell in *Subsurface Magma X-Ray* mode, clipped seamlessly by the active Cake-Slicer.
- [x] **M08 — Interactive Core-Sample Drill Tool**
  - Toggleable `Core Drill` tool (plus Alt+Click shortcut) planting a glowing 3D borehole collar & vertical drill shaft into the diorama and opening a 3D-shaded cylindrical borehole rock core log (`src/viz/CoreLogCanvas.ts`) with textured lithologies, depth ruler, monotonic radiometric Ma ages, fossil markers, and magma/slab intercept alerts.
- [x] **M09 — Real-Time Hydraulic Erosion & Sediment Transport Replay**
  - Interactive `Rainstorm Erosion` toggle/replay mode simulating animated rainfall droplets streaming down steepest-descent topography, actively deepening river canyons, transporting golden sediment pulses, and building alluvial deltas with live eroded-volume telemetry and Reset Relief.
- [x] **M10 — Animated Sea-Level & Glaciation Eustasy Slider**
  - Independent global eustatic sea-level & glaciation slider (`-140 m` Ice Age to `+80 m` Greenhouse Earth) dynamically flooding continental shelves, shifting ocean cutaway meniscus & coastlines, and expanding/retreating alpine glacial ice sheets in real time.
- [x] **M11 — Interactive Cross-Section Pinning & Dual-Slice Fence Diagram**
  - Intersecting perpendicular cutaway fence slices (`Fence` mode: X + Z stratigraphic cross-walls) suspended inside a translucent terrain shell for classic museum structural-geology fence diagrams.
- [x] **M12 — Seismic Earthquake Hypocenter Cloud & Wadati-Benioff Zone**
  - Depth-colored pulsing 3D earthquake hypocenter spheres & expanding P-wave pulse rings (`generateSeismicHypocenters`) tracing plunging subduction slabs, orogenic thrust faults, rift zones, and volcanic swarms with live magnitude/depth telemetry.

---

## Wave 3 — Cartographic Polish, Interactive Pedagogy & Export

- [x] **M13 — Paleontological Fossil Horizon Explorer**
  - Toggleable `Fossil Sites` overlay placing golden amber specimen pins along exposed/uplifted marine limestone strata (ammonites, trilobites, crinoids uplifted onto alpine peaks) with clickable geological specimen cards showing depositional depth, uplift distance, and Ma age.
- [x] **M14 — Custom Plate Tectonic Sketch Editor (`src/sim/sketchEditor.ts`, `src/main.ts`)**
  - Interactive obsidian **Plate Tectonic Sketch Studio** modal with a 2D planetary map canvas and 5 brushes (*Continental Craton*, *Oceanic Trench / Subduction*, *Mantle Hotspot*, *Rift Zone*, and *Prevailing Wind Vector*), adjustable brush radius, `Clear`, `Randomize`, and `Evolve 500 Ma →` compiling user-painted layouts directly into the full 500 Ma → 0 Ma folded-stratigraphy, plunging-slab, magma-diapir, seismic, fossil, and rain-shadow engine.
- [x] **M15 — Spherical Globe-Sector Curvature Toggle**
  - Smooth `Planetary Curvature` slider/toggle morphing the 3D terrain block, ocean, cutaway walls, and subsurface magma/slab layers onto a curved spherical lithosphere wedge (`mapDioramaToSpherical`).
- [x] **M16 — Atmospheric Wind & Jetstream Ribbon Trails (`src/sim/geology.ts`, `src/viz/StrataScene.ts`)**
  - Upgraded `Wind Streams` into flowing animated 3D GLSL ribbon trails (`computeAtmosphericRibbons`, `atmosphericRibbonColor`) arcing smoothly up and over mountain ridges (respecting `Planetary Curvature`) with live adiabatic cooling & relative-humidity color coding: saturated deep-blue oceanic vapor → condensing luminous cyan/white orographic cloud bands on windward peaks → warm amber/ochre dry adiabatic Foehn rain-shadow winds descending leeward.
- [x] **M17 — High-Resolution Poster & SVG Cross-Section Export (`src/viz/exportPlate.ts`, `src/main.ts`)**
  - Compact `SVG Plate` and `PNG` export controls generating publication-grade standalone Vector SVG Geological Cross-Section Plates (title, epoch/Ma, elevation/depth & distance axes, 7 folded stratigraphic layers with lithology patterns, magma/slab contours, dashed rainfall curve, sea-level datum, fossil markers, full lithology legend) and `2×` HiDPI PNG 3D diorama snapshots with museum title/epoch watermarks.
- [x] **M18 — Guided Deep-Time Narrative Tours (`src/sim/tours.ts`, `src/viz/StrataScene.ts`, `src/main.ts`)**
  - Camera-choreographed multi-chapter museum tours (4–5 narrative chapters for every preset including custom sketched planets) smoothly interpolating spherical camera orbits (`setCameraOrbitPose`), scrubbing deep time (`500 Ma → 0 Ma`), sliding the Cake-Slicer cutaway, switching X-Ray / Rain-Shadow / Tectonics / Fossil / Curvature views, and presenting an unobtrusive museum caption card with `Prev`, `Play/Pause`, `Next`, and `Exit` controls.
- [x] **M19 — Structural Geology Dip/Strike Compass & Fold Wavelength Analyzer (`src/sim/structure.ts`, `src/viz/CrossSectionCanvas.ts`, `src/main.ts`)**
  - Computes bedding dip angle (`0°–90°`), right-hand-rule strike azimuth (`0°–360°`), fold classification (*Anticline Crest*, *Syncline Trough*, *Monocline Limb*, *Horizontal Strata*), dominant fold wavelength (km), and fault throw vector directly from stratigraphic horizon elevation fields, rendered in a live **Dip/Strike Structural Compass Rosette** inside the hover probe card and synchronized crosshair dip indicator on the 2D cross-section canvas.
- [x] **M20 — Real-Time Performance Telemetry HUD & Benchmark Verification Suite (`src/viz/telemetry.ts`, `tests/geology.test.ts`)**
  - Compact toggleable `Perf` telemetry badge displaying live FPS, frame-time + p95 latency sparkline (ms), WebGL draw calls, rendered triangle count, and active simulation grid/horizon resolution (`96²·7L`), paired with automated 1280×712 headless Chromium QA verification and expanded Vitest timing/conservation tests (24/24 passing).

---

## Wave 5 — Playback Optimization, Mantle Convection, Paleoclimate & Watersheds (Completed)

- [x] **Wave 4 Performance Optimization (`src/sim/geology.ts`, `src/viz/StrataScene.ts`, `src/main.ts`)**
  - Throttled deep-time animated playback simulation/DataTexture rebuilds to ~14 Hz / meaningful $\Delta t$ steps while keeping camera orbit & UI playhead smooth, reused pre-allocated `Float32Array` buffers in `sampleTimeline`, `copyGeologicalStateInto`, `reinitHydraulicErosionState`, and `rebuildSurfaceGeometry`, lazy-rebuilt hidden overlays on demand, and capped `renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))`.
- [x] **M21 — Live Mantle Convection & Subsurface Heat-Flow Vector Field (`src/sim/convection.ts`, `src/viz/shaders.ts`, `src/viz/StrataScene.ts`)**
  - Computes 3D subsurface asthenospheric thermal convection streamlines (hot upwelling plumes → lateral lithospheric ridge push → cold descending slab pull) and surface geothermal heat-flow density ($\text{mW/m}^2$).
  - Toggleable `Mantle Flow` overlay renders glowing animated crossed twin-ribbon 3D convection chevron arrows (crimson upwelling → amber-orange lateral ridge push → electric cyan downwelling slab pull) visible inside X-Ray, Fence, and cutaway views, paired with live `Heat Flow` ($\text{mW/m}^2$) telemetry in the hover probe.
- [x] **M22 — Interactive Paleoclimate & Biome Distribution Analytics Dock (`src/sim/climateAnalytics.ts`, `src/viz/ClimateAnalyticsCanvas.ts`, `src/main.ts`)**
  - Compact toggleable `Climate` top-bar button opening a floating obsidian **Paleoclimate & Biome Analytics** dock featuring a live stacked horizontal bar of surface biome percentages (*Ocean, Rainforest, Temperate, Tundra, Glacial Ice, Rain-Shadow Desert* summing to `100%`, live-coupled to eustatic sea level) plus an interactive scrubbable `500 Ma → 0 Ma` chart plotting Mean Elevation (km), Glaciation (%), and Rain-Shadow Aridity (%) with a synced vertical playhead.
- [x] **M23 — Dynamic River Watershed & Strahler Stream-Order Basin Explorer (`src/sim/watershed.ts`, `src/viz/shaders.ts`, `src/viz/StrataScene.ts`)**
  - Computes Priority-Flood conditioned D8 drainage basins, exact Strahler stream orders (`1–5`), drainage divide boundaries, catchment areas ($\text{km}^2$), and physical runoff discharge ($\text{m}^3/\text{s}$) for the top major watersheds.
  - Toggleable `Watersheds` overlay highlights distinct major river basins and dendritic Strahler stream trees directly on the 3D diorama; clicking any basin on terrain or cycling `All / ‹ / ›` inside the compact Watershed Telemetry Badge illuminates a single catchment from alpine headwater beacon to coastal alluvial delta.

---

## Wave 6 — Software-WebGL Responsiveness, Isostasy, Focal Mechanisms & Deep-Time Comparator (Completed)

- [x] **Software-WebGL Playback Responsiveness Polish (`src/viz/StrataScene.ts`, `src/main.ts`, `src/styles.css`)**
  - Proactively detects software WebGL (`SwiftShader`/`llvmpipe` or `>90 ms` frame duration), drops pixel ratio to `1.0` and disables heavy 16px software `backdrop-filter` re-blurs on software rasterizers, adaptively paces playback mesh/DataTexture rebuilds (`>= 220 ms` wall time + guaranteed clean idle rAF frames & HUD click yield), and distinguishes urgent single-frame interactions (`renderUrgent`) so `Watersheds`, `Climate`, `Isostasy`, `Compare`, and slice drags remain immediately responsive!
- [x] **M24 — Airy Isostatic Rebound & Crustal Root Flexure Visualizer (`src/sim/isostasy.ts`, `src/viz/CrossSectionCanvas.ts`, `src/main.ts`)**
  - Computes real Airy isostatic Moho crustal root thickness ($r_{\text{root}} = \max(0, h)\cdot \rho_c/(\rho_m - \rho_c)$ with $\rho_c=2800$, $\rho_m=3300\;\text{kg/m}^3$) beneath uplifted orogenic mountain belts AND thin-plate flexural glacial-load depression / peripheral forebulge / post-glacial rebound coupled live to the Eustatic Sea-Level / Ice-Age slider (`-140 m` ↔ `+80 m`).
  - Toggleable `Isostasy` overlay pill draws the dashed cyan/magenta **Airy Isostatic Moho Root** directly onto the 2D Cross-Section canvas with peak root/flexure badge, paired with live `Crust Root` (km) & `Rebound` (m) telemetry in the hover probe.
- [x] **M25 — Interactive Earthquake Moment-Tensor Focal Mechanism ("Beachball") Inspector (`src/sim/seismology.ts`, `src/viz/BeachballSvg.ts`, `src/viz/StrataScene.ts`, `src/main.ts`)**
  - Computes exact Aki-Richards double-couple strike/dip/rake nodal planes, orthogonal auxiliary plane, symmetric moment tensor ($M_{ij}$, trace $= 0$), scalar moment $M_0$, and lower-hemisphere `P`/`T`/`B` axes for every Wadati-Benioff hypocenter across *Megathrust Subduction*, *Intraslab Down-Dip*, *Continental Thrust*, *Normal Rift*, and *Volcanic Strike-Slip* regimes.
  - Clicking any 3D seismic hypocenter (or clicking the `Seismic: N events` telemetry badge to cycle quakes) opens a sleek non-overlapping **Focal Mechanism Inspector** card showing $M_w$, depth (km), regime badge, NP1 & NP2 angles, and an exact lower-hemisphere equal-area **Vector SVG "Beachball" diagram**.
- [x] **M26 — Multi-Epoch Deep-Time Split Cross-Section Comparator (`src/viz/CrossSectionCanvas.ts`, `src/main.ts`)**
  - Compact `Compare` toggle chip right in the 2D Cross-Section header (beside `SVG Plate` & `PNG`) overlays the primordial `500 Ma` (or pinned earlier epoch) paleo-topography & reference sedimentary horizon as luminous dashed amber curves over the current modern folded mountain belt, complete with a live `ΔPeak +X.X km since 500 Ma` cumulative uplift readout and `Pin` / `500 Ma` baseline control.

---

## Wave 7 — Museum Exhibition & Research-Grade Earth Science (Completed — 100% M01–M30)

- [x] **Wave 6 Micro-Polish (1280×712 Above-the-Fold Inspector Layout)**
  - Tightened vertical spacing inside the right inspector (`Overlay Layers` & compact 2-column `Stratigraphic Column`) so all 6 rows (11 overlay pills including `Isostasy` & `Auto-Orbit`) and the full stratigraphic legend + `Share` / `JSON` controls fit 100% above the fold (`scrollHeight === clientHeight === 548px`) at `1280×712` with zero scrollbar.
- [x] **M27 — Shareable `#world=...` Seeded Planet URLs & JSON World Export/Import (`src/sim/worldShare.ts`, `src/main.ts`)**
  - Compact `Share`, `JSON ↓`, and `JSON ↑` controls docked in the right inspector encoding active preset, seed, epoch Ma, slice mode/position/azimuth/corners, view mode, vertical exaggeration, planetary curvature, eustatic sea level, and recorded custom sketch strokes into a compact UTF-8 Base64URL `#world=...` hash with automatic startup & `hashchange` restoration, hardened validation/clamping, obsidian toast notifications, and full JSON export/import.
- [x] **M28 — Cinematic Exhibition Camera Presets & Auto-Flyover Mode (`src/viz/cameraPresets.ts`, `src/viz/StrataScene.ts`, `src/main.ts`)**
  - Sleek bottom-centered **Camera Views** pill strip (*Alpine Peak*, *Abyssal Trench*, *Magma Cutaway*, *Orbital Wedge*) plus toggleable *Flyover* exhibition loop with smooth cubic-eased arc-lifted camera splines (`evaluateCameraSpline`), shortest-arc azimuth wrapping, slice-adaptive cutaway alignment, and seamless cancellation on manual orbit drag.
- [x] **M29 — Interactive Geology Field-Work Challenges & Scored Identification Labs (`src/sim/challenges.ts`, `src/main.ts`)**
  - Toggleable compact `Labs` top-bar button & floating center-right **Earth-Science Challenges** drawer with 4 live-scored challenges (*1. Uplifted Marine Fossil > 5 km ASL*, *2. Drill Active Magma Chamber*, *3. Steep > 30° Fold Limb Compass*, *4. Ice-Age > 30% Shelf Exposure*), live progress meters, hints, sticky `✓ Verified` badges, celebratory toast alerts, and non-overlapping layout alongside Borehole Core / Fossil / Focal drawers.
- [x] **M30 — Edge-Case Earth-Science Stress Suite & Numerical Hardening (`tests/geology.test.ts`)**
  - Expanded Vitest suite to **40/40** passing tests covering extreme sketch brushes (240+ overlapping out-of-bounds strokes & empty sketch compilation), 100% spherical curvature round-trip accuracy (`< 1e-4`), 500-step hydraulic erosion mass balance & relief bounds, `#world=...` URL hash & JSON round-trips plus malformed/adversarial input resilience, all 4 M29 challenge evaluators, M28 cinematic camera spline endpoint convergence & NaN clamping, and zero-NaN finite invariants across every simulation kernel, preset, epoch, and eustatic extreme.


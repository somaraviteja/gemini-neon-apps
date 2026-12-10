# Gemini Neon Apps — Interactive 3D Physics, Science & Distributed Systems Studios

Six browser-native 3D physics, science, and software infrastructure studios combining **8 simulation engines** with zero installs, zero sign-ins, and zero external runtime dependencies (**443/443 automated physics & systems tests passing**). Everything runs locally in your browser at interactive frame rates using WebGL/WebGL2, Canvas2D, and Web Audio.

> **Try It Live Now**
> - **Main Home Page & Guides:** https://somaraviteja.github.io/gemini-neon-apps/
> - **All-in-One Tabbed Suite:** https://somaraviteja.github.io/gemini-neon-apps/showcase/

---

## Live Public Studios

Every studio opens directly as a full-screen web app and includes a native **Home** button in the top-left bar to return to the main landing page at any time.

| Studio | Live Public URL | Engines Included | Best For |
| --- | --- | --- | --- |
| **Optics Studio** *(2-in-1)* | https://somaraviteja.github.io/gemini-neon-apps/optics-studio/ | **Photonic Bench** (`#cinema-lab`) + **LumenForge** (`#cad-foundry`) | Cinema lens study, 3D cutaway barrels, Zemax `.zmx` CAD, thin-film coatings, GRIN/mirages, GPU bokeh |
| **Acoustics Studio** *(2-in-1)* | https://somaraviteja.github.io/gemini-neon-apps/acoustics-studio/ | **Resonance Architect** (`#hall-3d`) + **Sonic Glass** (`#cad-wavefield`) | 3D concert-hall sculpting, freeform CAD floorplans, QRD diffusers, GPU wavefields, live reverb & binaural audio |
| **Strata 4D** | https://somaraviteja.github.io/gemini-neon-apps/strata-4d/ | **Strata 4D** | 500-million-year plate tectonics, folded rock strata cake-slicing, borehole core drilling, rain-shadow climate |
| **AeroThermal Twin** | https://somaraviteja.github.io/gemini-neon-apps/aerothermal-twin/ | **AeroThermal Twin** | Urban heat-island & wind-tunnel simulation, EPA AQI smog, humidity plumes, GeoJSON districts, cooling ROI budgets |
| **LightCone Cloud** | https://somaraviteja.github.io/gemini-neon-apps/lightcone-cloud/ | **LightCone Cloud** | Relativistic `0.681c` subsea fiber & LEO laser planet, Raft/Spanner TrueTime `2ε` light cones, Red Sea cable-cut BGP chaos, Cloud FinOps ROI, Terraform/SQL export |
| **Cascade Reactor** | https://somaraviteja.github.io/gemini-neon-apps/cascade-reactor/ | **Cascade Reactor** | Lucidchart-style Google Cloud live architecture simulator (38 GCP icons, 24 GCP Chaos items, Lucidchart PNG/PDF/SVG diagram importer, 6 live lenses: `RPS` / `Latency` / `Data` / `Security` / `AI` / `$/mo`, Zero-Trust hardening, GenAI token TCO break-even, `hashicorp/google` Terraform export) |

*Tip: Previously shared individual URLs (`/photonic-bench/`, `/lumen-forge/`, `/resonance-architect/`, `/sonic-glass/`) automatically redirect to the matching workbench inside **Optics Studio** or **Acoustics Studio**.*

---

## How to Use Each Studio

### 1. Optics Studio — Spectral Ray-Tracing & Zemax Optical CAD
- **Open:** https://somaraviteja.github.io/gemini-neon-apps/optics-studio/
- **Direct modes:** [Cinema Lab & 3D Barrel](https://somaraviteja.github.io/gemini-neon-apps/optics-studio/#cinema-lab) · [Zemax CAD & GRIN Foundry](https://somaraviteja.github.io/gemini-neon-apps/optics-studio/#cad-foundry)
- **When to use it:**
  - Use **Cinema Lab & 3D Barrel** to study classic & cinema lenses (Cooke 50mm, Petzval Swirl, Achromat, Anamorphic), orbit a 270° cutaway lens barrel, animate focus pulls and focus breathing, pick materials on a Schott glass map, inspect polarization/stress birefringence, or view Twyman-Green interferograms.
  - Use **Zemax CAD & GRIN Foundry** to import/export sequential Zemax `.zmx` prescriptions, edit ISO 10110 even aspheres, design custom multi-layer dielectric coatings, test diffraction gratings, SELFOC GRIN rods, and Desert/Arctic atmospheric mirages, or convolve your own photo on the GPU.
- **Quickstart:**
  1. Switch between the two workbenches at the top bar (or click **? Mode Guide** anytime to compare tools).
  2. Drag glass elements, aperture iris, or the sensor plane directly on the optical rail; click **AF / Auto-Focus** or **Optimize** to converge spot size.
  3. Upload a local photo (or enable webcam in Cinema Lab) to see real through-lens bokeh, distortion, and chromatic fringing with a live **A | B** split wipe.
  4. Launch the 5-chapter **Tour** or 4 scored **Labs** in Cinema Lab, or run thermal (`−40°C..+85°C`) and Monte-Carlo yield sweeps in **Thermal / Tol**.
- **Exports:** Sequential Zemax `.zmx`, `2560×1440` HDR spectral PNG poster, vector SVG schematic, and JSON prescriptions.

### 2. Acoustics Studio — 3D Room Acoustics & GPU Wavefield CAD
- **Open:** https://somaraviteja.github.io/gemini-neon-apps/acoustics-studio/
- **Direct modes:** [3D Parametric Hall](https://somaraviteja.github.io/gemini-neon-apps/acoustics-studio/#hall-3d) · [CAD & GPU Wavefield](https://somaraviteja.github.io/gemini-neon-apps/acoustics-studio/#cad-wavefield)
- **When to use it:**
  - Use **3D Parametric Hall** to sculpt 3D rooms (vaulted/sloped/parabolic dome ceilings, splayed fan-shaped halls, coupled reverb chambers), check ASHRAE HVAC noise (`NC-15`–`NC-45`) and full ISO 3382-1 concert-hall metrics, walk through in 3D, or share rooms via `#room=...` links.
  - Use **CAD & GPU Wavefield** to draw custom walls, paint 8 ISO 354 materials, place physical Schroeder QRD-7/11/13 diffusers or curved parabolic reflectors, watch a WebGL2 `512×320` tri-band RGB wavefield, map seat-by-seat audience coverage (`C80`/`STI`/`SPL`), and audition via KEMAR 3D Pinna HRTF.
- **Quickstart:**
  1. Pick a room preset (e.g., *Gothic Cathedral*, *Cedar/Vienna Hall*, *Mastering Studio*, *Glass Atrium*, *Whispering Dome*).
  2. Press `Space` (**Clap**) or `P` (**Play**) in 3D Hall—or **Clap Pulse** / **Listen Binaural** in CAD & Wavefield—to hear live convolution reverb immediately. *(Headphones recommended for binaural HRTF.)*
  3. Drop your own dry `.wav`/`.mp3` audio or toggle **Live Mic**, switch to **Walk / POV Walk** (`W`/`A`/`S`/`D` + drag), or click **Auto-Tune / + Solve Treatment** to hit target `RT60` and speech clarity.
  4. Run the 5-chapter **Tour** in 3D Hall or the 5 scored **★ Challenges** in CAD & Wavefield.
- **Exports:** DAW-ready 24-bit / 32-bit stereo `.wav` impulse responses (RIR), `1:20` vector SVG architectural floorplan, printable HTML spec report, room JSON, and shareable `#room=...` URLs.

### 3. Strata 4D — Deep-Time Planetary Tectonics & Geological Cake-Slicer
- **Open:** https://somaraviteja.github.io/gemini-neon-apps/strata-4d/
- **When to use it:** Teach or explore mountain building, folded stratigraphy, mantle magma plumes, orographic rain shadows, river erosion, glaciation, and earthquakes across 500 million years—or paint custom tectonic worlds.
- **Quickstart:**
  1. Pick a preset (*Himalayan Collision*, *Pacific Subduction*, *East African Rift*, *Supercontinent Breakup*)—or click **Sketch** to paint your own plates—and scrub the bottom **500 Ma → 0 Ma** timeline.
  2. Slice open the 3D crust with the **Geological Cake-Slicer** (`X-Cut`, `Z-Cut`, `Azimuth`, `Wedge`, `Fence`) or drag the golden 3D slice handle directly on the diorama.
  3. Hover terrain for live elevation, rainfall, heat flow, Airy crustal root, and the **Brunton Dip/Strike Compass**. Click **Core Drill** (or `Alt+Click`) to pull a borehole rock core log, toggle **Rainstorm** erosion, and slide **Eustatic Sea Level** (`−140 m` to `+80 m`).
  4. Launch **Tour** for narrated flyovers or **Labs** for 4 scored geology field-work challenges.
- **Exports:** Shareable `#world=...` planet URL, JSON world file, annotated vector SVG cross-section plate, and `2×` PNG snapshot.

### 4. AeroThermal Twin — Urban Microclimate, Wind Tunnel & Cooling ROI
- **Open:** https://somaraviteja.github.io/gemini-neon-apps/aerothermal-twin/
- **When to use it:** Evaluate urban heat-island cooling, street-level wind canyons, traffic smog (`PM2.5` / `NOx` / EPA AQI), humidity plumes, pedestrian heat exposure, and dollar-budgeted cooling ROI across real or sculpted city blocks.
- **Quickstart:**
  1. Pick a city (*Phoenix Plaza*, *Manhattan Canyon*, *Med Courtyard*, *Tokyo Alley*)—or open **Blueprint I/O** (`I`) to load built-in *Barcelona Eixample* / *Singapore Marina* GeoJSON districts—and select **Summer / Heat Dome / Equinox / Winter** on the bottom bar.
  2. Paint interventions with **Sculptor Brushes** (`1` Tree, `2` Green Roof, `3` Limestone, `4` Mist Plaza, `5` Shade Sail, `6` Tower+, `7` Demolish, `8` Probe), or click **Auto-Cool** and **ROI Budget** to optimize under a spending cap.
  3. Switch map layers (`UTCI`, `Surf`, `Wind`, `Curl`, `AQI` [`A`], `RH%` [`H`]), toggle **GPU 256²** (`G`), inspect a vertical **Canyon Slice** (`C`), or compare Shortest vs. **Cool Path** pedestrian routes.
  4. Click **★ Missions** (`M`) for 5 scored urban-cooling challenges or **24h Profile** (`D`) for hourly thermal stress curves.
- **Exports:** `1600×1000` vector SVG engineering poster (Dark Obsidian & Light Print themes), `2×` PNG showcase, Markdown & JSON audit reports, and GeoJSON.

### 5. LightCone Cloud — Relativistic Subsea Fiber, Consensus Spacetime & Global Cloud FinOps
- **Open:** https://somaraviteja.github.io/gemini-neon-apps/lightcone-cloud/
- **When to use it:** Right-size multi-region cloud & distributed database topologies (Raft, Paxos, Google Spanner TrueTime `2ε`, CockroachDB, Edge CRDTs, Global LLM KV-Routers), stress-test geopolitical subsea cable cuts (Red Sea Bab-el-Mandeb, Luzon Strait, Transatlantic), and quantify latency-driven checkout conversion bleed vs. cloud egress TCO.
- **Quickstart:**
  1. Pick a topology preset (*TrueTime 5-Node*, *Red Sea Cut ⚡*, *Hollow-Core HFT*, *LLM Edge Mesh*, *us-east-1 Only*) and press `Space` (**⚡ Fire Quorum**) — toggle **🔊 Sonar** to hear real speed-of-light replica acknowledgments around Earth.
  2. Switch optical media (*SMF-28 Subsea Silica `0.681c`*, *Hollow-Core Photonic Fiber `0.997c`*, *550 km LEO Orbital Laser Mesh*), sever subsea cables with **✂ Sever Cable**, or `Shift+Click` any of 18 cloud regions to crown a new Coordinator Leader.
  3. Inspect the live 1+1D **Minkowski Spacetime Light-Cone** (`x` vs `ct`) as Clock Uncertainty (`±ε`) shifts, or click **✦ Auto-Optimize** to maximize Net Annual ROI.
  4. Complete 5 scored **★ Missions** and export infrastructure-as-code in **⇵ Terraform / SQL**.
- **Exports:** Multi-region Terraform HCL (`main.tf`), CockroachDB / Spanner multi-region survival DDL (`topology.sql`), lossless Topology JSON, and `1600×1000` vector SVG spacetime poster.

### 6. Cascade Reactor — Lucidchart-Style Google Cloud Live Architecture, Chaos Fault Injection & Multi-Lens Simulator
- **Open:** https://somaraviteja.github.io/gemini-neon-apps/cascade-reactor/
- **When to use it:** Design, import, stress-test, audit, and price **Google Cloud (GCP)** architectures live in real time — watch End Users pump animated HTTP/gRPC traffic across Global External LB, Cloud Armor, Cloud CDN, Cloud Run, GKE, Compute Engine, Memorystore, Pub/Sub, Dataflow, BigQuery, Vertex AI / Cloud TPU, and Cloud SQL / AlloyDB / Cloud Spanner across 6 live diagnostic lenses (`RPS`, `Latency`, `Data`, `Security`, `AI`, `$/mo`).
- **Quickstart:**
  1. Click **? Guide** in the top bar anytime for an interactive **10-step guided walkthrough with directional pointers** (`← Previous` / `Next →`), or start directly from any of 10 GCP reference blueprints, click **+ Blank** to build from scratch, or click **📷 Import** (`Ctrl/Cmd+V`) to upload/paste a Lucidchart PNG/JPEG/WebP screenshot, Vector PDF, or SVG diagram.
  2. Drag any of the **38 Google Cloud icons** across 8 categories onto the 2D Lucidchart canvas (or toggle **2.5D** for Cloudcraft isometric depth), or switch the left sidebar to **⚡ Chaos (24)** to inject or drag GCP-SKU-aware faults (*Database Crash*, *Connection Pool Exhaustion*, *Network Partition*, *Cache Stampede*, *Payload Bloat*, *Spot VM Preemption*, *Vertex AI `429` & Token Bomb*, *Cloud KMS Key Revoked*) onto specific nodes and wires!
  3. Switch bottom canvas lenses across **`RPS` | `Latency` | `Data` | `Security` | `AI` | `$/mo`** to inspect wire `MB/s`, 30-day storage `TB/mo`, BigQuery slots & Dataflow consumer lag RPO; audit *General / GDPR_EU / PCI_DSS / HIPAA* compliance, IAM lateral blast radius & click **🛡 Harden Security**; or compare Vertex AI *Pay-Per-Token* vs *Provisioned GSU* vs *Self-Hosted TPU/GPU* break-even TCO.
  4. Spike **Traffic Load Multiplier** up to `3.4×`, click **✦ Optimize** to apply real GCP mitigations under active chaos, complete 5 scored **Labs**, and export `hashicorp/google` Terraform HCL.
- **Exports:** `hashicorp/google` Terraform HCL (`main.tf`), zero-dependency TypeScript resilience middleware (`gcp-resilience.ts`), GCP FinOps & SRE Markdown report, lossless Architecture JSON, shareable `#arch=...` URLs, and `1600×1000` vector SVG diagram.

---

## Browser Requirements & Privacy

- **Supported Browsers:** Any modern desktop or mobile browser (Chrome, Edge, Firefox, Safari) with WebGL / WebGL2 enabled. Audio features use the built-in Web Audio API; click **Play / Clap / Listen / Sonar / Audio** to unlock browser audio playback.
- **100% Local & Private:** Every simulation runs completely client-side with zero telemetry, zero accounts, and zero external CDN requests. Any photo, audio file, microphone feed, Zemax `.zmx` file, GeoJSON map, Lucidchart PNG/PDF/SVG diagram, or `docker-compose.yml` you load stays strictly inside your browser.

---

## Running Locally or Offline

You don't need to install Node packages just to run the apps locally:

### Option A: Serve the full site locally
```bash
git clone https://github.com/somaraviteja/gemini-neon-apps.git
cd gemini-neon-apps
npm run serve
# or directly: python3 -m http.server 8080 --directory docs
```
Then open `http://localhost:8080/` in your browser.

### Option B: Open any app completely offline (single-file bundle)
Every app is also pre-compiled into a self-contained single HTML file under `apps/<app-name>/dist/index.html` that you can open directly from disk without a server.

---

## Repository Structure

```text
gemini-neon-apps/
├── README.md                    # Documentation, live URLs & quickstart guides
├── package.json                 # Root convenience scripts (serve, sync, verify, test)
├── .gitignore                   # Standard ignore rules
├── apps/                        # Original source code & tests for all 8 engines
│   ├── photonic-bench/          # Optics engine 1 — TypeScript + Vite (70/70 Vitest tests)
│   ├── lumen-forge/             # Optics engine 2 — ES Modules + WebGL2 (62/62 Node tests)
│   ├── resonance-architect/     # Acoustics engine 1 — TypeScript + Three.js + Vite (58/58 Vitest tests)
│   ├── sonic-glass/             # Acoustics engine 2 — ES Modules + WebGL2 (64/64 Node tests)
│   ├── strata-4d/               # Deep-time geology — TypeScript + Three.js + Vite (40/40 Vitest tests)
│   ├── aerothermal-twin/        # Urban microclimate — ES Modules + WebGL2 (49/49 Node tests)
│   ├── lightcone-cloud/         # Relativistic subsea fiber & consensus spacetime (20/20 Node tests)
│   └── cascade-reactor/         # Lucidchart GCP live architecture, Chaos, Vision I/O & Multi-Lens physics (80/80 Node tests)
├── docs/                        # Published GitHub Pages website (branch: main, path: /docs)
│   ├── index.html               # Main landing page with previews & guides
│   ├── assets/                  # Landing page CSS, JS & WebP previews
│   ├── optics-studio/           # Unified Optics Studio (Photonic Bench + LumenForge)
│   ├── acoustics-studio/        # Unified Acoustics Studio (Resonance Architect + Sonic Glass)
│   ├── strata-4d/               # Strata 4D standalone subpage (with Home button)
│   ├── aerothermal-twin/        # AeroThermal Twin standalone subpage (with Home button)
│   ├── lightcone-cloud/         # LightCone Cloud standalone subpage (with Home button)
│   ├── cascade-reactor/         # Cascade Reactor standalone subpage (with Home button)
│   └── showcase/                # All-in-one 6-studio tabbed switcher
├── scripts/                     # Build, sync & verification tooling
│   ├── sync-pages.sh            # Syncs apps/*/dist/index.html -> docs/ (+ Home buttons)
│   ├── inject-home-button.mjs   # Native zero-overflow Home button injector
│   └── verify-all.sh            # Runs tests and builds for the Vite apps
└── tools/                       # Internal orchestration tooling & engineering logs
    ├── studios-orchestrator/    # Local fleet verification & visual QA tooling
    └── notes/                   # Historical milestone & automation notes
```

---

## Development, Testing & Rebuilding

Requires **Node.js 22+**.

### Run tests & rebuild Vite/TypeScript apps (`photonic-bench`, `resonance-architect`, `strata-4d`)
```bash
cd apps/photonic-bench   # or resonance-architect / strata-4d
npm install
npm test
npm run build
```

### Run tests & rebuild zero-dependency Node apps (`sonic-glass`, `lumen-forge`, `aerothermal-twin`, `lightcone-cloud`, `cascade-reactor`)
```bash
npm run test:node
npm run build:node
```

### Sync rebuilt bundles to the public website (`docs/`)
After rebuilding any app, sync its `dist/index.html` into `docs/` (and re-inject the Home buttons on standalone studios):
```bash
npm run sync
```

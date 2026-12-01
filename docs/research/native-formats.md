# Native formats: what can be read, and the best export path from each program

Research note, 2026-12-01. **Nothing here is decided.** The project decided
(`ROADMAP.md`, *Pending Fable decisions* ▸ *Native formats*; `SPEC.md` §5) that
proprietary native formats are not read, and that this is revisited only if a
public specification or an MIT/Apache library appears. This note checks that,
format by format, and collects the export options that make a model arrive
"as in a native viewer": separate parts, names, hierarchy, materials and
colours, vertex colours, units and, for CAD, one selectable range per face.
Every choice that needs the session lead is marked **◆**.

## 0 · Ground rules this note respects

- **Clean room** (`README.md`, `CLAUDE.md` rule 1): only public
  specifications, open source under a compatible licence and black-box
  observation (saving files from a program we own and looking at what comes
  out). No analysis of proprietary binaries or of undocumented proprietary
  file formats. Where this note says "undocumented", reading the format would
  mean reverse engineering it, which is out.
- **Licences** (`ARCHITECTURE.md` §1, `CLAUDE.md` rule 8): interface
  dependencies only MIT/Apache/BSD/ISC/CC0; no GPL/AGPL/non-commercial; the
  single LGPL exception is `occt-import-js` for STEP/IGES. The engine has no
  dependencies at all. GPL *code* (e.g. Blender's) can neither be copied nor
  used as a dependency; reading it to derive an implementation is a grey zone
  this note flags rather than settles (◆ B2).
- **What the app reads today** (`src/io/import.ts`): glTF/GLB, OBJ (+MTL),
  STL, FBX, 3DM (rhino3dm 8.35 + three's `3DMLoader`), 3MF, PLY, DAE,
  USD/USDA/USDC/USDZ, STEP/IGES (`occt-import-js` 0.0.23, each CAD face kept
  as a triangle range, assembly tree as groups, colours as instances).

### Two findings that cut across every program

1. **Vertex colours are not used by the model yet.** `src/io/ply.ts` and the
   `import.msg.vertexColors` note (vertex colours "are not used yet") show
   that a colour attribute is detected, reported and dropped. So for Nomad, ZBrush, Blender colour attributes,
   scans and 3D-print PLYs, **no export option helps until the data model
   carries a per-vertex colour** (and the engine shades with it). That is an
   architecture change (store, project file, `rt` scene format, engine
   texture/attribute path) — **◆ V1** below. It is the single biggest gap
   for "as in a native viewer" on sculpting/DCC sources.
2. **The glTF reader has no Draco/meshopt/KTX2 decoders.** `src/io/gltf.ts`
   uses `GLTFLoader` without `setDRACOLoader`/`setMeshoptDecoder`;
   `gltf-materials.ts` drops WebP and KTX2 images. So every recommendation
   below says **compression off, PNG/JPEG images**. Adding the decoders is a
   cheap option (three ships `DRACOLoader` + `libs/draco`, Apache-2.0, and
   `meshopt_decoder`, MIT) — **◆ G1**.

---

## 1 · SolidWorks (`.sldprt`, `.sldasm`, `.slddrw`)

**Public spec:** no. `.sldprt`/`.sldasm` are proprietary containers; the
geometry inside is a Parasolid B-rep plus display/preview data. Reading the
container (or the "preview mesh" that eDrawings/thumbnails use) would mean
reverse engineering it — forbidden. Dassault's own readers (SOLIDWORKS
Document Manager API, eDrawings API) are proprietary, Windows-only, licence
keyed, and Document Manager exposes properties/previews, not geometry
(unverified for the 2026 release). `.slddrw` is a 2D drawing: out of scope.

**Permissive reader:** none known. **Verdict:** unchanged — not readable.

Even the Parasolid part does not help: SolidWorks does not store a plain
`.x_t` that a public XT reader could pick up without unpacking the
proprietary container first.

**Recommended export paths** (in order):

1. **STEP AP214** — *File ▸ Save As ▸ STEP AP214 (\*.step)*, **Options…**:
   - *Output as*: **AP214** (not AP203: "The STEP AP203 standard does not
     have any color implementation"; AP214 "supports import and export of
     body, face, and curve colors" —
     [SOLIDWORKS help, STEP files](https://help.solidworks.com/2024/english/SolidWorks/Sldworks/c_Step_Files.htm)).
   - **Export face/edge properties: on** — it "exports face and edge
     properties" (face colours/appearances live here); clearing it only
     speeds up the export
     ([STEP export options](https://help.solidworks.com/2026/English/SolidWorks/Sldworks/HIDD_EXPORT_OPTIONS_STEP.htm)).
   - **Split periodic faces: off** for Repackshot. It "splits periodic faces,
     such as cylindrical faces, into two" (same page). With it on, a cylinder
     becomes two CAD faces, so *Faces* selection would pick half a cylinder.
     OCCT tessellates unsplit periodic faces correctly. (Turn it on only if a
     specific model tessellates badly.)
   - *Export 3D curve features* and *Export sketch entities*: **off** (wires
     are not rendered).
   - Assemblies: keep the default **single file**. *Export assembly
     components as separate STEP files* writes one file per part referenced
     by a top-level file (same page) — the importer would need all files
     dropped together and external-reference resolution, which it does not
     do (unverified whether `occt-import-js` resolves external references;
     treat as no).
   - Units: STEP carries SI units with prefix; the importer already detects
     them (`src/io/step.ts`).
   - Result in Repackshot: assembly tree → groups with names, each body →
     part, each B-rep face → a triangle range, body and face colours →
     colour instances.
2. **STEP AP242** — via *Publish to STEP242* (MBD) or *Save As* in recent
   releases ([Publish to STEP242](https://help.solidworks.com/2025/english/SolidWorks/sldworks/r_publish_step242.htm));
   it has the same *split periodic faces* option. AP242 is a superset of
   AP214 for geometry/colour/assembly; it adds PMI that we do not use. OCCT
   reads AP242 geometry and styles. Use it if AP214 is unavailable; no
   reason to prefer it for rendering. (Whether SolidWorks writes face colours
   identically under AP242: unverified.)
3. **glTF/GLB "Extended Reality"** — *Save As ▸ Extended Reality (\*.GLB)*;
   in 2025 the options sit in *System Options ▸ Export ▸ GLTF/GLB*
   ([SOLIDWORKS 2025 help](https://help.solidworks.com/2025/English/SolidWorks/sldworks/t_export_using_extended_reality.htm)).
   It carries "geometry, appearances, textures … configurations, display
   states, exploded views" ([2019 help](https://help.solidworks.com/2019/English/WhatsNew/t_export_using_extended_reality.htm)).
   Best for **appearances** (textured, PBR-ish), worst for CAD faces (already
   tessellated, no face identity). **Draco: off** (since 2024 the exporter
   supports Draco —
   [2024 What's new](https://help.solidworks.com/2024/English/WhatsNew/c_wn2024_export_exporting_extended_reality.htm) —
   and Repackshot cannot decode it, ◆ G1).
4. **IGES** — only as a fallback: IGES has entity colours but no reliable
   assembly structure and weaker solids. Prefer STEP.
5. **Parasolid `.x_t`** — not readable by Repackshot (see §6).

**Which keeps colours and structure best:** STEP AP214 with *face/edge
properties* on and *split periodic faces* off keeps the assembly tree, names,
body and face colours and per-face identity. GLB XR keeps the real
appearances but not faces. A useful pairing (◆ C3): import the STEP for
geometry and face identity, and the GLB only as a material reference.

---

## 2 · Rhino (`.3dm`) — already read; the gaps

**Public spec / library:** yes. openNURBS is MIT; **rhino3dm** (npm, MIT)
is openNURBS + RhinoCommon-style bindings in wasm. Installed: `8.35.0`
(npm `latest`, 2026-09-15). npm `next` is **`9.2.0-beta.2`** (2026-11-23),
a breaking API rewrite ("Most 8.x scripts need changes" — package README).

Checked against `node_modules/rhino3dm/rhino3dm.d.ts` (8.35), a runtime probe
in Node of 8.35, and the 9.2.0-beta.2 typings:

| Capability | 8.35 | 9.2 beta | Notes |
| --- | --- | --- | --- |
| Mesh a B-rep / Extrusion in the browser | **No** | **No** | `Mesh` statics in 8.35 are only `createFromSubDControlNet`, `createFromThreejsJSON` (runtime probe). 9.2 adds `MeshingParameters` as a *class* and `createFromSurfaceControlNet`, but no `createFromBrep`. openNURBS has no B-rep mesher; McNeel's answer is Rhino.Compute ([forum](https://discourse.mcneel.com/t/meshing-out-rhino-files-for-rhino3dm-js/208113), [forum](https://discourse.mcneel.com/t/three-js-3dm-loader-fails-to-load-breps/158877)). |
| Read cached render meshes per B-rep face | **Yes** (`BrepFace.getMesh(MeshType.Any)`) | Yes | three's `3DMLoader` appends all faces into one mesh — the per-face boundary is thrown away *by the loader*, not by the file. |
| Extrusion cached mesh | Yes (`Extrusion.getMesh`) | Yes | Same "save with meshes" requirement. `Extrusion.toBrep()` exists to reach faces. |
| SubD → mesh | Yes, approximate | Yes (+ `…WithTextureCoordinates`) | `3DMLoader` calls `subd.subdivide(level)` then `createFromSubDControlNet` — Catmull–Clark control net after N levels, not the exact limit surface. Works without cached meshes. |
| Block instances | Yes | Yes (`InstanceDefinitionGeometry`, `InstanceReferenceGeometry`) | `3DMLoader` handles `InstanceReference` with its `xform`. |
| Layers, object colour source, names | Yes | Yes | Already used (`src/io/rhino.ts`). |
| Per-face colour (Rhino 8 `BrepFace.PerFaceColor`) | **No** binding (probe: `perFaceColor` undefined) | **Yes**: `BrepFace.perFaceColor`, `BrepFaceList.hasPerFaceColors` | RhinoCommon has it since 8.18 ([API](https://developer.rhino3d.com/api/rhinocommon/rhino.geometry.collections.brepfacelist/hasperfacecolors)). |
| Per-face render materials | Partial (`materialChannelIndex` exists in the wasm; not in 8.35 typings) | unverified | openNURBS guide: [Reading per-face render materials](https://developer.rhino3d.com/guides/opennurbs/reading-per-face-render-materials/). |
| PBR material | Yes: `Material.physicallyBased()` → base colour, metallic, roughness, clearcoat, sheen, opacity, IOR, emission… | Yes | `File3dm.renderContent`/`rdkXml` hold Rhino 8 render materials. |
| Units | Yes (`settings.modelUnitSystem`) | Yes | Already detected. |

**So, for B-reps without a render mesh, the only browser-local options are:**

- (a) keep warning and ask the user to save with meshes (today);
- (b) **write our own NURBS/trim tessellator** (in `io/` as TS, or in a
  separate Rust→wasm module that is not `engine/`): evaluate
  `NurbsSurface` from rhino3dm (control points, knots, weights are exposed),
  tessellate in the UV domain against the trim loops (`BrepLoop`/`BrepTrim`
  2D curves). This is a real CAD-kernel subsystem (trimmed NURBS, seams,
  watertight edges): large effort, high risk — ◆ R3;
- (c) Rhino.Compute — needs a Rhino licence and a server; not browser-local,
  and incompatible with a free offline tool (not recommended).

**Cheap wins inside the current licence (◆ R1, R2):**

- **Keep each B-rep face as a triangle range**: replace `3DMLoader`'s
  Brep branch with our own conversion that calls `BrepFace.getMesh` per face
  and records the range — exactly what `occt-convert.ts` does for STEP. Then
  *Faces* selection works on 3DM like on STEP. Small effort, low risk.
- **Upgrade to rhino3dm 9.2** when it leaves beta to read per-face colours.
  Medium effort (API rewrite; `3DMLoader` in three 0.186 targets the 8.x API,
  so we would own the conversion), medium risk (beta).

**Recommended export from Rhino:**

1. **`.3dm` directly** (best), saved so render meshes exist:
   - switch a viewport to *Shaded* or *Rendered* once (Rhino builds render
     meshes then), with *Document Properties ▸ Mesh* at *Smooth & slower* or
     *Custom* for product renders;
   - *File ▸ Save As* with **Save small unchecked** (Save small strips render
     meshes) and *Save textures* on;
   - *Document Properties ▸ Units* set correctly (read by the importer);
   - layers, block instances, object names, Rhino 8 PBR materials and (with
     9.2) per-face colours come through.
2. **STEP AP214** (*File ▸ Export ▸ STEP*, scheme *AP214AutomotiveDesign*)
   when the file has B-reps without meshes: OCCT tessellates them and keeps
   faces. Older reports say Rhino's STEP writes only object colour, not
   per-face colour ([forum](https://discourse.mcneel.com/t/toolmaker-wish-polysurface-with-different-surfaces-colors/15950); may be outdated).
3. glTF/OBJ/FBX — tessellated, no face identity. Use only for SubD-heavy
   files if the control-net approximation is not good enough.

---

## 3 · Blender (`.blend`)

**Public spec:** partial but real. A `.blend` is **self-describing**: a
header, a sequence of blocks, and a `DNA1` block (SDNA) that lists every
struct, field name and type in that file
([The Mystery of the Blend, J. Bakker](https://projects.blender.org/archive/blender-archive/src/branch/main/doc/blender_file_format);
flagged by Blender developers as out of date —
[T49781](https://developer.blender.org/T49781)). A formal **CC0** Kaitai
description exists ([formats.kaitai.io/blender_blend](https://formats.kaitai.io/blender_blend)).
What SDNA does *not* give is the **semantics** (which fields form a mesh,
how attributes are named, what is evaluated).

**Caveats a reader must handle:**

- **Compression**: gzip before 3.0, **zstd since 3.0** (default when
  "Compress" is on). zstd decoding in the browser: three ships
  `libs/zstddec.module.js` (MIT); `fzstd` (MIT) is another option.
- **Blender 5.0 header change**: new 17-byte header `BLENDER17-01v0500`, and
  every block uses a larger block header (`LargeBHead8`) so blocks can exceed
  2 GB; older parsers break
  ([5.0 core release notes](https://developer.blender.org/docs/release_notes/5.0/core/)).
- **Mesh storage changed repeatedly**: 3.x–4.x moved face-corner data from
  `MLoop` structs to generic attributes (`corner_verts`, `corner_edges`,
  `CustomData` per domain;
  [#104424](https://projects.blender.org/blender/blender/pulls/104424),
  [#95965](https://developer.blender.org/T95965)); colour attributes can be
  per-point or per-corner, byte or float. A reader must support several
  layouts by version.
- **Modifiers and Geometry Nodes are not applied in the file**: the file
  stores the *base* mesh and the modifier stack. A Subdivision Surface,
  Mirror, Array, Bevel, Solidify or any Geometry Nodes tree would be missing
  or wrong. Reproducing modifiers = reimplementing Blender. This alone makes
  "as in a native viewer" impossible for typical files.
- **Materials are node trees** (Principled BSDF and arbitrary nodes); only a
  Principled-only subset maps cleanly. Images may be packed or external.
- **Linked libraries**, instancing (collections, particles), curves/text
  objects (need evaluation), shape keys.
- **GPL**: Blender's source is GPL; no code can be copied or ported. Deriving
  semantics only from SDNA, the public Python API docs and black-box
  observation of files we save is clean; reading `DNA_mesh_types.h` etc. to
  learn layouts is a grey zone (◆ B2).

**Permissive readers:**

| Reader | Licence | State | Browser | Notes |
| --- | --- | --- | --- | --- |
| [`@threepipe/plugin-blend-importer`](https://github.com/repalash/threepipe/tree/master/plugins/blend-importer) 0.3.1 | Apache-2.0 | Updated 2026-10 | Yes (JS) | "Basic importer"; fork of `acweathersby/js.blend` (upstream licence unverified); gzip + zstd; exposes raw DNA structs (Mesh, Material); conversion completeness, 5.0 header and 4.x attributes unverified. |
| [`blend`](https://github.com/lukebitts/blend) 0.9.0 (Rust crate) | MIT | Released 2026-07 | Via wasm, in `io/` only (never `engine/`) | Parser + runtime over SDNA; "does not support compressed .blend files"; README tested 2.72–2.80; no mesh extraction shown. |
| `blend-rs` 0.3.0 | Apache-2.0 | Last release 2022 | Via wasm | Stale. |
| Kaitai `blender_blend` | CC0 | Spec | Generated JS parser | Container level only. |

**Verdict:** a container-level reader is feasible and licence-clean; a reader
that reproduces what Blender shows is not (modifiers, nodes). Realistic
scope for an own reader: objects, hierarchy, names, *base* meshes, UVs,
colour attributes, Principled base values — with a loud warning when an
object has modifiers. Medium-large effort, ongoing maintenance per Blender
release (◆ B1).

**Recommended export: glTF 2.0** (*File ▸ Export ▸ glTF 2.0*; labels from
the [Blender 5.3 manual](https://docs.blender.org/manual/en/latest/addons/scene_gltf2.html)):

- *Format*: **glTF Binary (.glb)**.
- *Include*: *Selected Objects* / *Visible Objects* as wanted; *Custom
  Properties* optional; Cameras and *Punctual Lights* off unless wanted.
- *Transform*: **+Y Up on** (glTF convention; the importer converts).
- *Data ▸ Scene Graph*: leave **Flatten Object Hierarchy off** (keeps
  parents); optionally **Full Collection Hierarchy on** ("export collections
  as empty, keeping full hierarchy") to see collections as groups;
  *GPU Instances* off (EXT_mesh_gpu_instancing, unverified in our reader).
- *Data ▸ Mesh*: **Apply Modifiers on** (exports the evaluated mesh — the
  only way modifiers arrive), **UVs on**, **Normals on** (keeps smooth/sharp
  shading as authored), Tangents optional, Loose Edges/Points off.
- *Data ▸ Mesh ▸ Vertex Color*: since 4.1, colours export only "when used
  in material node tree" by default
  ([#123925](https://projects.blender.org/blender/blender/issues/123925)).
  Set **Use Vertex Color: Active** (or *Name*) to export the paint even if
  not wired; **Export all vertex colors** for extra sets (COLOR_1…).
  Useful only once ◆ V1 lands.
- *Data ▸ Material*: **Materials: Export**; *Images*: **Automatic/PNG/JPEG,
  not WebP**; *Create Compressed Images* off.
- *Compression*: **Draco off, Meshopt off** (◆ G1).
- Units: glTF is metres; keep *Scene ▸ Unit Scale* 1.0 (or apply scale).
- Materials that are not Principled BSDF are not exported faithfully; this
  is a Blender exporter limit, not ours.

Alternative: **USD** (*File ▸ Export ▸ Universal Scene Description*) keeps
hierarchy and Principled materials too; the glTF path is better tested in
Repackshot.

---

## 4 · Nomad Sculpt (`.nomad`, imports `.nom`)

**Public spec:** no. The manual describes NOMAD only at usage level ("other
software won't load it") ([manual, Files](https://nomadsculpt.com/manual/files)).
**Permissive reader:** none. Verdict: not readable.

**Exports** (same page): NOMAD, glTF/GLB, OBJ, USD, PLY, STL, FBX.

| Keeps | GLB | OBJ | USD | PLY | STL | FBX |
| --- | --- | --- | --- | --- | --- | --- |
| Vertex colours | yes | yes | yes | yes | yes | yes |
| Vertex PBR (roughness/metalness paint) | Nomad layout ("Other ⚠") | no | yes | yes | no | no |
| Objects / hierarchy | yes / yes | yes / no | yes / yes | no | no | yes / yes |
| Layers | morph targets | no | yes | no | no | yes |
| Textures | yes | yes | yes | no | no | yes |

How the painted PBR arrives: roughness, metalness and masking are a
**second colour attribute** packed R = roughness, G = metalness, B = mask
(Blender sees it as "Col.001", i.e. glTF `COLOR_1`)
([manual](https://nomadsculpt.com/manual/files); the developer has said the
packing changed after 1.3 —
[forum](https://forum.nomadsculpt.com/t/metallic-effects-not-being-exported-with-gitf-2-0-format/5207)).

**Recommended export: GLB**, *Include: Visible*; **one file** (not *One file
per object*); vertex colours on; **PBR paint on**; **Export layers off** (bakes
layers onto the base mesh instead of morph targets —
[forum](https://forum.nomadsculpt.com/t/export-material-please/1919)); Face
Group off unless used for part splitting; Normals on; *Join copies* off to
keep repeater copies as objects. Units: Nomad has no real-world unit; set
the unit on the import sheet.

Repackshot then needs ◆ V1 (vertex colour as base colour) and, to honour
the painted roughness/metalness, ◆ V2 (reading `COLOR_1` with Nomad's
packing as per-vertex roughness/metal). Today the colours are dropped.

---

## 5 · SketchUp (`.skp`)

**Public spec:** no ("undisclosed internal file format structure" —
[VAI SKP report](https://zenodo.org/records/3718996/files/VAI_SKP_report_2-0.pdf)).
**Reader:** Trimble's **SketchUp C SDK** — free after developer
registration, proprietary, governed by the Trimble API Terms, native
Windows/macOS binaries ([forum discussion](https://forums.sketchup.com/t/is-the-sketchup-sdk-free-to-use-for-me/220079); exact terms unverified). Not permissive, no wasm build →
not usable. Verdict: not readable.

**Recommended export:** **glTF/GLB** (*File ▸ Export ▸ 3D Model ▸ glTF*),
or **USD**. Since 2025 both carry PBR materials
([release notes 2025.0](https://help.sketchup.com/release-notes/sketchup-desktop-20250),
[working with glTF](https://help.sketchup.com/sketchup/working-gltf-files));
the FBX/3DS exporters reportedly do not. Components and groups become nodes
with names (verify per release). SketchUp models are in inches internally;
glTF writes metres. Also available and already readable: **DAE** (Collada)
and **KMZ** (zipped Collada — see §8). Faces of a SketchUp model are
polygons, so no CAD face identity exists anyway.

---

## 6 · CAD: Fusion, Onshape, Inventor, Creo, CATIA, NX, Solid Edge, Parasolid, JT, ACIS

None of the native part/assembly formats has a public specification, and no
permissive reader exists. The neutral B-rep formats that *are* documented
(Parasolid XT, ACIS SAT, JT) all still need a **B-rep tessellator** that the
project does not have outside OCCT (which open-source OCCT only provides for
STEP/IGES/BREP; its XT/JT/SAT readers are commercial components).

| Program | Native | Public spec | Best export to Repackshot | Options that matter |
| --- | --- | --- | --- | --- |
| **Fusion** | `.f3d` (cloud; `.f3d` is a proprietary archive) | No | **STEP** (*File ▸ Export ▸ STEP*); OBJ/3MF/FBX/USDZ for meshes | STEP export keeps component tree and body names; appearance colours in STEP are reported inconsistent ([PTC thread](https://community.ptc.com/ptc-user-community-networking-143/creo-11-step-ap214-import-resets-appearance-to-grey-at-assembly-level-173567)). Mesh exports: *Refinement: High*, *One file* vs *one file per body* ([Autodesk help](https://help.autodesk.com/cloudhelp/ENU/Fusion-Designs/files/ASM-EXPORT-DESIGN.htm)). Exact 2026 option list unverified. |
| **Onshape** | cloud only | No (public REST API for translations) | **STEP** (or *STEP AP242*) from the Assembly tab; **GLTF** for appearances | *Use custom units* (otherwise "the STEP file defaults to unitless") ([help](https://cad.onshape.com/help/Content/exporting-files.htm)); users report colours lost in STEP/Parasolid assembly exports ([forum](https://forum.onshape.com/discussion/13835/export-to-parasolid-or-step-does-not-keep-colors)) — check, and use GLTF if colours matter. |
| **Inventor** | `.ipt`, `.iam` | No | **STEP AP214** (*Application Protocol: 214 – Automotive Design*) | AP214 for colours; keep assembly in one file. Appearance export in STEP reported unreliable ([forum](https://forums.autodesk.com/t5/inventor-forum/step-export-with-appearences/m-p/9802567)). |
| **Creo** | `.prt`, `.asm` | No | **STEP AP214/AP242** via export profile | Export profile options decide colours/layers ([PTC help](https://support.ptc.com/help/creo/creo_pma/usascii/data_exchange/interface/step_export_profile_and_config_options.html)); single file. |
| **CATIA V5** | `.CATPart`, `.CATProduct` | No | **STEP AP214/AP242** | *Tools ▸ Options ▸ General ▸ Compatibility ▸ STEP*: AP214, assembly structure in one file (unverified label names). |
| **Siemens NX** | `.prt` (Parasolid-based) | No | **STEP AP242** | Single file; colours via AP214/242 styles. |
| **Solid Edge** | `.par`, `.psm`, `.asm` | No | **STEP AP214** | Single file. |
| **Parasolid** | `.x_t` (text), `.x_b` (binary) | **Yes**: XT Format Reference (Siemens calls the format "openly available"; only a 2006 edition located, via a third-party mirror cited by [Wikipedia](https://en.wikipedia.org/wiki/Parasolid)) | STEP from the source program | Own reader would need: XT schema parsing (documented) **plus** a full B-rep tessellator for analytic + NURBS surfaces with trims. Large, high risk (◆ P1). |
| **JT** | `.jt` (ISO 14306) | **Yes**: ISO 14306 (paid); Siemens JT Reference v10/10.5 freely viewable ([LoC](https://loc.gov/preservation/digital/formats/fdd/fdd000562.shtml), [v10 PDF](https://www.plm.automation.siemens.com/en_us/Images/JT-v10-file-format-reference-rev-B_tcm1023-233786.pdf)) | STEP | JT usually **contains tessellated LODs**, so a mesh-only reader needs no B-rep kernel — but the codecs (LZMA, integer CODECs, quantisation) are complex; Siemens patents are licensed royalty-free (terms truncated in sources, unverified). JT Open Toolkit is commercial ([Siemens](https://plm.sw.siemens.com/en-US/plm-components/jt/jt-open-toolkit)). No permissive reader found. Medium-large (◆ J1). |
| **ACIS** | `.sat`, `.sab` | Old SAT save-format docs existed publicly (version-limited; current status unverified) | STEP | Same tessellator problem as Parasolid. |

**Generic CAD rule** (already in `SPEC.md` §5): STEP AP214 single file, face
colours on, periodic faces unsplit where the option exists, units declared.
AP242 is equivalent for us.

---

## 7 · DCC and others

| Program | Native | Spec / reader | Recommended export | Options |
| --- | --- | --- | --- | --- |
| **3ds Max** | `.max` | No spec (OLE compound container, contents undocumented); no reader | **FBX** or **glTF** (native glTF exporter in recent versions, unverified version) or USD (USD for 3ds Max plugin) | FBX: *Embed Media* on, *Units: automatic*, *Smoothing Groups* on, *Triangulate* off, *Preserve edge orientation* n/a. Max materials (Physical) map partially. |
| **Maya** | `.ma` (ASCII), `.mb` (binary IFF) | `.ma` structure is documented: MEL subset (`createNode`, `setAttr`, `connectAttr`…) ([Autodesk help](https://download.autodesk.com/us/maya/2011help/files/Maya_ASCII_file_format_Overview_of_Maya_ASCII_file_format.htm)); `.mb` undocumented | **FBX** or **USD** (Maya USD plugin, Apache-2.0) or glTF | Reading `.ma` is legal but **not useful**: a shape with construction history stores no vertices — they are computed by Maya nodes (`polyCube`, `polySmooth`…). Only history-free meshes (`setAttr ".vt"`, `".fc"`) are readable. FBX: *Smoothing Groups* on, *Embed Media* on, *Convert units: automatic*; delete history before export. |
| **Cinema 4D** | `.c4d` | No spec; Maxon **Cineware SDK** is proprietary ("all rights reserved", EULA-governed — [Maxon forum](https://developers.maxon.net/forum/post/6817)) | **glTF** or **FBX** or USD | Make editable / *Current State to Object* for generators; FBX *Textures and Materials* on, *Embed Textures* on. |
| **ZBrush** | `.ztl`, `.zpr` | No | **OBJ** with polygroups (*Tool ▸ Export*, **Grp** on, **Mrg** for UVs, **Qud** to keep quads; label names unverified) or **FBX** (*FBX ExportImport* plugin) | Polypaint in OBJ is a non-standard `#MRGB` comment block (hex per vertex) ([forum](https://polycount.com/discussion/comment/1786694)); FBX polypaint export reported broken in some versions ([ZBC](https://www.zbrushcentral.com/t/exporting-fbx-with-polypaint-colordata-no-longer-working-in-latest-update-zbrush-2021-1-2/384694)). Cheap win: parse `#MRGB` in `src/io/obj.ts` (de-facto format, observable) — after ◆ V1. Units: ZBrush is unitless; set on the sheet. |
| **Modo** | `.lxo` | No | glTF / FBX / USD | Foundry reportedly ended Modo development (unverified); exports remain. |
| **Houdini** | `.hip` (scene), `.geo`/`.bgeo` (geometry) | `.hip`: no. `.geo` ASCII documented ([SideFX](https://www.sidefx.com/docs/houdini/io/formats/geo.html)); `.bgeo` is a binary JSON form, partially documented, layout via HDK headers (unverified) | **USD** (Solaris) or glTF ROP; Alembic | USD keeps hierarchy, primvars (`Cd` → displayColor). |
| **KeyShot** | `.bip`, `.ksp` | No; and **explicitly out of bounds** for this project's clean room | KeyShot (Studio) *File ▸ Export*: **FBX** (keeps colour materials with textures, UVs, cameras), **glTF/GLB** and **USD** (bake materials/textures), OBJ (geometry + diffuse colour only) ([KeyShot 2025 manual](https://manuals.keyshot.com/kss2025/manual/export-formats.html)) | FBX for parts/hierarchy; glTF for baked look. |
| **Substance 3D Painter** | `.spp` | No | Mesh comes from the source DCC; textures via *Export Textures* with a **glTF PBR Metal Roughness** preset (PNG) | Keep the source mesh's glTF/FBX and apply maps; `.sbsar` (Designer) needs Adobe's proprietary engine — not readable. |
| **Marvelous Designer** | `.zprj`, `.zpac` | No | **FBX** or **OBJ** (multiple objects, *Thick* on for render, *Unified UV*), Alembic for animation, USD in recent versions (unverified) | Export *Multiple Objects*, *Thick*, *Weld* on, *Unified UV* on, scale in mm/cm matched to the sheet. |

---

## 8 · Open formats not read yet (cheap wins)

All three.js example loaders are MIT and ship in `three` 0.186.1 (installed;
0.187.0 is out).

| Format | Loader | Extra deps | Value for product shots | Notes |
| --- | --- | --- | --- | --- |
| **VRML 2.0 / `.wrl`** | `VRMLLoader` | `libs/chevrotain` (Apache-2.0) | Medium: SolidWorks, SketchUp, ZBrush, CATIA and many CAD tools export VRML with colours per part | VRML97/2.0 only (loader checks "only 2.0 is supported"); no VRML 1.0. |
| **X3D** | none in three | — | Low–medium | [X_ITE](https://www.npmjs.com/package/x_ite) 16.9 (MIT) is a full X3D browser — heavy. An own XML reader for `Shape/IndexedFaceSet/Material` is small. |
| **AMF** | `AMFLoader` | `fflate` (MIT) | Low (3D-print; 3MF superseded it) | Objects + colours + materials. |
| **3DS** | `TDSLoader` | — | Medium (legacy, still exported by SketchUp, Max) | Objects, names, materials, textures; no hierarchy pivots. |
| **LWO** | `LWOLoader` | `lwo/IFFParser` | Low | LWO2/LWO3. |
| **KMZ** | `KMZLoader` | ColladaLoader + fflate | Medium for SketchUp/3D Warehouse | We already read DAE; KMZ is a zip around it. |
| **OFF** | none | — | Low (academic) | Trivial own reader. |
| **VOX** | `VOXLoader` | — | Low (MagicaVoxel) | Per-voxel colours → needs ◆ V1 or palette → materials. |
| **VTK/VTP** | `VTKLoader` | `fflate` | Low (scientific) | Point data colours. |
| **LDraw** | `LDrawLoader` | parts library | Low–medium (toy/brick renders) | Needs the LDraw parts library (CC BY 2.0 — check). |
| **Alembic `.abc`** | not in three; [`alembic-web`](https://www.npmjs.com/package/alembic-web) / `three-alembic` 0.4.0 (MIT, created 2026-11-01) | none | Medium for Houdini/Marvelous/Maya hand-offs | Brand new, single maintainer: high risk. Rust [`ogawa-rs`](https://docs.rs/crate/ogawa-rs/latest) (MIT/Apache) is partial. |
| **DXF meshes** | [`dxf-parser`](https://www.npmjs.com/package/dxf-parser) 1.1.2 (MIT, last release 2022) | — | Low | `3DFACE`, polyface meshes; `3DSOLID` is ACIS inside (not readable). |
| **IFC** | `web-ifc` 0.0.81 | **MPL-2.0** | Low for products | MPL is weak copyleft — not on the permissive list; ◆ if ever wanted. |

Not useful for this product: GCode, PCD/XYZ point clouds, MD2, BVH, PDB.

---

## 9 · Summary table

| Program | Native | Readable now? | Best path | Export options that matter |
| --- | --- | --- | --- | --- |
| SolidWorks | `.sldprt/.sldasm/.slddrw` | No (no spec) | STEP AP214 single file; GLB XR for appearances | AP214, face/edge properties **on**, split periodic faces **off**, curves/sketches off, one file; GLB: Draco off |
| Rhino | `.3dm` | **Yes** (meshes only) | `.3dm` with render meshes; STEP for un-meshed B-reps | Shaded/Rendered once, *Save small* off, mesh quality *Smooth*, units set |
| Blender | `.blend` | No (spec = SDNA, semantics undocumented; modifiers unevaluated) | GLB | +Y up, Apply Modifiers, Normals, UVs, Vertex Color *Active*, Materials Export, PNG/JPEG, no Draco/meshopt, no flatten |
| Nomad Sculpt | `.nomad` | No | GLB | One file, colours on, PBR paint on, layers off, Join copies off |
| SketchUp | `.skp` | No (proprietary SDK) | GLB or USD (2025+ PBR) | Components → nodes; DAE/KMZ fallback |
| Fusion | `.f3d` | No | STEP | Single file; check colours; meshes: High refinement |
| Onshape | cloud | No | STEP (custom units) / GLTF | Use custom units; GLTF if colours matter |
| Inventor | `.ipt/.iam` | No | STEP AP214 | AP214, single file |
| Creo | `.prt/.asm` | No | STEP AP214/242 | Export profile with colours |
| CATIA | `.CATPart/.CATProduct` | No | STEP AP214/242 | Assembly in one file |
| NX | `.prt` | No | STEP AP242 | Single file |
| Solid Edge | `.par/.asm` | No | STEP AP214 | Single file |
| Parasolid | `.x_t/.x_b` | No (spec yes; no tessellator) | STEP | — |
| JT | `.jt` | No (spec yes, complex codecs) | STEP | — |
| ACIS | `.sat` | No | STEP | — |
| 3ds Max | `.max` | No | FBX / glTF / USD | Embed media, smoothing groups |
| Maya | `.ma/.mb` | No (`.ma` documented but history-bound) | FBX / USD | Delete history, smoothing groups, embed media |
| Cinema 4D | `.c4d` | No (proprietary SDK) | glTF / FBX / USD | Make editable; embed textures |
| ZBrush | `.ztl/.zpr` | No | OBJ (Grp) / FBX | Polygroups; polypaint `#MRGB` |
| Modo | `.lxo` | No | glTF / FBX / USD | — |
| Houdini | `.hip`, `.bgeo` | No (`.geo` ASCII documented) | USD / glTF | Primvars, hierarchy |
| KeyShot | `.bip/.ksp` | No (out of bounds) | FBX; glTF/USD baked | — |
| Substance | `.spp/.sbsar` | No | Source mesh + PNG maps (glTF preset) | — |
| Marvelous Designer | `.zprj` | No | FBX / OBJ | Multiple objects, thick, unified UV |

**Bottom line on the decision being revisited:** as of 2026-12 **no new
public specification or MIT/Apache library** appeared for the proprietary
formats in the original list (`.bip`, `.ksp`, `.sldprt`, `.ma`/`.mb`, `.ztl`,
`.f3d`), nor for `.max`, `.c4d`, `.skp`, `.nomad`, `.lxo`, `.hip`. What has
changed: rhino3dm 9.2 (beta) exposes per-face colours; Blender has small
permissive readers (Apache/MIT) but none that evaluates modifiers; an MIT
Alembic reader appeared (very new). Documented-but-hard formats (Parasolid
XT, JT, ACIS, Maya ASCII, Houdini `.geo`) all hit a missing B-rep tessellator
or an evaluation engine.

---

## 10 · Options for the session lead (prioritised) ◆

Effort: S < 1 week, M 1–3 weeks, L > 3 weeks (one agent). Risk covers
licence, maintenance and "does it really look native".

1. **◆ V1 — Vertex colours in the model** (store → project file → engine
   shading as base-colour multiplier). Prerequisite for Nomad, ZBrush,
   Blender paint, PLY scans, VOX, Houdini `Cd`. **Effort M–L, risk medium**
   (touches store, `.repack`, `rt` scene format, engine; architecture —
   Fable). Highest user-visible value for sculpting sources.
2. **◆ R1 — Keep each 3DM B-rep face as a triangle range** (own conversion
   using `BrepFace.getMesh`, like `occt-convert.ts`). **Effort S, risk low.**
   Makes *Faces* selection work on Rhino files.
3. **◆ G1 — Draco + meshopt decoders for glTF** (three's `DRACOLoader`
   + `libs/draco`, Apache-2.0; `meshopt_decoder`, MIT), optionally KTX2/WebP
   images. **Effort S, risk low** (one more dependency line each in
   `ARCHITECTURE.md` §1). Removes the "turn compression off" caveat for
   SolidWorks XR, Blender, SketchUp.
4. **◆ O1 — Add VRML 2.0, 3DS, KMZ, AMF loaders** (three examples, MIT;
   chevrotain Apache-2.0). **Effort S, risk low.** OFF and an own minimal X3D
   reader: S each, low.
5. **◆ Z1 — ZBrush `#MRGB` polypaint in the OBJ reader** (after V1).
   **Effort S, risk low** (de-facto, observable format).
6. **◆ V2 — Nomad PBR paint** (`COLOR_1`: R roughness, G metalness) as
   per-vertex roughness/metal. **Effort M, risk medium** (Nomad changed the
   packing once; engine needs per-vertex material parameters).
7. **◆ R2 — Move to rhino3dm 9.2 when stable** for per-face colours and the
   newer API. **Effort M, risk medium** (breaking API; `3DMLoader` targets 8.x,
   so we would own the conversion).
8. **◆ C3 — Documented pairing "STEP for faces + GLB for appearances"** for
   SolidWorks/Onshape: either just docs in `SPEC.md` §5, or a feature that
   transfers materials from a GLB onto a STEP import by part name. **Effort
   S (docs) / M (feature), risk low/medium.**
9. **◆ B1 — Own `.blend` reader** (container, objects, hierarchy, base
   meshes, UVs, colour attributes, Principled base values; warn on
   modifiers), from SDNA + Kaitai CC0 spec + black-box files, or wrapping the
   Apache-2.0 threepipe importer after auditing its upstream licence.
   **Effort L, risk high** (layout changes every few releases, 5.0 header,
   modifiers make results differ from Blender; glTF export already works).
   **◆ B2** sub-decision: may agents read Blender's GPL headers to learn
   semantics, or only SDNA + Python API docs + observation?
10. **◆ A1 — Alembic via `alembic-web`/`three-alembic`** (MIT). **Effort S–M,
    risk high** (one month old, single maintainer). Revisit in 2027.
11. **◆ J1 — JT mesh-only reader** from the public Siemens reference (use
    the tessellated LODs, skip XT B-rep segments). **Effort L, risk high**
    (codecs; patent terms to confirm).
12. **◆ R3 / P1 — Own trimmed-NURBS tessellator** (would mesh un-meshed 3DM
    B-reps and is the base for any Parasolid/ACIS reader). **Effort L+,
    risk high.** Only if CAD fidelity becomes the product's bottleneck; STEP
    via OCCT covers the need today.
13. **Keep as is (no action):** `.sldprt/.sldasm`, `.f3d`, `.ipt/.iam`,
    `.prt/.asm`, `.CATPart`, `.max`, `.mb`, `.c4d`, `.skp`, `.ztl`, `.nomad`,
    `.lxo`, `.hip`, `.bip/.ksp`, `.spp/.sbsar`, `.zprj` — no public spec,
    no permissive reader; the export paths above stand. Optionally update the
    table in `SPEC.md` §5 with the export options gathered here.

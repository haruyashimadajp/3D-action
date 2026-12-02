"""TASK-001 Step 0.4/0.5 — assemble the Phase 0 4P-load rendering stress map (RND-001 §1.3, §3).

Editor-only Unreal Python (UE 5.8.4). Run headless:
  UE_SCRIPT_QUIT=1 UnrealEditor-Cmd <Game/ProjectGame.uproject> -ExecutePythonScript=<this file> -nullrhi -unattended

Creates (all synthetic, derived from UE Engine content — logged in Asset_License_Ledger.md):
  /Game/Bench/Materials  M_Bench_Surface (+ MI_Env_WetConcrete / MI_Env_WetAsphalt / MI_Env_Puddle / MI_Prop_PaintedMetal),
                         M_Bench_FoliageMasked (two-sided masked cards), M_Bench_FresnelCone (additive fake volumetric cone)
  /Game/Bench/Meshes     SM_Arch_HeroBlock / SM_Arch_HeroColumn (Nanite: "selective Nanite hero architecture"),
                         SM_Env_Ground / SM_Prop_Container / SM_Prop_Barrier / SM_Prop_Pole (traditional, box collision),
                         SM_Foliage_GrassCard (masked card), SM_Foliage_StressShrub (LOD0-LOD3), SM_FX_LightCone
  /Game/Bench/FX         NS_Env_RainProxy (duplicate of /Niagara/DefaultAssets/Templates/Systems/FountainLightweight)
  /Game/Maps             L_Bench_Phase0   (Config A/B: movable sky/key light, Lumen-capable)
                         L_Bench_Phase0_C (Config C: Stationary SkyLight + key + floodlights, Lightmass preview bake)
Lighting load per RND-001 §1.3: 1 directional key (shadow) + 1 local flashlight (shadow) + 3 remote flashlights
(non-shadow) + 3 Sentinel fresnel cone spotlights (non-shadow) + 2 checkpoint floodlights (shadow).
Benchmark cameras: CAM_Bench_01..03 tagged BenchCam.
Prints "SETUP_PHASE0 RESULT=PASS|FAIL".
"""

import os
import math
import traceback

import unreal

ROOT = "/Game/Bench"
MAT_DIR = f"{ROOT}/Materials"
MESH_DIR = f"{ROOT}/Meshes"
FX_DIR = f"{ROOT}/FX"
MAP_A = "/Game/Maps/L_Bench_Phase0"
MAP_C = "/Game/Maps/L_Bench_Phase0_C"
NIAGARA_TEMPLATE = "/Niagara/DefaultAssets/Templates/Systems/FountainLightweight"
BUILD_CONFIG_C = os.environ.get("SETUP_BUILD_CONFIG_C", "1") == "1"

EAL = unreal.EditorAssetLibrary
MEL = unreal.MaterialEditingLibrary
ASSET_TOOLS = unreal.AssetToolsHelpers.get_asset_tools()
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
MESHES = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)

LOG_TAG = "SETUP_PHASE0"


def log(msg):
    unreal.log(f"{LOG_TAG} {msg}")


# --------------------------------------------------------------------------------------------------------------------
# Assets
# --------------------------------------------------------------------------------------------------------------------

def fresh_asset(path):
    if EAL.does_asset_exist(path):
        EAL.delete_asset(path)


def new_material(name, folder):
    path = f"{folder}/{name}"
    fresh_asset(path)
    mat = ASSET_TOOLS.create_asset(name, folder, unreal.Material, unreal.MaterialFactoryNew())
    assert mat, f"create material {path}"
    return mat


def expr(mat, cls, x, y, **props):
    e = MEL.create_material_expression(mat, cls, x, y)
    for k, v in props.items():
        e.set_editor_property(k, v)
    return e


def link(src, dst, dst_input, src_output=""):
    assert MEL.connect_material_expressions(src, src_output, dst, dst_input), f"connect -> {dst_input}"


def build_surface_master():
    mat = new_material("M_Bench_Surface", MAT_DIR)
    mat.set_editor_property("used_with_nanite", True)
    mat.set_editor_property("used_with_instanced_static_meshes", True)
    base = expr(mat, unreal.MaterialExpressionVectorParameter, -400, -200,
                parameter_name="BaseColor", default_value=unreal.LinearColor(0.18, 0.18, 0.18, 1))
    rough = expr(mat, unreal.MaterialExpressionScalarParameter, -400, 0, parameter_name="Roughness", default_value=0.4)
    metal = expr(mat, unreal.MaterialExpressionScalarParameter, -400, 100, parameter_name="Metallic", default_value=0.0)
    MEL.connect_material_property(base, "", unreal.MaterialProperty.MP_BASE_COLOR)
    MEL.connect_material_property(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)
    MEL.connect_material_property(metal, "", unreal.MaterialProperty.MP_METALLIC)
    MEL.recompile_material(mat)
    EAL.save_loaded_asset(mat)
    return mat


def new_instance(name, parent, color, roughness, metallic=0.0):
    path = f"{MAT_DIR}/{name}"
    fresh_asset(path)
    mi = ASSET_TOOLS.create_asset(name, MAT_DIR, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
    MEL.set_material_instance_parent(mi, parent)
    MEL.set_material_instance_vector_parameter_value(mi, "BaseColor", unreal.LinearColor(*color, 1.0))
    MEL.set_material_instance_scalar_parameter_value(mi, "Roughness", roughness)
    MEL.set_material_instance_scalar_parameter_value(mi, "Metallic", metallic)
    MEL.update_material_instance(mi)
    EAL.save_loaded_asset(mi)
    return mi


def build_foliage_material():
    """Two-sided masked 'blade' cards: cheap procedural opacity (no texture) so cost is dominated by overdraw."""
    mat = new_material("M_Bench_FoliageMasked", MAT_DIR)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("used_with_instanced_static_meshes", True)
    mat.set_editor_property("opacity_mask_clip_value", 0.4)
    uv = expr(mat, unreal.MaterialExpressionTextureCoordinate, -1200, 0)
    u = expr(mat, unreal.MaterialExpressionComponentMask, -1000, -60, r=True, g=False, b=False, a=False)
    v = expr(mat, unreal.MaterialExpressionComponentMask, -1000, 120, r=False, g=True, b=False, a=False)
    link(uv, u, "")
    link(uv, v, "")
    mul = expr(mat, unreal.MaterialExpressionMultiply, -850, -60, const_b=7.0)
    link(u, mul, "A")
    frac = expr(mat, unreal.MaterialExpressionFrac, -700, -60)
    link(mul, frac, "")
    sub = expr(mat, unreal.MaterialExpressionSubtract, -560, -60, const_b=0.5)
    link(frac, sub, "A")
    ab = expr(mat, unreal.MaterialExpressionAbs, -420, -60)
    link(sub, ab, "")
    mul2 = expr(mat, unreal.MaterialExpressionMultiply, -300, -60, const_b=2.0)
    link(ab, mul2, "A")
    blade = expr(mat, unreal.MaterialExpressionOneMinus, -180, -60)
    link(mul2, blade, "")
    taper = expr(mat, unreal.MaterialExpressionSubtract, -40, 20)
    link(blade, taper, "A")
    link(v, taper, "B")
    MEL.connect_material_property(taper, "", unreal.MaterialProperty.MP_OPACITY_MASK)
    col = expr(mat, unreal.MaterialExpressionVectorParameter, -300, -300,
               parameter_name="BaseColor", default_value=unreal.LinearColor(0.06, 0.11, 0.035, 1))
    MEL.connect_material_property(col, "", unreal.MaterialProperty.MP_BASE_COLOR)
    rough = expr(mat, unreal.MaterialExpressionConstant, -300, -180, r=0.35)  # rain-wet foliage specular
    MEL.connect_material_property(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)
    MEL.recompile_material(mat)
    EAL.save_loaded_asset(mat)
    return mat


def build_cone_material():
    """Additive unlit fresnel cone — fake volumetric searchlight beam (RND-001 §1.3 Sentinel policy)."""
    mat = new_material("M_Bench_FresnelCone", MAT_DIR)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_ADDITIVE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    fres = expr(mat, unreal.MaterialExpressionFresnel, -500, 0, exponent=2.0)
    inv = expr(mat, unreal.MaterialExpressionOneMinus, -350, 0)
    link(fres, inv, "")
    col = expr(mat, unreal.MaterialExpressionVectorParameter, -500, -200,
               parameter_name="BeamColor", default_value=unreal.LinearColor(1.2, 0.05, 0.03, 1))
    mul = expr(mat, unreal.MaterialExpressionMultiply, -200, -60)
    link(col, mul, "A")
    link(inv, mul, "B")
    MEL.connect_material_property(mul, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    MEL.recompile_material(mat)
    EAL.save_loaded_asset(mat)
    return mat


def dup_mesh(src, name, nanite=False, collision=True, lods=None, material=None):
    path = f"{MESH_DIR}/{name}"
    fresh_asset(path)
    mesh = EAL.duplicate_asset(src, path)
    assert mesh, f"duplicate {src} -> {path}"
    if collision and MESHES.get_simple_collision_count(mesh) == 0:
        MESHES.add_simple_collisions(mesh, unreal.ScriptingCollisionShapeType.BOX)
    if not collision:
        MESHES.remove_collisions(mesh)
    if lods:
        opts = unreal.StaticMeshReductionOptions()
        opts.set_editor_property("auto_compute_lod_screen_size", False)
        settings = []
        for pct, screen in lods:
            s = unreal.StaticMeshReductionSettings()
            s.set_editor_property("percent_triangles", pct)
            s.set_editor_property("screen_size", screen)
            settings.append(s)
        opts.set_editor_property("reduction_settings", settings)
        MESHES.set_lods(mesh, opts)
    if nanite:
        ns = mesh.get_editor_property("nanite_settings")
        ns.set_editor_property("enabled", True)
        mesh.set_editor_property("nanite_settings", ns)
    if material:
        mesh.set_material(0, material)
    EAL.save_loaded_asset(mesh)
    log(f"mesh {name}: tris={mesh.get_num_triangles(0)} lods={mesh.get_num_lods()} nanite={nanite} "
        f"simpleCollision={MESHES.get_simple_collision_count(mesh)}")
    return mesh


def dup_niagara():
    path = f"{FX_DIR}/NS_Env_RainProxy"
    fresh_asset(path)
    assert EAL.does_asset_exist(NIAGARA_TEMPLATE), f"Niagara template missing: {NIAGARA_TEMPLATE}"
    ns = EAL.duplicate_asset(NIAGARA_TEMPLATE, path)
    assert ns, "duplicate Niagara template"
    EAL.save_loaded_asset(ns)
    return ns


# --------------------------------------------------------------------------------------------------------------------
# Level
# --------------------------------------------------------------------------------------------------------------------

def comp(actor, cls):
    c = actor.get_component_by_class(cls)
    assert c, f"{actor.get_actor_label()} has no {cls.__name__}"
    return c


def spawn(cls, loc, rot=(0, 0, 0), label=None, scale=None):
    """rot = (roll, pitch, yaw) — unreal.Rotator positional order."""
    a = ACTORS.spawn_actor_from_class(cls, unreal.Vector(*loc), unreal.Rotator(*rot))
    assert a, f"spawn {cls}"
    if label:
        a.set_actor_label(label)
    if scale:
        a.set_actor_scale3d(unreal.Vector(*scale))
    return a


def place_mesh(mesh, loc, scale, mat=None, yaw=0.0, label=None, mobility=unreal.ComponentMobility.STATIC):
    a = spawn(unreal.StaticMeshActor, loc, (0, 0, yaw), label, scale)  # (roll, pitch, yaw)
    c = comp(a, unreal.StaticMeshComponent)
    c.set_mobility(mobility)
    c.set_static_mesh(mesh)
    if mat:
        c.set_material(0, mat)
    return a


def look_at_rot(src, dst):
    dx, dy, dz = (dst[0] - src[0], dst[1] - src[1], dst[2] - src[2])
    yaw = math.degrees(math.atan2(dy, dx))
    pitch = math.degrees(math.atan2(dz, math.hypot(dx, dy)))
    return (0.0, pitch, yaw)  # unreal.Rotator(roll, pitch, yaw)


def rot(roll, pitch, yaw):
    return unreal.Rotator(roll=roll, pitch=pitch, yaw=yaw)


def spot(label, loc, target, intensity, shadow, vol, radius, outer, color, mobility=unreal.ComponentMobility.MOVABLE):
    r = look_at_rot(loc, target)
    a = ACTORS.spawn_actor_from_class(unreal.SpotLight, unreal.Vector(*loc), rot(*r))
    a.set_actor_label(label)
    c = comp(a, unreal.SpotLightComponent)
    c.set_mobility(mobility)
    c.set_editor_property("intensity", intensity)
    c.set_editor_property("cast_shadows", shadow)
    c.set_editor_property("volumetric_scattering_intensity", vol)
    c.set_editor_property("attenuation_radius", radius)
    c.set_editor_property("outer_cone_angle", outer)
    c.set_editor_property("inner_cone_angle", outer * 0.6)
    c.set_editor_property("light_color", unreal.Color(*color, 255))
    return a


def courtyard_exclusion():
    box = unreal.Box2D()
    box.set_editor_property("min", unreal.Vector2D(-2300, -2300))
    box.set_editor_property("max", unreal.Vector2D(2300, 2300))
    box.set_editor_property("is_valid", True)
    return box


def build_level(m, map_path, stationary):
    """stationary=False -> Config A/B map (all movable). True -> Config C map (Stationary sky/key/floodlights)."""
    # Idempotent: reuse an existing map package (clear all actors) instead of deleting a possibly-loaded map.
    if EAL.does_asset_exist(map_path):
        assert LEVELS.load_level(map_path), f"load {map_path}"
        doomed = [a for a in ACTORS.get_all_level_actors() if not isinstance(a, (unreal.WorldSettings, unreal.Brush))]
        ACTORS.destroy_actors(doomed)
        log(f"cleared {len(doomed)} actors from existing {map_path}")
    else:
        assert LEVELS.new_level(map_path, False), f"new_level {map_path}"
    fixed = unreal.ComponentMobility.STATIONARY if stationary else unreal.ComponentMobility.MOVABLE

    # --- Atmosphere & key lighting (overcast dusk) ---
    sun = spawn(unreal.DirectionalLight, (0, 0, 2000), label="KEY_Directional")
    sun.set_actor_rotation(rot(0, -22, 35), False)
    sc = comp(sun, unreal.DirectionalLightComponent)
    sc.set_mobility(fixed)
    sc.set_editor_property("intensity", 2.5)
    sc.set_editor_property("light_color", unreal.Color(200, 214, 255, 255))
    sc.set_editor_property("cast_shadows", True)
    sc.set_editor_property("volumetric_scattering_intensity", 1.0)
    sc.set_editor_property("atmosphere_sun_light", True)
    spawn(unreal.SkyAtmosphere, (0, 0, 0), label="SkyAtmosphere")
    sky = spawn(unreal.SkyLight, (0, 0, 300), label="SkyLight")
    comp(sky, unreal.SkyLightComponent).set_mobility(fixed)
    comp(sky, unreal.SkyLightComponent).set_editor_property("real_time_capture", not stationary)
    comp(sky, unreal.SkyLightComponent).set_editor_property("intensity", 0.8)
    fog = spawn(unreal.ExponentialHeightFog, (0, 0, -100), label="HeightFog")
    fc = comp(fog, unreal.ExponentialHeightFogComponent)
    fc.set_editor_property("fog_density", 0.035)
    fc.set_editor_property("enable_volumetric_fog", True)
    fc.set_editor_property("volumetric_fog_distance", 6000.0)
    fc.set_editor_property("volumetric_fog_extinction_scale", 1.5)

    # --- Ground, wet asphalt road, courtyard (wet concrete) ---
    place_mesh(m["ground"], (0, 0, -10), (140, 140, 0.2), m["mi_asphalt"], label="Ground")
    place_mesh(m["ground"], (0, 0, -5), (44, 44, 0.1), m["mi_concrete"], label="CourtyardSlab")
    place_mesh(m["ground"], (-4000, -1500, -6), (60, 9, 0.1), m["mi_asphalt"], label="ApproachRoad")

    # Perimeter walls (hero architecture, Nanite) with a checkpoint gate gap on -X side
    walls = [((0, 2200, 300), (44, 0.6, 6)), ((0, -2200, 300), (44, 0.6, 6)), ((2200, 0, 300), (0.6, 44, 6)),
             ((-2200, 1300, 300), (0.6, 18, 6)), ((-2200, -1300, 300), (0.6, 18, 6))]
    for i, (loc, sc_) in enumerate(walls):
        place_mesh(m["hero_block"], loc, sc_, m["mi_concrete"], label=f"Wall_{i:02d}")
    # Gate admin block + columns (hero)
    place_mesh(m["hero_block"], (1500, 1400, 400), (8, 8, 8), m["mi_concrete"], label="AdminBlock")
    for i in range(8):
        place_mesh(m["hero_column"], (-2200 + (i % 2) * 120, -500 + (i // 2) * 330, 350), (0.8, 0.8, 7),
                   m["mi_concrete"], label=f"GateColumn_{i:02d}")
    # Shipping containers (traditional LOD meshes)
    for i in range(14):
        x = -1700 + (i % 7) * 560
        y = -1500 + (i // 7) * 2600
        place_mesh(m["container"], (x, y, 130), (6, 2.4, 2.6), m["mi_metal"], yaw=(i * 17) % 40 - 20, label=f"Container_{i:02d}")
    # Jersey barriers
    for i in range(36):
        ang = i / 36.0 * 2 * math.pi
        place_mesh(m["barrier"], (1300 * math.cos(ang), 1300 * math.sin(ang), 45), (2.0, 0.6, 0.9), m["mi_concrete"],
                   yaw=math.degrees(ang) + 90, label=f"Barrier_{i:02d}")
    # Reflective puddles (wet asphalt / concrete)
    for i in range(28):
        x = -1900 + (i * 733) % 3800
        y = -1900 + (i * 491) % 3800
        s = 2.0 + (i % 5)
        place_mesh(m["ground"], (x, y, 1), (s, s * 0.7, 0.02), m["mi_puddle"], yaw=i * 23, label=f"Puddle_{i:02d}")

    # --- HISM foliage (masked two-sided multi-card + LOD0-3 shrubs) ---
    grass = spawn(unreal.BenchHISMScatterActor, (0, 0, 40), label="HISM_GrassCards")
    grass.set_editor_property("mesh", m["grass_card"])
    grass.set_editor_property("material", m["m_foliage"])
    grass.set_editor_property("cluster_count", 24000)
    grass.set_editor_property("cards_per_cluster", 3)
    grass.set_editor_property("half_extent", unreal.Vector2D(6500, 6500))
    grass.set_editor_property("exclusion_box", courtyard_exclusion())
    grass.set_editor_property("base_scale", unreal.Vector(0.45, 0.8, 1.0))
    grass.set_editor_property("stand_upright", True)
    grass.call_method("Regenerate")
    shrubs = spawn(unreal.BenchHISMScatterActor, (0, 0, 30), label="HISM_Shrubs")
    shrubs.set_editor_property("mesh", m["shrub"])
    shrubs.set_editor_property("material", m["m_foliage"])
    shrubs.set_editor_property("cluster_count", 2500)
    shrubs.set_editor_property("cards_per_cluster", 1)
    shrubs.set_editor_property("half_extent", unreal.Vector2D(6500, 6500))
    shrubs.set_editor_property("exclusion_box", courtyard_exclusion())
    shrubs.set_editor_property("base_scale", unreal.Vector(1.4, 1.4, 1.0))
    shrubs.set_editor_property("stand_upright", False)
    shrubs.call_method("Regenerate")

    # --- RND-001 §1.3 4P co-op light rig (centred on the courtyard) ---
    spot("LGT_LocalFlashlight_Shadow", (-600, 150, 165), (400, -150, 60), 1200.0, True, 0.5, 2500.0, 22.0, (255, 246, 230))
    for i, (loc, tgt) in enumerate([((-300, 700, 160), (600, 900, 40)), ((200, -800, 160), (900, -200, 40)),
                                    ((-900, -300, 160), (-100, -900, 40))]):
        spot(f"LGT_RemoteFlashlight_{i + 1}", loc, tgt, 1000.0, False, 0.25, 2200.0, 20.0, (255, 246, 230))
    for i, (loc, tgt) in enumerate([((900, 600, 260), (300, 200, 0)), ((600, -1000, 260), (100, -400, 0)),
                                    ((-200, 1300, 260), (-400, 600, 0))]):
        spot(f"LGT_SentinelSearch_{i + 1}", loc, tgt, 800.0, False, 0.0, 1800.0, 12.0, (255, 30, 20))
        r = look_at_rot(loc, tgt)
        cone = place_mesh(m["cone"], loc, (1.6, 1.6, 9.0), m["m_cone"], label=f"FX_SentinelCone_{i + 1}",
                          mobility=unreal.ComponentMobility.MOVABLE)
        # Basic Cone points +Z; aim it along the light direction (pitch -90 maps +Z onto +X forward).
        cone.set_actor_rotation(rot(0, r[1] - 90, r[2]), False)
        comp(cone, unreal.StaticMeshComponent).set_cast_shadow(False)
    for i, (loc, tgt) in enumerate([((-1900, 1900, 900), (-300, 300, 0)), ((1900, -1900, 900), (300, -300, 0))]):
        spot(f"LGT_Floodlight_Shadow_{i + 1}", loc, tgt, 6000.0, True, 0.5, 4500.0, 35.0, (255, 236, 205), mobility=fixed)
        place_mesh(m["pole"], (loc[0], loc[1], loc[2] / 2), (0.3, 0.3, loc[2] / 100.0), m["mi_metal"], label=f"FloodPole_{i + 1}")

    # --- Rain (duplicated Niagara engine template), reflection captures ---
    for i in range(9):
        x = -1600 + (i % 3) * 1600
        y = -1600 + (i // 3) * 1600
        a = ACTORS.spawn_actor_from_object(m["rain"], unreal.Vector(x, y, 1800))
        a.set_actor_label(f"FX_RainProxy_{i}")
    for i, loc in enumerate([(0, 0, 300), (-3500, -1500, 300)]):
        rc = spawn(unreal.SphereReflectionCapture, loc, label=f"ReflectionCapture_{i}")
        rc.get_component_by_class(unreal.SphereReflectionCaptureComponent).set_editor_property("influence_radius", 3500.0)

    # --- Player start + benchmark cameras ---
    spawn(unreal.PlayerStart, (-5200, -1500, 120), (0, 0, 15), label="PlayerStart")
    cams = [("CAM_Bench_01", (-5600, -1700, 480), (0, 0, 250), 90.0),
            # CAM_Bench_02 sits between the container rows (y=-1500 / y=+1100) and outside the barrier ring (r=13 m) so the
            # courtyard floor, puddles, floodlight 2 and Sentinel cones 1-2 are unobstructed (was blocked by Container_07).
            ("CAM_Bench_02", (-1600, 650, 200), (700, -250, 100), 85.0),
            ("CAM_Bench_03", (950, -1050, 175), (-350, 450, 200), 90.0)]
    for name, loc, tgt, fov in cams:
        cam = ACTORS.spawn_actor_from_class(unreal.CameraActor, unreal.Vector(*loc), rot(*look_at_rot(loc, tgt)))
        cam.set_actor_label(name)
        comp(cam, unreal.CameraComponent).set_editor_property("field_of_view", fov)
        comp(cam, unreal.CameraComponent).set_editor_property("constrain_aspect_ratio", False)
        cam.tags = [unreal.Name("BenchCam"), unreal.Name(name)]

    assert LEVELS.save_current_level(), f"save {map_path}"
    if stationary:
        ok = LEVELS.build_light_maps(unreal.LightingBuildQuality.QUALITY_PREVIEW, True)
        log(f"Config C Lightmass build (preview) returned {ok}")
        assert LEVELS.save_current_level(), f"save {map_path} after lighting build"
    log(f"saved {map_path} with {len(ACTORS.get_all_level_actors())} actors (stationary={stationary})")


def main():
    for d in (MAT_DIR, MESH_DIR, FX_DIR, "/Game/Maps"):
        EAL.make_directory(d)
    m = {}
    m["m_surface"] = build_surface_master()
    m["mi_concrete"] = new_instance("MI_Env_WetConcrete", m["m_surface"], (0.16, 0.16, 0.155), 0.22)
    m["mi_asphalt"] = new_instance("MI_Env_WetAsphalt", m["m_surface"], (0.05, 0.05, 0.052), 0.18)
    m["mi_puddle"] = new_instance("MI_Env_Puddle", m["m_surface"], (0.02, 0.02, 0.022), 0.03)
    m["mi_metal"] = new_instance("MI_Prop_PaintedMetal", m["m_surface"], (0.10, 0.17, 0.20), 0.45, 0.6)
    m["m_foliage"] = build_foliage_material()
    m["m_cone"] = build_cone_material()

    cube, cyl = "/Engine/BasicShapes/Cube", "/Engine/BasicShapes/Cylinder"
    m["hero_block"] = dup_mesh(cube, "SM_Arch_HeroBlock", nanite=True, material=m["mi_concrete"])
    m["hero_column"] = dup_mesh(cyl, "SM_Arch_HeroColumn", nanite=True, material=m["mi_concrete"])
    m["ground"] = dup_mesh(cube, "SM_Env_Ground", material=m["mi_concrete"])
    m["container"] = dup_mesh(cube, "SM_Prop_Container", material=m["mi_metal"])
    m["barrier"] = dup_mesh(cube, "SM_Prop_Barrier", material=m["mi_concrete"])
    m["pole"] = dup_mesh(cyl, "SM_Prop_Pole", material=m["mi_metal"])
    m["grass_card"] = dup_mesh("/Engine/BasicShapes/Plane", "SM_Foliage_GrassCard", collision=False, material=m["m_foliage"])
    m["shrub"] = dup_mesh("/Engine/BasicShapes/Sphere", "SM_Foliage_StressShrub", collision=False,
                          lods=[(1.0, 1.0), (0.5, 0.35), (0.25, 0.15), (0.12, 0.05)], material=m["m_foliage"])
    m["cone"] = dup_mesh("/Engine/BasicShapes/Cone", "SM_FX_LightCone", collision=False, material=m["m_cone"])
    m["rain"] = dup_niagara()

    build_level(m, MAP_A, stationary=False)
    if BUILD_CONFIG_C:
        build_level(m, MAP_C, stationary=True)


try:
    main()
    log("RESULT=PASS")
except Exception:
    unreal.log_error(f"{LOG_TAG} RESULT=FAIL\n{traceback.format_exc()}")

if os.environ.get("UE_SCRIPT_QUIT") == "1":
    unreal.SystemLibrary.quit_editor()

"""TASK-001 / RND-001 §5 — Editor-only asset validator (Unreal Python, UE 5.8.4).

Checks every asset under VALIDATE_ROOT (default /Game):
  1. Naming prefixes (RND-001 §5.1): SM_, SK_, M_, MI_, T_, BP_, NS_, SFX_, MS_ (+ L_ for maps).
  2. Textures: forbidden > 4096 (8K), per-category caps (RND-001 §5.2):
       Weapons/Arms 4096 | AutoSec/Enemies 2048 | Foliage + small props 1024 | everything else 2048.
  3. Non-Nanite static meshes > 2000 triangles must have LOD0-LOD3 (>= 4 LODs).
  4. Static meshes must have simple collision (exempt categories: Foliage, FX — non-walkable / non-cover).
  5. License provenance: every asset's /Game-relative folder must match an APPROVED path prefix in
     Documentation/Pipeline/Asset_License_Ledger.md (rows with TBD/PENDING/Example are never approved;
     first-party /Game/Maps is exempt).

Run headless:
  UE_SCRIPT_QUIT=1 VALIDATE_REPORT=<json> UnrealEditor-Cmd <uproject> -ExecutePythonScript=<this file> -nullrhi -unattended
Env:
  VALIDATE_ROOT      content root to scan (default /Game)
  VALIDATE_REPORT    JSON report path (default <Project>/Saved/ValidateAssets/report.json)
  VALIDATE_LEDGER    ledger path (default <repo>/Documentation/Pipeline/Asset_License_Ledger.md)
  UE_SCRIPT_QUIT=1   quit the editor when done
Prints "VALIDATE_ASSETS RESULT=PASS|FAIL violations=<n> assets=<n>".
"""

import json
import os
import re
import traceback

import unreal

TAG = "VALIDATE_ASSETS"

PREFIX_BY_CLASS = {
    "StaticMesh": "SM_",
    "SkeletalMesh": "SK_",
    "Material": "M_",
    "MaterialInstanceConstant": "MI_",
    "Texture2D": "T_",
    "Blueprint": "BP_",
    "NiagaraSystem": "NS_",
    "SoundWave": "SFX_",
    "MetaSoundSource": "MS_",
    "World": "L_",
}
FIRST_PARTY_PREFIXES = ("Maps/",)
COLLISION_EXEMPT_CATEGORIES = ("Foliage", "FX")
ABSOLUTE_TEXTURE_MAX = 4096
LOD_TRI_THRESHOLD = 2000
REQUIRED_LODS = 4


def project_paths():
    project_dir = unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir())
    repo_root = os.path.abspath(os.path.join(project_dir, ".."))
    return project_dir, repo_root


def texture_cap(package_path, asset_name):
    p = f"{package_path}/{asset_name}".lower()
    if any(k in p for k in ("/weapons/", "/arms/", "_weapon_", "_arms_")):
        return 4096, "Hero FPS Weapon & Arms"
    if any(k in p for k in ("/autosec/", "/enemies/", "_autosec_", "_sentinel_")):
        return 2048, "Autonomous Security Unit"
    if any(k in p for k in ("/foliage/", "/smallprops/", "_foliage_", "_smallprop_")):
        return 1024, "Foliage & Small Props"
    return 2048, "Environment Architecture & Large Props"


def mesh_category(asset_name):
    parts = asset_name.split("_")
    return parts[1] if len(parts) > 2 else ""


UNAPPROVED_ROW_MARKERS = ("TBD", "PENDING", "EXAMPLE")


def load_ledger_prefixes(ledger_path):
    """Returns (approved, rejected) /Game-relative folder prefixes from the ledger table's first column (backticked).

    A row is NEVER approved if any cell contains TBD / PENDING (case-insensitive) or it is the *(Example)* placeholder:
    such rows document candidates that have not been downloaded/license-verified yet, so assets placed under those
    folders must still fail the license-ledger rule.
    """
    approved, rejected = [], []
    if not os.path.exists(ledger_path):
        return approved, rejected
    in_table = False
    for line in open(ledger_path, encoding="utf-8"):
        if line.startswith("| Asset ID"):
            in_table = True
            continue
        if not in_table or not line.startswith("|") or line.startswith("| :---"):
            continue
        cells = line.split("|")[1:-1]
        if not cells:
            continue
        upper = line.upper()
        unapproved = any(marker in upper for marker in UNAPPROVED_ROW_MARKERS)
        for m in re.findall(r"`([^`]+)`", cells[0]):
            p = m.strip().lstrip("/")
            if p.startswith("Game/"):
                p = p[len("Game/"):]
            p = p if p.endswith("/") else p + "/"
            (rejected if unapproved else approved).append(p)
    return approved, rejected


def parse_dimensions(value):
    m = re.match(r"\s*(\d+)\s*x\s*(\d+)", value or "")
    return (int(m.group(1)), int(m.group(2))) if m else None


def validate(root, ledger_path):
    registry = unreal.AssetRegistryHelpers.get_asset_registry()
    registry.scan_paths_synchronous([root], True)
    assets = registry.get_assets_by_path(root, recursive=True)
    ledger, ledger_rejected = load_ledger_prefixes(ledger_path)
    mesh_sub = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
    violations, checked = [], 0

    def fail(asset, rule, detail):
        violations.append({"asset": asset, "rule": rule, "detail": detail})
        unreal.log_warning(f"{TAG} VIOLATION [{rule}] {asset}: {detail}")

    for ad in assets:
        cls = str(ad.asset_class_path.asset_name)
        name = str(ad.asset_name)
        pkg = str(ad.package_path)
        obj_path = f"{pkg}/{name}"
        if cls.endswith("BuiltData") or cls in ("MapBuildDataRegistry", "WorldPartition"):
            continue
        checked += 1
        rel = obj_path[len("/Game/"):] if obj_path.startswith("/Game/") else obj_path

        # 1. naming
        want = PREFIX_BY_CLASS.get(cls)
        if want and not name.startswith(want):
            fail(obj_path, "naming", f"{cls} must start with '{want}'")

        # 5. ledger provenance
        if not rel.startswith(FIRST_PARTY_PREFIXES) and not any(rel.startswith(p) for p in ledger):
            pending = next((p for p in ledger_rejected if rel.startswith(p)), None)
            fail(obj_path, "license-ledger",
                 f"ledger row for '{pending}' is TBD/PENDING (not approved)" if pending
                 else "folder not registered in Asset_License_Ledger.md")

        # 2. textures (asset-registry 'Dimensions' tag avoids loading the texture)
        if cls in ("Texture2D", "TextureCube", "Texture2DArray"):
            dims = parse_dimensions(str(ad.get_tag_value("Dimensions") or ""))
            if dims is None:
                tex = unreal.load_asset(obj_path)
                dims = (tex.blueprint_get_size_x(), tex.blueprint_get_size_y()) if tex else (0, 0)
            largest = max(dims)
            cap, cat = texture_cap(pkg, name)
            if largest > ABSOLUTE_TEXTURE_MAX:
                fail(obj_path, "texture-8k-forbidden", f"{dims[0]}x{dims[1]} > {ABSOLUTE_TEXTURE_MAX}")
            elif largest > cap:
                fail(obj_path, "texture-category-cap", f"{dims[0]}x{dims[1]} > {cap} ({cat})")

        # 3./4. static meshes
        if cls == "StaticMesh":
            mesh = unreal.load_asset(obj_path)
            if mesh:
                nanite = mesh.get_editor_property("nanite_settings").get_editor_property("enabled")
                tris = mesh.get_num_triangles(0)
                lods = mesh.get_num_lods()
                if not nanite and tris > LOD_TRI_THRESHOLD and lods < REQUIRED_LODS:
                    fail(obj_path, "lod-missing", f"non-Nanite {tris} tris with {lods} LOD(s); requires LOD0-LOD3")
                if mesh_category(name) not in COLLISION_EXEMPT_CATEGORIES and mesh_sub.get_simple_collision_count(mesh) == 0:
                    fail(obj_path, "collision-missing", "no simple (box/convex) collision")

    return checked, violations, ledger, ledger_rejected


def main():
    project_dir, repo_root = project_paths()
    root = os.environ.get("VALIDATE_ROOT", "/Game")
    report = os.environ.get("VALIDATE_REPORT", os.path.join(project_dir, "Saved", "ValidateAssets", "report.json"))
    ledger_path = os.environ.get("VALIDATE_LEDGER", os.path.join(repo_root, "Documentation", "Pipeline", "Asset_License_Ledger.md"))
    checked, violations, ledger, ledger_rejected = validate(root, ledger_path)
    os.makedirs(os.path.dirname(report), exist_ok=True)
    result = "PASS" if not violations else "FAIL"
    json.dump({"root": root, "ledger": ledger_path, "ledgerPrefixes": ledger, "ledgerRejectedPrefixes": ledger_rejected, "assetsChecked": checked,
               "violations": violations, "result": result}, open(report, "w"), indent=2)
    unreal.log(f"{TAG} RESULT={result} violations={len(violations)} assets={checked} report={report}")


try:
    main()
except Exception:
    unreal.log_error(f"{TAG} RESULT=ERROR\n{traceback.format_exc()}")

if os.environ.get("UE_SCRIPT_QUIT") == "1":
    unreal.SystemLibrary.quit_editor()

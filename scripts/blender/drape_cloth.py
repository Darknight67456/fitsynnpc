"""Drapes the sari cloth (plan 006) and the dupatta (plan 007) on the female mannequin in Blender.

    D:/Blender/blender.exe -b --factory-startup -P scripts/blender/drape_cloth.py -- --glb public/models/fashion-mannequin.glb --piece pallu --out scripts/garments/assets

--piece is pallu, pleats or dupatta. Each run writes <piece>.obj into --out. The output is in the GLB's
own frame (metres, y up, the body facing +z), with UVs in metres of flat fabric, and is read by
scripts/buildMannequinGlb.mjs (scripts/garments/transfer.mjs). Fixed settings and no randomness, so a
rerun gives the same cloth. The pleats take seconds; the pallu and dupatta simulations a few minutes.

- pallu: the free end of a sari, nivi style. Tucked at the right waist, it crosses the front up to the
  left shoulder, where it is gathered and pinned, and hangs down the back to the calf.
- dupatta: the long scarf of a lehenga or salwar kameez. A V across the front of the chest, pinned on top
  of both shoulders and the upper back, with both ends hanging down the back to the hips.
- pleats: the fan of front pleats tucked at the waist, laid 6 mm over the maxi skirt (no simulation).
"""
import argparse
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--glb", default="public/models/fashion-mannequin.glb")
    p.add_argument("--piece", choices=["pallu", "pleats", "dupatta"], required=True)
    p.add_argument("--out", default="scripts/garments/assets")
    p.add_argument("--frames", type=int, default=120)
    return p.parse_args(argv)


def B(x, y, z):
    """A point in the GLB frame (y up, facing +z) as Blender coordinates (z up, facing -y)."""
    return Vector((x, -z, y))


def G(v):
    """A Blender point back in the GLB frame."""
    return (v.x, v.z, -v.y)


# --- scene -------------------------------------------------------------------------------------

def load_mannequin(glb):
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    bpy.ops.import_scene.gltf(filepath=glb)
    found = {}
    for o in bpy.data.objects:
        if o.type == "MESH":
            found[o.name.split(".")[0]] = o
    # Rest shape: every morph at 0, applied, so colliders are plain meshes in world space.
    for o in found.values():
        if o.data.shape_keys:
            for kb in o.data.shape_keys.key_blocks:
                kb.value = 0.0
        o.hide_set(False)
    return found


def bake_world(obj):
    """A world-space copy of obj's evaluated mesh, with its modifiers and shape keys applied."""
    deps = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(deps)
    mesh = bpy.data.meshes.new_from_object(ev)
    mesh.transform(obj.matrix_world)
    copy = bpy.data.objects.new(obj.name.split(".")[0] + "_collider", mesh)
    bpy.context.scene.collection.objects.link(copy)
    return copy


def bvh_of(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    tree = BVHTree.FromBMesh(bm)
    bm.free()
    return tree


def make_collider(obj, outer):
    obj.modifiers.new("Collision", "COLLISION")
    obj.collision.thickness_outer = outer
    obj.collision.thickness_inner = 0.004
    obj.collision.cloth_friction = 8.0
    obj.collision.damping = 0.6


def grid_object(name, verts, faces, uvs, pinned):
    """A mesh object from GLB-frame verts, quad/tri faces, per-vertex uvs and a pin set."""
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([B(*v) for v in verts], [], faces)
    mesh.update()
    layer = mesh.uv_layers.new(name="UVMap")
    for loop in mesh.loops:
        layer.data[loop.index].uv = uvs[loop.vertex_index]
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    group = obj.vertex_groups.new(name="pin")
    if pinned:
        group.add(sorted(pinned), 1.0, "REPLACE")
    return obj


def drop_unused(obj):
    """Removes vertices no face uses (left behind by the face opening)."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    bm.to_mesh(obj.data)
    bm.free()


def simulate(obj, frames, *, mass, tension, bending, distance):
    mod = obj.modifiers.new("Cloth", "CLOTH")
    s = mod.settings
    s.quality = 10
    s.mass = mass
    s.tension_stiffness = tension
    s.compression_stiffness = tension
    s.shear_stiffness = tension * 0.5
    s.bending_stiffness = bending
    s.air_damping = 2.0
    s.vertex_group_mass = "pin"
    s.pin_stiffness = 1.0
    c = mod.collision_settings
    c.collision_quality = 4
    c.distance_min = distance
    c.use_self_collision = False
    mod.point_cache.frame_start = 1
    mod.point_cache.frame_end = frames
    scene = bpy.context.scene
    scene.frame_start = 1
    scene.frame_end = frames
    for f in range(1, frames + 1):
        scene.frame_set(f)
    return obj


def export_obj(obj, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.wm.obj_export(
        filepath=path,
        export_selected_objects=True,
        apply_modifiers=True,
        export_uv=True,
        export_normals=False,
        export_materials=False,
        export_triangulated_mesh=False,
        forward_axis="NEGATIVE_Z",
        up_axis="Y",
    )
    print(f"wrote {path} ({len(obj.data.vertices)} verts)")


# --- pallu -------------------------------------------------------------------------------------

# Centre line (GLB frame) and full width at each point, from the right-waist tuck to the tail.
PALLU_PATH = [
    ((-0.13, 0.98, 0.21), 0.26),
    ((0.00, 1.12, 0.23), 0.30),
    ((0.10, 1.27, 0.20), 0.20),
    ((0.12, 1.43, 0.04), 0.10),
    ((0.09, 1.33, -0.12), 0.22),
    ((0.06, 1.00, -0.17), 0.34),
    ((0.05, 0.55, -0.24), 0.40),
]
SHOULDER_POINT = 3


def catmull(points, t):
    n = len(points) - 1
    k = min(int(t * n), n - 1)
    u = t * n - k
    p0, p1, p2, p3 = (points[max(k - 1, 0)], points[k], points[k + 1], points[min(k + 2, n)])
    return tuple(
        0.5 * (2 * p1[a] + (-p0[a] + p2[a]) * u + (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * u * u
               + (-p0[a] + 3 * p1[a] - 3 * p2[a] + p3[a]) * u ** 3)
        for a in range(3)
    )


def pallu(meshes, frames):
    colliders = [bake_world(meshes[n]) for n in ("MannequinBody", "GarmentTopBlouse", "GarmentDressMaxi")]
    for c in colliders:
        make_collider(c, 0.006)

    along, across = 140, 16
    points = [p for p, _ in PALLU_PATH]
    widths = [w for _, w in PALLU_PATH]
    centres = [catmull(points, k / along) for k in range(along + 1)]
    verts, uvs, pinned = [], [], set()
    length = 0.0
    for k, c in enumerate(centres):
        t = k / along
        seg = t * (len(widths) - 1)
        lo = min(int(seg), len(widths) - 2)
        width = widths[lo] + (widths[lo + 1] - widths[lo]) * (seg - lo)
        nxt = centres[min(k + 1, along)]
        prv = centres[max(k - 1, 0)]
        tangent = Vector(nxt) - Vector(prv)
        outward = Vector((c[0], 0.0, c[2] - 0.025))
        side = tangent.cross(outward)
        side = side.normalized() if side.length > 1e-6 else Vector((1, 0, 0))
        if k > 0:
            length += (Vector(c) - Vector(centres[k - 1])).length
        for a in range(across + 1):
            off = (a / across - 0.5) * width
            v = Vector(c) + side * off
            verts.append(tuple(v))
            uvs.append((off + 0.5, length))
            shoulder_t = SHOULDER_POINT / (len(points) - 1)
            # Pinned: the tuck at the waist, and from the shoulder down the upper back (so the tail
            # hangs down the back instead of sliding off the shoulder to the side).
            on_back = shoulder_t - 0.025 < t < shoulder_t + 0.6 / (len(points) - 1)
            if k == 0 or on_back:
                pinned.add(len(verts) - 1)
    faces = []
    for k in range(along):
        for a in range(across):
            i = k * (across + 1) + a
            faces.append([i, i + 1, i + across + 2, i + across + 1])
    obj = grid_object("GarmentSariPallu", verts, faces, uvs, pinned)
    simulate(obj, frames, mass=0.15, tension=15.0, bending=0.5, distance=0.004)
    return obj


# --- dupatta ----------------------------------------------------------------------------------

# Centre line (GLB frame) and width: from the tail down the left back, over the left shoulder, a V across the
# front of the chest, over the right shoulder and down the right back. Gathered narrow on each shoulder.
DUPATTA_PATH = [
    ((0.07, 0.92, -0.17), 0.36),
    ((0.08, 1.10, -0.15), 0.32),
    ((0.10, 1.30, -0.10), 0.20),
    ((0.11, 1.40, 0.00), 0.10),
    ((0.08, 1.30, 0.15), 0.22),
    ((0.00, 1.21, 0.19), 0.28),
    ((-0.08, 1.30, 0.15), 0.22),
    ((-0.11, 1.40, 0.00), 0.10),
    ((-0.10, 1.30, -0.10), 0.20),
    ((-0.08, 1.10, -0.15), 0.32),
    ((-0.07, 0.92, -0.17), 0.36),
]
DUPATTA_SHOULDERS = (3, 7)


def dupatta(meshes, frames):
    names = ("MannequinBody", "GarmentTopKurung", "GarmentTopBlouse", "GarmentLehengaSkirt")
    colliders = [bake_world(meshes[n]) for n in names if n in meshes]
    for c in colliders:
        make_collider(c, 0.006)

    along, across = 200, 14
    points = [p for p, _ in DUPATTA_PATH]
    widths = [w for _, w in DUPATTA_PATH]
    centres = [catmull(points, k / along) for k in range(along + 1)]
    shoulder_ts = [i / (len(points) - 1) for i in DUPATTA_SHOULDERS]
    verts, uvs, pinned = [], [], set()
    length = 0.0
    for k, c in enumerate(centres):
        t = k / along
        seg = t * (len(widths) - 1)
        lo = min(int(seg), len(widths) - 2)
        width = widths[lo] + (widths[lo + 1] - widths[lo]) * (seg - lo)
        nxt = centres[min(k + 1, along)]
        prv = centres[max(k - 1, 0)]
        tangent = Vector(nxt) - Vector(prv)
        outward = Vector((c[0], 0.0, c[2] - 0.025))
        side = tangent.cross(outward)
        side = side.normalized() if side.length > 1e-6 else Vector((1, 0, 0))
        if k > 0:
            length += (Vector(c) - Vector(centres[k - 1])).length
        for a in range(across + 1):
            off = (a / across - 0.5) * width
            verts.append(tuple(Vector(c) + side * off))
            uvs.append((off + 0.5, length))
            # Pinned on top of each shoulder (where a dupatta is usually pinned to the kameez or blouse) and
            # down the upper back behind it, so both ends hang down the back instead of sliding off sideways.
            seg_t = 1 / (len(points) - 1)
            left, right = shoulder_ts
            if left - 0.5 * seg_t < t < left + 0.02 or right - 0.02 < t < right + 0.5 * seg_t:
                pinned.add(len(verts) - 1)
    faces = []
    for k in range(along):
        for a in range(across):
            i = k * (across + 1) + a
            faces.append([i, i + 1, i + across + 2, i + across + 1])
    # Lay the strip on the clothes before simulating: each vertex moves to 8 mm off the outermost surface,
    # along a direction that is level around the torso and turns to straight down over the shoulders.
    trees = [bvh_of(c) for c in colliders]
    for i, v in enumerate(verts):
        x, y, z = v
        radial = Vector((x, 0.0, z - 0.03))
        radial = radial.normalized() if radial.length > 1e-6 else Vector((0, 0, 1))
        s_up = min(1.0, max(0.0, (y - 1.30) / 0.10))
        out = (radial * (1 - s_up) + Vector((0, 1, 0)) * s_up).normalized()
        start = Vector(v) + out * 0.5
        best = None
        for tree in trees:
            hit, _, _, dist = tree.ray_cast(B(*start), B(*(-out)) - B(0, 0, 0))
            if hit is not None and (best is None or dist < best[1]):
                best = (hit, dist)
        if best is not None:
            verts[i] = tuple(Vector(G(best[0])) + out * 0.008)
    obj = grid_object("GarmentDupatta", verts, faces, uvs, pinned)
    simulate(obj, frames, mass=0.15, tension=15.0, bending=0.5, distance=0.004)
    return obj


# --- pleats ------------------------------------------------------------------------------------

def pleats(meshes, _frames):
    dress = bake_world(meshes["GarmentDressMaxi"])
    tree = bvh_of(dress)
    folds, per_fold, rows = 7, 16, 70
    top, bottom, xc = 0.98, 0.14, 0.03
    verts, uvs = [], []
    for j in range(rows + 1):
        y = top - (top - bottom) * j / rows
        t = j / rows
        width = 0.10 + 0.16 * t ** 0.8
        depth = 0.008 + 0.012 * t
        flat = 0.0
        prev = None
        for i in range(folds * per_fold + 1):
            u = i / (folds * per_fold)
            x = xc + (u - 0.5) * width
            hit, _, _, _ = tree.ray_cast(B(x, y, 1.0), Vector((0, 1, 0)))
            zs = G(hit)[2] if hit is not None else 0.15
            phase = (u * folds) % 1.0
            zig = depth * (1 - abs(2 * phase - 1))
            v = (x, y, zs + 0.006 + zig)
            if prev is not None:
                flat += math.dist(v, prev)
            prev = v
            verts.append(v)
            uvs.append((flat, top - y))
    n = folds * per_fold + 1
    faces = [[j * n + i, j * n + i + 1, (j + 1) * n + i + 1, (j + 1) * n + i] for j in range(rows) for i in range(n - 1)]
    return grid_object("GarmentSariPleats", verts, faces, uvs, set())


def main():
    args = parse_args()
    meshes = load_mannequin(args.glb)
    build = {
        "pallu": pallu,
        "pleats": pleats,
        "dupatta": dupatta,
    }[args.piece]
    obj = build(meshes, args.frames)
    for name, o in meshes.items():
        o.hide_set(True)
    export_obj(obj, os.path.abspath(os.path.join(args.out, f"{args.piece}.obj")))


main()

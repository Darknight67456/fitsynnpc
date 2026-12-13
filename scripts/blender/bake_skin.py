"""Bakes the shared skin textures for the FitSync mannequins.

Run headless from the repo root (Blender 5.x):

    D:/Blender/blender.exe -b --factory-startup -P scripts/blender/bake_skin.py -- \
        --glb public/models/fashion-mannequin.glb --out public/textures/skin

Both mannequin GLBs use the MakeHuman HM08 UV layout, so one set of maps fits both.
Outputs (2048 px):
  skin_albedo.webp  neutral light skin; the app tints it per skin tone and undertone
  skin_normal.webp  tangent-space (OpenGL, +Y) skin grain, pores and creases
  skin_orm.webp     R = ambient occlusion, G = roughness, B = 0

Region masks (lips, nipples, ears, nose, cheeks, joints, fingertips) come from MakeHuman
targets and rig weights in .cache/mpfb2 (filled by scripts/buildMannequinGlb.mjs).
"""
import argparse
import gzip
import json
import os
import sys

import bpy
import numpy as np

BODY_VERTS = 13380


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--glb", default="public/models/fashion-mannequin.glb")
    p.add_argument("--mh", default=".cache/mpfb2")
    p.add_argument("--out", default="public/textures/skin")
    p.add_argument("--size", type=int, default=2048)
    p.add_argument("--samples", type=int, default=64)
    return p.parse_args(argv)


# ---------------------------------------------------------------- MakeHuman data

def load_base_mesh(path):
    """Body group of base.obj with original vertex indices and per-corner UVs."""
    verts, uvs, faces = [], [], []
    group = ""
    with open(path, encoding="utf8") as fh:
        for line in fh:
            if line.startswith("v "):
                verts.append([float(x) for x in line.split()[1:4]])
            elif line.startswith("vt "):
                uvs.append([float(x) for x in line.split()[1:3]])
            elif line.startswith("g "):
                group = line[2:].strip()
            elif line.startswith("f ") and group == "body":
                corners = [tok.split("/") for tok in line.split()[1:]]
                faces.append([(int(c[0]) - 1, int(c[1]) - 1) for c in corners])
    return np.array(verts, dtype=np.float32), np.array(uvs, dtype=np.float32), faces


def target_magnitude(mh, rel, count):
    path = os.path.join(mh, "targets", rel + ".target.gz")
    mag = np.zeros(count, dtype=np.float32)
    if not os.path.exists(path):
        print(f"  (missing target {rel}, mask left empty)")
        return mag
    with gzip.open(path, "rt", encoding="utf8") as fh:
        for line in fh:
            parts = line.split()
            if len(parts) < 4 or line.startswith("#"):
                continue
            i = int(parts[0])
            if i < count:
                mag[i] = np.linalg.norm([float(x) for x in parts[1:4]])
    top = np.percentile(mag[mag > 0], 95) if np.any(mag > 0) else 1.0
    return np.clip(mag / top, 0, 1)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def build_masks(mh, count):
    weights = json.load(open(os.path.join(mh, "rigs/standard/weights.game_engine_with_breast.json")))["weights"]
    face_weights = json.load(open(os.path.join(mh, "rigs/standard/weights.default.json")))["weights"]

    def w(*bones, table=weights):
        out = np.zeros(count, dtype=np.float32)
        for b in bones:
            for i, val in table.get(b, []):
                if i < count:
                    out[i] += val
        return out

    def blend(a, b):  # peaks where two bones share a vertex: the joint crease
        return np.clip(4 * a * b, 0, 1)

    t = lambda rel: target_magnitude(mh, rel, count)
    lips = smoothstep(0.12, 0.55, t("mouth/mouth-upperlip-volume-incr") + t("mouth/mouth-lowerlip-volume-incr"))
    nipples = smoothstep(0.08, 0.5, t("breast/nipple-size-incr") + 0.5 * t("breast/nipple-point-incr"))
    ears = smoothstep(0.05, 0.6, t("ears/l-ear-scale-incr") + t("ears/r-ear-scale-incr"))
    nose = smoothstep(0.2, 0.9, t("nose/nose-scale-depth-decr"))
    cheeks = smoothstep(0.15, 0.8, t("cheek/l-cheek-volume-incr") + t("cheek/r-cheek-volume-incr"))
    face_red = np.clip(0.9 * ears + 0.7 * nose + 0.55 * cheeks, 0, 1)

    joints = np.zeros(count, dtype=np.float32)
    for s in ("l", "r"):
        joints += blend(w(f"upperarm_{s}"), w(f"lowerarm_{s}"))  # elbows
        joints += blend(w(f"thigh_{s}"), w(f"calf_{s}"))  # knees
        joints += 0.8 * w(f"ball_{s}")  # toes
        for f in ("index", "middle", "ring", "pinky", "thumb"):
            joints += blend(w(f"hand_{s}"), w(f"{f}_01_{s}"))  # knuckles
            joints += 0.7 * blend(w(f"{f}_01_{s}"), w(f"{f}_02_{s}"))
            joints += 0.7 * blend(w(f"{f}_02_{s}"), w(f"{f}_03_{s}"))
    joints = np.clip(joints, 0, 1)
    tips = np.zeros(count, dtype=np.float32)
    for s in ("l", "r"):
        for f in ("index", "middle", "ring", "pinky", "thumb"):
            tips += w(f"{f}_03_{s}")
    tips = smoothstep(0.5, 1.0, np.clip(tips, 0, 1))

    # Eye corners and lid margins, where upper and lower lid weights meet: a soft lash shadow
    lash = np.zeros(count, dtype=np.float32)
    for s in ("L", "R"):
        lash += blend(w(f"orbicularis03.{s}", table=face_weights), w(f"orbicularis04.{s}", table=face_weights))
    lash = smoothstep(0.5, 1.0, np.clip(lash, 0, 1))

    return {
        "maskA": np.stack([lips, nipples, face_red], 1),
        "maskB": np.stack([joints, tips, lash], 1),
    }


# ---------------------------------------------------------------- Blender helpers

def new_image(name, size):
    if name in bpy.data.images:
        bpy.data.images.remove(bpy.data.images[name])
    img = bpy.data.images.new(name, size, size, alpha=False, float_buffer=True)
    img.colorspace_settings.name = "Non-Color"
    return img


def bake(obj, material, img, bake_type, margin=16, **kw):
    nodes = material.node_tree.nodes
    tex = nodes.get("BakeTarget") or nodes.new("ShaderNodeTexImage")
    tex.name = "BakeTarget"
    tex.image = img
    nodes.active = tex
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type=bake_type, margin=margin, use_clear=True, **kw)
    return np.array(img.pixels[:], dtype=np.float32).reshape(img.size[1], img.size[0], 4)[..., :3]


def fill_gaps(img, covered):
    """Fills texels outside the UV islands with a blur of the nearby island colours
    (pull-push), so mipmaps never mix in the black background and show seams."""
    levels = []
    colour, weight = img * covered[..., None], covered.astype(np.float32)
    while colour.shape[0] > 1:
        levels.append((colour, weight))
        h, w = colour.shape[0] // 2, colour.shape[1] // 2
        colour = colour[: h * 2, : w * 2].reshape(h, 2, w, 2, -1).sum((1, 3))
        weight = weight[: h * 2, : w * 2].reshape(h, 2, w, 2).sum((1, 3))
    filled = colour / np.maximum(weight, 1e-6)[..., None]
    for colour, weight in reversed(levels):
        up = np.repeat(np.repeat(filled, 2, 0), 2, 1)[: colour.shape[0], : colour.shape[1]]
        own = colour / np.maximum(weight, 1e-6)[..., None]
        filled = np.where((weight > 0)[..., None], own, up)
    return np.where(covered[..., None], img, filled)


def emission_material(name, build):
    mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(build(nt), emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])
    return mat


def make_base_object(verts, uvs, faces, masks):
    mesh = bpy.data.meshes.new("HM08Body")
    mesh.from_pydata(verts.tolist(), [], [[c[0] for c in f] for f in faces])
    uv_layer = mesh.uv_layers.new(name="UVMap")
    corner_uvs = [uvs[c[1]] for f in faces for c in f]
    uv_layer.data.foreach_set("uv", np.array(corner_uvs, dtype=np.float32).ravel())
    for name, values in masks.items():
        attr = mesh.color_attributes.new(name, "FLOAT_COLOR", "POINT")
        rgba = np.ones((len(verts), 4), dtype=np.float32)
        rgba[:, :3] = values[: len(verts)]
        attr.data.foreach_set("color", rgba.ravel())
    obj = bpy.data.objects.new("HM08Body", mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def import_body(glb):
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=glb)
    body = None
    for o in [o for o in bpy.context.scene.objects if o not in before]:
        if o.type == "MESH" and o.name.split(".")[0] == "MannequinBody":
            body = o
        elif o.type == "MESH" and o.name.split(".")[0] == "MannequinEyes":
            continue  # kept so the eyeballs occlude the sockets in the AO bake
        elif o.type == "MESH":
            bpy.data.objects.remove(o, do_unlink=True)
    return body


# ---------------------------------------------------------------- main

def main():
    args = parse_args()
    os.makedirs(args.out, exist_ok=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = args.samples
    if sc.world is None:
        sc.world = bpy.data.worlds.new("World")
    # AO reach in metres: skin creases only, so the hanging hands do not stain the thighs
    sc.world.light_settings.distance = 0.025

    verts, uvs, faces = load_base_mesh(os.path.join(args.mh, "3dobjs/base.obj"))
    masks = build_masks(args.mh, BODY_VERTS)
    base = make_base_object(verts[:BODY_VERTS], uvs, faces, masks)
    body = import_body(args.glb)
    size = args.size

    # 1. Region masks from the MakeHuman base mesh (same UV layout as the GLB body)
    baked = {}
    for name in ("maskA", "maskB"):
        def attr_node(nt, name=name):
            node = nt.nodes.new("ShaderNodeAttribute")
            node.attribute_name = name
            return node.outputs["Color"]
        mat = emission_material(name, attr_node)
        base.data.materials.clear()
        base.data.materials.append(mat)
        sc.cycles.samples = 4
        baked[name] = bake(base, mat, new_image(name, size), "EMIT")
    print("baked region masks")

    # 2. Procedural noise in body space (metres): blotches, mid variation, speckles
    def noise_node(nt):
        coord = nt.nodes.new("ShaderNodeTexCoord")
        comb = nt.nodes.new("ShaderNodeCombineColor")
        for i, (scale, detail) in enumerate(((5.0, 4.0), (45.0, 3.0), (260.0, 1.0))):
            n = nt.nodes.new("ShaderNodeTexNoise")
            n.inputs["Scale"].default_value = scale
            n.inputs["Detail"].default_value = detail
            nt.links.new(coord.outputs["Object"], n.inputs["Vector"])
            nt.links.new(n.outputs["Fac"], comb.inputs[i])
        return comb.outputs["Color"]
    mat = emission_material("Noise", noise_node)
    body.data.materials.clear()
    body.data.materials.append(mat)
    sc.cycles.samples = 4
    noise = bake(body, mat, new_image("noise", size), "EMIT")
    print("baked noise")

    # Which texels belong to the body (no margin), for filling the gaps between islands
    def white_node(nt):
        rgb = nt.nodes.new("ShaderNodeRGB")
        rgb.outputs["Color"].default_value = (1, 1, 1, 1)
        return rgb.outputs["Color"]
    white = emission_material("Coverage", white_node)
    body.data.materials.clear()
    body.data.materials.append(white)
    covered = bake(body, white, new_image("coverage", size), "EMIT", margin=0)[..., 0] > 0.5

    # 3. Ambient occlusion of the posed body
    ao_mat = bpy.data.materials.new("AO")
    body.data.materials.clear()
    body.data.materials.append(ao_mat)
    sc.cycles.samples = args.samples
    ao = bake(body, ao_mat, new_image("ao", size), "AO")[..., 0]
    print("baked AO")

    # 4. Tangent-space normal from a procedural skin height field
    skin = bpy.data.materials.new("SkinHeight")
    nt = skin.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    coord = nt.nodes.new("ShaderNodeTexCoord")
    pores = nt.nodes.new("ShaderNodeTexVoronoi")
    pores.feature = "SMOOTH_F1"
    pores.inputs["Scale"].default_value = 700.0
    grain = nt.nodes.new("ShaderNodeTexNoise")
    grain.inputs["Scale"].default_value = 180.0
    grain.inputs["Detail"].default_value = 6.0
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "FLOAT"
    mix.inputs["Factor"].default_value = 0.45
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.35
    bump.inputs["Distance"].default_value = 0.0004
    nt.links.new(coord.outputs["Object"], pores.inputs["Vector"])
    nt.links.new(coord.outputs["Object"], grain.inputs["Vector"])
    nt.links.new(pores.outputs["Distance"], mix.inputs["A"])
    nt.links.new(grain.outputs["Fac"], mix.inputs["B"])
    nt.links.new(mix.outputs["Result"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    body.data.materials.clear()
    body.data.materials.append(skin)
    sc.cycles.samples = 8
    normal = bake(body, skin, new_image("normal", size), "NORMAL", normal_space="TANGENT")
    print("baked normal")

    # 5. Compose albedo (sRGB values) and ORM
    lips, nipples, face_red = (baked["maskA"][..., i] for i in range(3))
    joints, tips, lash = (baked["maskB"][..., i] for i in range(3))
    blotch, mid, speck = (noise[..., i] for i in range(3))

    albedo = np.empty_like(noise)
    albedo[...] = np.array([0.93, 0.80, 0.72], dtype=np.float32)
    lerp = lambda a, b, t: a + (b - a) * t[..., None]
    redder = albedo * np.array([1.0, 0.84, 0.82], dtype=np.float32)
    albedo = lerp(albedo, redder, np.clip((blotch - 0.45) * 0.9, 0, 0.35))
    albedo *= (1 + (mid - 0.5) * 0.06)[..., None]
    albedo = lerp(albedo, albedo * np.array([1.0, 0.83, 0.8], dtype=np.float32), 0.45 * face_red + 0.45 * joints)
    albedo = lerp(albedo, np.array([0.80, 0.52, 0.50], dtype=np.float32), 0.85 * lips)
    # No nipple tint: a retail mannequin's chest is plain skin (the mask stays for reference).
    albedo = lerp(albedo, np.array([0.95, 0.84, 0.80], dtype=np.float32), 0.35 * tips)
    albedo = lerp(albedo, np.array([0.45, 0.32, 0.28], dtype=np.float32), 0.5 * lash)
    albedo *= (1 - 0.04 * smoothstep(0.62, 0.72, speck))[..., None]
    albedo *= (0.92 + 0.08 * ao)[..., None]
    albedo = np.clip(albedo, 0, 1)

    rough = 0.55 + (mid - 0.5) * 0.12 - 0.16 * lips - 0.07 * face_red
    orm = np.stack([ao, np.clip(rough, 0.25, 0.8), np.zeros_like(ao)], -1)

    for name, rgb, quality in (("skin_albedo", albedo, 90), ("skin_normal", normal, 95), ("skin_orm", orm, 90)):
        img = new_image(name, size)
        rgba = np.ones((size, size, 4), dtype=np.float32)
        rgba[..., :3] = fill_gaps(rgb, covered)
        img.pixels.foreach_set(rgba.ravel())
        img.file_format = "WEBP"
        path = os.path.abspath(os.path.join(args.out, name + ".webp"))
        img.save(filepath=path, quality=quality)
        print(f"wrote {path} ({os.path.getsize(path) / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()

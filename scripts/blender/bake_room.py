"""Paints the tileable fitting-room textures (plan 003) in Blender.

    D:/Blender/blender.exe -b --factory-startup -P scripts/blender/bake_room.py -- --out public/textures/room

Every map is painted with numpy from FFT-filtered noise, which is periodic, so each texture
tiles without a seam. Normal maps are tangent space, OpenGL style (green = up in the image),
which is what three.js expects. Tile sizes in metres are TILE_METRES in
src/modules/avatar/roomTextures.ts.
"""
import argparse
import os
import sys

import bpy
import numpy as np


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", default="public/textures/room")
    p.add_argument("--seed", type=int, default=3)
    return p.parse_args(argv)


def noise(rng, size, sx, sy=None):
    """Periodic noise with features about sx by sy pixels; zero mean, unit spread."""
    sy = sx if sy is None else sy
    f = np.fft.fftfreq(size)
    fy, fx = np.meshgrid(f, f, indexing="ij")
    spectrum = np.fft.fft2(rng.standard_normal((size, size)))
    spectrum *= np.exp(-2 * np.pi ** 2 * ((fx * sx) ** 2 + (fy * sy) ** 2))
    n = np.real(np.fft.ifft2(spectrum))
    return (n - n.mean()) / (n.std() + 1e-9)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def normal_from_height(h, strength):
    """Rows run top to bottom, so +v (image up) is the previous row."""
    du = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) / 2 * strength
    dv = (np.roll(h, 1, axis=0) - np.roll(h, -1, axis=0)) / 2 * strength
    n = np.stack([-du, -dv, np.ones_like(h)], axis=-1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * 0.5 + 0.5


def tint(base, *factors):
    colour = np.array(base, dtype=np.float64)
    out = np.ones(factors[0].shape + (3,)) * colour
    for f in factors:
        out = out * f[..., None]
    return np.clip(out, 0, 1)


def plaster(rng, size=1024):
    blotch = noise(rng, size, 110)
    medium = noise(rng, size, 18)
    strokes = noise(rng, size, 40, 6)  # trowel marks, mostly horizontal
    fine = noise(rng, size, 1.5)
    albedo = tint((0.88, 0.82, 0.74), 1 + 0.012 * blotch, 1 + 0.015 * medium + 0.004 * strokes)
    height = 0.6 * medium + 0.2 * strokes + 0.25 * fine
    return albedo, normal_from_height(height, 0.35)


def oak(rng, size=1024, boards=10):
    width = size / boards
    col = (np.arange(size) * boards) // size
    x_in = np.arange(size) - np.floor(col * width)
    rows = np.arange(size)
    # Two 0.8 m boards per column, ends staggered per column
    offsets = rng.integers(0, size // 2, boards)
    end_pos = (rows[:, None] - offsets[col][None, :]) % (size // 2)
    board_id = col[None, :] * 2 + ((rows[:, None] - offsets[col][None, :]) % size >= size // 2)
    board_tint = 1 + 0.06 * rng.standard_normal(boards * 2)
    grain = noise(rng, size, 1.2, 70)
    figure = noise(rng, size, 6, 200)
    gap_side = (x_in < 2) | (x_in >= width - 1)
    gap_end = (end_pos < 2)
    gap = (gap_side[None, :] | gap_end).astype(np.float64)
    albedo = tint((0.78, 0.64, 0.47), board_tint[board_id], 1 + 0.05 * grain + 0.04 * figure, 1 - 0.55 * gap)
    height = 0.4 * grain - 3.0 * gap
    return albedo, normal_from_height(height, 0.5)


def walnut(rng, size=512):
    grain = noise(rng, size, 60, 1.0)  # streaks along the width of the furniture
    figure = noise(rng, size, 200, 5)
    pores = noise(rng, size, 12, 0.7)
    return tint((0.42, 0.27, 0.16), 1 + 0.09 * grain + 0.08 * figure, 1 - 0.05 * smoothstep(1.2, 2.4, pores))


def rug(rng, size=512, cell=16):
    y, x = np.mgrid[0:size, 0:size]
    checker = ((x // cell + y // cell) % 2).astype(np.float64)
    across = 0.5 + 0.5 * np.cos(2 * np.pi * y / 4)  # threads running along u
    along = 0.5 + 0.5 * np.cos(2 * np.pi * x / 4)  # threads running along v
    weave = checker * across + (1 - checker) * along
    slub = noise(rng, size, 30)
    albedo = tint((0.92, 0.89, 0.83), 0.94 + 0.08 * weave, 1 + 0.02 * slub)
    return albedo, normal_from_height(2.0 * weave + 0.2 * slub, 0.6)


def stone(rng, size=512):
    bands = noise(rng, size, 160, 10)  # soft horizontal layers
    cloud = noise(rng, size, 40)
    pits = smoothstep(2.2, 2.9, noise(rng, size, 2.0, 1.2))
    albedo = tint((0.86, 0.82, 0.75), 1 + 0.04 * bands + 0.02 * cloud, 1 - 0.35 * pits)
    height = 0.3 * cloud - 2.5 * pits
    return albedo, normal_from_height(height, 0.4)


def save(name, rgb, out, quality):
    size = rgb.shape[0]
    img = bpy.data.images.new(name, size, size, alpha=False, float_buffer=True)
    img.colorspace_settings.name = "Non-Color"  # values are written as they are
    rgba = np.ones((size, size, 4), dtype=np.float32)
    rgba[..., :3] = np.flipud(rgb)  # Blender stores the bottom row first
    img.pixels.foreach_set(rgba.ravel())
    img.file_format = "WEBP"
    path = os.path.abspath(os.path.join(out, f"{name}.webp"))
    img.save(filepath=path, quality=quality)
    print(f"wrote {path} ({os.path.getsize(path) / 1e3:.0f} KB)")


def main():
    args = parse_args()
    os.makedirs(args.out, exist_ok=True)
    rng = np.random.default_rng(args.seed)
    for name, (albedo, normal) in (("plaster", plaster(rng)), ("oak", oak(rng)), ("rug", rug(rng)), ("stone", stone(rng))):
        save(f"{name}_albedo", albedo, args.out, 88)
        save(f"{name}_normal", normal, args.out, 92)
    save("walnut_albedo", walnut(rng), args.out, 88)


if __name__ == "__main__":
    main()

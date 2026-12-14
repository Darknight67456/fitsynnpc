"""Paints the tileable fabric normal maps (plan 004) in Blender.

    D:/Blender/blender.exe -b --factory-startup -P scripts/blender/bake_fabric.py -- --out public/textures/fabric

Each weave is a height field built from periodic functions (every period divides the image size)
and FFT-filtered noise, so every map tiles without a seam. Normal maps are tangent space, OpenGL
style (green = up in the image), as three.js expects. The colour comes from the garment, so there
are no albedo maps. Tile sizes in metres are FABRIC_TILE_METRES in src/modules/avatar/fabric.ts.
"""
import argparse
import os
import sys

import bpy
import numpy as np


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", default="public/textures/fabric")
    p.add_argument("--seed", type=int, default=4)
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


def normal_from_height(h, strength):
    """Rows run top to bottom, so +v (image up) is the previous row."""
    du = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) / 2 * strength
    dv = (np.roll(h, 1, axis=0) - np.roll(h, -1, axis=0)) / 2 * strength
    n = np.stack([-du, -dv, np.ones_like(h)], axis=-1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n * 0.5 + 0.5


def grid(size):
    y, x = np.mgrid[0:size, 0:size].astype(np.float64)
    return x, y


def stitches(size, across, down):
    """Knitted V stitches: `across` columns of `down` stacked Vs, each leg a soft ridge."""
    x, y = grid(size)
    s = (x * across / size) % 1.0
    t = (y * down / size) % 1.0
    leg = np.abs(np.abs(s - 0.5) - (0.38 - 0.3 * t))  # legs meet at the bottom: a V
    ridge = np.exp(-((leg / 0.11) ** 2)) * np.sin(np.pi * t) ** 0.6  # fades at row ends: no step
    column_gap = 1 - 0.5 * np.exp(-((np.minimum(s, 1 - s) / 0.05) ** 2))
    return ridge * column_gap


def jersey(rng, size=512):
    h = stitches(size, 8, 10) + 0.08 * noise(rng, size, 1.2)
    return normal_from_height(h, 3.0)


def twill(rng, size=512):
    x, y = grid(size)
    ribs = np.cos(2 * np.pi * (x + y) / 8)  # 45 degrees, one rib every 8 px
    threads = 0.35 * np.cos(2 * np.pi * x / 4)
    h = 0.5 * ribs + 0.15 * threads + 0.1 * noise(rng, size, 1.5)
    return normal_from_height(h, 2.2)


def denim(rng, size=512):
    x, y = grid(size)
    ribs = np.cos(2 * np.pi * (2 * x + y) / 16)  # steeper 3/1 twill
    slub = 0.25 * noise(rng, size, 1.0, 40)  # uneven yarn along the warp
    h = 0.55 * ribs + slub + 0.1 * noise(rng, size, 1.2)
    return normal_from_height(h, 2.6)


def knit(rng, size=512):
    x, _ = grid(size)
    cable_gap = 1 - 0.7 * np.exp(-((((x * 4 / size) % 1.0) - 0.0) / 0.04) ** 2)
    cable_gap *= 1 - 0.7 * np.exp(-(((1 - (x * 4 / size) % 1.0)) / 0.04) ** 2)
    h = 1.4 * stitches(size, 8, 8) * cable_gap + 0.1 * noise(rng, size, 2.0)
    return normal_from_height(h, 2.4)


def linen(rng, size=512):
    x, y = grid(size)
    weave = np.cos(2 * np.pi * x / 8) * np.cos(2 * np.pi * y / 8)  # plain over-under
    slubs = np.clip(noise(rng, size, 25, 2.5) - 1.4, 0, None) + np.clip(noise(rng, size, 2.5, 25) - 1.4, 0, None)
    h = 0.45 * weave + 0.35 * slubs + 0.1 * noise(rng, size, 1.5)
    return normal_from_height(h, 2.2)


def silk(rng, size=512):
    x, y = grid(size)
    weave = np.cos(2 * np.pi * x / 4) * np.cos(2 * np.pi * y / 4)
    h = 0.3 * weave + 0.08 * noise(rng, size, 30)
    return normal_from_height(h, 1.2)


def leather(rng, size=512):
    n = noise(rng, size, 2.6)
    creases = np.exp(-((n / 0.2) ** 2))  # zero crossings make a cellular pebble pattern
    pebbles = np.clip(n, 0, None) ** 0.5 + np.clip(-n, 0, None) ** 0.5
    pores = noise(rng, size, 0.8)
    h = 0.6 * pebbles - 0.5 * creases + 0.06 * pores
    return normal_from_height(h, 1.6)


def folds(rng, size=1024):
    """Soft compression folds: wavy horizontal ridges that fade, merge and part.

    The tile is 0.25 m, so ridges every 128-171 px are 3-4 cm apart."""
    x, y = grid(size)
    warp = 45 * noise(rng, size, 140)
    h = np.zeros((size, size))
    for count, weight in ((6, 1.0), (8, 0.7), (7, 0.5)):
        phase = rng.uniform(0, 2 * np.pi)
        wave = 0.5 + 0.5 * np.sin(2 * np.pi * count * (y + warp) / size + phase)
        amplitude = np.clip(0.55 + 0.45 * noise(rng, size, 90), 0, 1)
        h += weight * amplitude * wave ** 2
    return normal_from_height(h, 9.0)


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
    tilt = np.degrees(np.arccos(np.clip(rgb[..., 2] * 2 - 1, -1, 1)))
    print(f"wrote {path} ({os.path.getsize(path) / 1e3:.0f} KB, mean tilt {tilt.mean():.0f} deg, max {tilt.max():.0f})")


def main():
    args = parse_args()
    os.makedirs(args.out, exist_ok=True)
    rng = np.random.default_rng(args.seed)
    for name, paint in (("jersey", jersey), ("twill", twill), ("denim", denim), ("knit", knit),
                        ("linen", linen), ("silk", silk), ("leather", leather), ("folds", folds)):
        save(f"{name}_normal", paint(rng), args.out, 90)


if __name__ == "__main__":
    main()

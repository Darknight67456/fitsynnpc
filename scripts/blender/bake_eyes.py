"""Paints the eye texture for MannequinEyes (iris, pupil, sclera) in Blender.

    D:/Blender/blender.exe -b --factory-startup -P scripts/blender/bake_eyes.py -- --out public/textures/skin

The eyeball UVs are a front planar projection (buildEyesMesh in scripts/buildMannequinGlb.mjs):
the pupil is at u = v = 0.5 and a point at angle t from the gaze direction sits at a UV
distance of sin(t) / UV_SCALE. The iris edge is at 30 degrees.
"""
import argparse
import os
import sys

import bpy
import numpy as np

UV_SCALE = 2.2  # keep equal to EYE_UV.scale in buildMannequinGlb.mjs
IRIS = np.sin(np.radians(30)) / UV_SCALE
PUPIL = IRIS * 0.36


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", default="public/textures/skin")
    p.add_argument("--size", type=int, default=1024)
    p.add_argument("--seed", type=int, default=7)
    return p.parse_args(argv)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def periodic_noise(rng, count, smooth):
    """Random values around a circle, blurred so neighbours are related."""
    values = rng.random(count)
    kernel = np.exp(-0.5 * (np.arange(-3 * smooth, 3 * smooth + 1) / smooth) ** 2)
    padded = np.concatenate([values[-len(kernel):], values, values[: len(kernel)]])
    blurred = np.convolve(padded, kernel / kernel.sum(), mode="same")[len(kernel): -len(kernel)]
    return (blurred - blurred.min()) / (blurred.max() - blurred.min() + 1e-6)


def paint(size, rng):
    v, u = (np.mgrid[0:size, 0:size] + 0.5) / size  # rows run top to bottom, like glTF v
    du, dv = u - 0.5, v - 0.5
    d = np.hypot(du, dv)
    angle = (np.arctan2(dv, du) + np.pi) / (2 * np.pi)  # 0..1 around the pupil
    t = np.clip((d - PUPIL) / (IRIS - PUPIL), 0, 1)  # 0 at the pupil edge, 1 at the limbus

    # Iris: radial fibres (fine and coarse), a lighter collarette ring, darker limbal ring
    fine = periodic_noise(rng, 2048, 2.0)
    coarse = periodic_noise(rng, 512, 3.0)
    twist = angle + 0.004 * np.sin(t * 9.0)
    fibres = 0.6 * np.interp(twist * 2048, np.arange(2048), fine, period=2048) + \
        0.4 * np.interp(twist * 512, np.arange(512), coarse, period=512)
    dark = np.array([0.12, 0.065, 0.03])
    light = np.array([0.34, 0.19, 0.08])
    iris = dark + (light - dark) * (0.35 + 0.65 * fibres)[..., None] * (0.55 + 0.45 * (1 - t))[..., None]
    collarette = np.exp(-((t - 0.32) / 0.07) ** 2)
    iris += np.array([0.10, 0.07, 0.025]) * collarette[..., None] * fibres[..., None]
    iris *= (1 - 0.55 * smoothstep(0.78, 1.0, t))[..., None]  # limbal ring

    # Sclera: warm white, slightly pinker towards the corners, faint vessels
    vessels = periodic_noise(rng, 360, 1.2)
    vessel = smoothstep(0.82, 0.95, np.interp(angle * 360, np.arange(360), vessels, period=360))
    sclera = np.array([0.91, 0.87, 0.83]) * np.ones_like(iris)
    edge = smoothstep(IRIS * 1.3, 0.45, d)
    sclera = sclera * (1 - 0.03 * edge)[..., None] + np.array([0.02, 0.0, -0.005]) * edge[..., None]
    sclera = sclera * (1 - 0.15 * (vessel * edge)[..., None] * np.array([0.0, 0.7, 0.7]))

    colour = sclera + (iris - sclera) * (1 - smoothstep(IRIS - 0.006, IRIS + 0.006, d))[..., None]
    pupil = 1 - smoothstep(PUPIL - 0.004, PUPIL + 0.004, d)
    colour = colour + (np.array([0.012, 0.01, 0.01]) - colour) * pupil[..., None]
    return np.clip(colour, 0, 1)


def main():
    args = parse_args()
    os.makedirs(args.out, exist_ok=True)
    colour = paint(args.size, np.random.default_rng(args.seed))
    img = bpy.data.images.new("eye_albedo", args.size, args.size, alpha=False, float_buffer=True)
    img.colorspace_settings.name = "Non-Color"  # values above are already sRGB
    rgba = np.ones((args.size, args.size, 4), dtype=np.float32)
    rgba[..., :3] = np.flipud(colour)  # Blender stores the bottom row first
    img.pixels.foreach_set(rgba.ravel())
    img.file_format = "WEBP"
    path = os.path.abspath(os.path.join(args.out, "eye_albedo.webp"))
    img.save(filepath=path, quality=92)
    print(f"wrote {path} ({os.path.getsize(path) / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()

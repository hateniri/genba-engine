#!/usr/bin/env python3
"""Deterministic source arrays for the E57 spike fixtures.

Writes, per scan, a raw binary file of float64 records:
  x, y, z, red, green, blue (0..1, NaN when absent), intensity (NaN when absent),
  return_index, return_count, timestamp (NaN when absent)
plus manifest.json describing scans, poses, declared intensity limits and flags,
and truth.npz with the merged world points and per-point attributes.
"""
import json
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
FIX = HERE / "fixtures"
TRUTH = HERE / "truth"
FIX.mkdir(exist_ok=True)
TRUTH.mkdir(exist_ok=True)


def scan_array(rng, count, center, spread):
    pts = center + (rng.random((count, 3)) * 2 - 1) * spread
    return pts


def pack(path, pts, colors=None, intensity=None, ret_idx=None, ret_cnt=None, stamps=None):
    n = len(pts)
    rec = np.full((n, 11), np.nan, dtype=np.float64)
    rec[:, 0:3] = pts
    if colors is not None:
        rec[:, 3:6] = colors / 65535.0
    if intensity is not None:
        rec[:, 6] = intensity
    if ret_idx is not None:
        rec[:, 7] = ret_idx
        rec[:, 8] = ret_cnt
    if stamps is not None:
        rec[:, 9] = stamps
    rec[:, 10] = np.arange(n)
    rec.tofile(path)
    return n


rng = np.random.default_rng(20261121)

# --- Scan A: full attributes, declared intensity range [0, 10000], raw in [1000, 5000]
a_pts = scan_array(rng, 1000, np.array([100.25, 200.5, 30.75]), np.array([5.0, 4.0, 2.0]))
a_col = rng.integers(0, 65536, size=(1000, 3)).astype(np.float64)
a_int = 1000.0 + rng.random(1000) * 4000.0
a_ri = rng.integers(0, 3, size=1000).astype(np.float64)
a_rc = np.full(1000, 3.0)
a_ts = 500_000_000.0 + np.arange(1000) * 0.0013

# --- Scan B: local frame, pose translation (10, 0, 0); colors + intensity
b_local = scan_array(rng, 700, np.array([0.0, 0.0, 10.0]), np.array([3.0, 3.0, 1.5]))
b_col = rng.integers(0, 65536, size=(700, 3)).astype(np.float64)
b_int = 2000.0 + rng.random(700) * 2000.0
b_ri = np.zeros(700)
b_rc = np.ones(700)
b_ts = 500_100_000.0 + np.arange(700) * 0.0011

# --- Scan C: no color
c_pts = scan_array(rng, 500, np.array([-40.0, 60.0, 5.0]), np.array([4.0, 4.0, 1.0]))
c_int = 500.0 + rng.random(500) * 4000.0

# --- Scan D: no intensity
d_pts = scan_array(rng, 500, np.array([300.0, -80.0, 12.0]), np.array([4.0, 3.0, 2.0]))
d_col = rng.integers(0, 65536, size=(500, 3)).astype(np.float64)

# --- Scan E: intensity without declared limits, fractional raw values
e_pts = scan_array(rng, 600, np.array([50.0, 50.0, 50.0]), np.array([6.0, 6.0, 3.0]))
e_int = 123.5 + rng.random(600) * (987.25 - 123.5)

# --- Scan F: spherical only. range/azimuth/elevation for known cartesian points.
f_cart = scan_array(rng, 400, np.array([20.0, 15.0, 8.0]), np.array([3.0, 3.0, 1.0]))
f_r = np.linalg.norm(f_cart, axis=1)
f_az = np.arctan2(f_cart[:, 1], f_cart[:, 0])
f_el = np.arcsin(f_cart[:, 2] / f_r)

pack(FIX / "scanA.bin", a_pts, a_col, a_int, a_ri, a_rc, a_ts)
pack(FIX / "scanB.bin", b_local, b_col, b_int, b_ri, b_rc, b_ts)
pack(FIX / "scanC.bin", c_pts, None, c_int)
pack(FIX / "scanD.bin", d_pts, d_col, None)
pack(FIX / "scanE.bin", e_pts, None, e_int)
np.savez(TRUTH / "spherical_truth.npz", cartesian=f_cart)

manifest = {
    "record_fields": ["x", "y", "z", "red", "green", "blue", "intensity",
                      "return_index", "return_count", "timestamp", "index"],
    "fixtures": {
        "two-scans": {
            "intensity_limits": [0.0, 10000.0],
            "scans": [
                {"name": "AlphaScan", "bin": "scanA.bin", "points": 1000,
                 "translation": [0.0, 0.0, 0.0], "color": True, "intensity": True},
                {"name": "BetaScan", "bin": "scanB.bin", "points": 700,
                 "translation": [10.0, 0.0, 0.0], "color": True, "intensity": True},
            ],
        },
        "no-color": {
            "intensity_limits": [0.0, 9000.0],
            "scans": [{"name": "NoColorScan", "bin": "scanC.bin", "points": 500,
                       "translation": [0.0, 0.0, 0.0], "color": False, "intensity": True}],
        },
        "no-intensity": {
            "intensity_limits": None,
            "scans": [{"name": "NoIntensityScan", "bin": "scanD.bin", "points": 500,
                       "translation": [0.0, 0.0, 0.0], "color": True, "intensity": False}],
        },
        "no-declared-range": {
            "intensity_limits": None,
            "scans": [{"name": "NoLimitsScan", "bin": "scanE.bin", "points": 600,
                       "translation": [0.0, 0.0, 0.0], "color": False, "intensity": True}],
        },
    },
}
(FIX / "manifest.json").write_text(json.dumps(manifest, indent=1))

# Merged truth for two-scans (world coordinates after poses)
b_world = b_local + np.array([10.0, 0.0, 0.0])
np.savez(TRUTH / "two-scans.npz",
         xyz=np.vstack([a_pts, b_world]),
         rgb=np.vstack([a_col, b_col]),
         intensity=np.concatenate([a_int, b_int]),
         intensity_limits=np.array([0.0, 10000.0]),
         scan_counts=np.array([1000, 700]))
np.savez(TRUTH / "no-color.npz", xyz=c_pts, intensity=c_int,
         intensity_limits=np.array([0.0, 9000.0]), scan_counts=np.array([500]))
np.savez(TRUTH / "no-intensity.npz", xyz=d_pts, rgb=d_col, scan_counts=np.array([500]))
np.savez(TRUTH / "no-declared-range.npz", xyz=e_pts, intensity=e_int,
         scan_counts=np.array([600]))
print("truth written")

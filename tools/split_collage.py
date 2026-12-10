#!/usr/bin/env python3
"""Split a collage of YouTube thumbnails into individual tiles.

Usage:
    python3 tools/split_collage.py <input> <outdir>

Writes tile_1.jpg ... tile_N.jpg into <outdir> in reading order (top-to-bottom,
left-to-right) and prints each tile's box (left, top, right, bottom; right and
bottom exclusive) and aspect ratio.

How it works
------------
1. Candidate gutter/background colours are collected from the image border and
   from rows/columns that are almost a single flat colour.
2. For every candidate colour and a few "mostly background" thresholds, the
   image is cut with an XY-cut: rows that are mostly background separate
   horizontal bands; within each band, columns that are mostly background
   separate tiles.  Every resulting rectangle is scored by how close it is to
   16:9, and the segmentation with the best set of ~16:9 rectangles wins.
3. Rectangle edges are snapped to the strongest straight edge nearby (after the
   profiles were smoothed to tolerate JPEG noise), which removes thin slivers of
   gutter and restores edges that noise pushed around.
4. Rectangles that are not ~16:9 (e.g. a caption band such as
   「ご依頼受付中です」) or that are too small are dropped.
5. If no gutter was found, an equal-grid fallback tries 2x2, 1x2, 2x1, 3x1 and
   1x3 splits and keeps one only if the resulting tiles are ~16:9 and there is a
   visible straight seam on the split lines.
Nothing is upscaled; tiles are saved as JPEG quality 92.
"""
import os
import sys

import numpy as np
from PIL import Image

AR_MIN, AR_MAX = 1.6, 1.95
TARGET_AR = 16 / 9
MIN_TILE_FRAC = 0.12      # tile side must be at least this fraction of the image side
SMOOTH_K = 3              # profile smoothing (odd)
SNAP_RADIUS = 8           # px to search for a strong edge around a detected edge
JPEG_QUALITY = 92


# ---------------------------------------------------------------- helpers
def runs_1d(b):
    out, inn = [], False
    for i, v in enumerate(b):
        if v and not inn:
            s, inn = i, True
        if not v and inn:
            out.append((s, i)); inn = False
    if inn:
        out.append((s, len(b)))
    return out


def smooth(p, k=SMOOTH_K):
    if k <= 1:
        return p
    pad = k // 2
    pp = np.pad(p, (pad, pad), mode="edge")
    return np.convolve(pp, np.ones(k) / k, mode="valid")[: len(p)]


def content_segments(prof, bg_thr, min_sep):
    """Segments of a profile that are NOT mostly background.
    Mostly-background runs shorter than min_sep that lie between content are
    ignored (noise)."""
    bg = prof < bg_thr
    for s, e in runs_1d(bg):
        if (e - s) < min_sep and s > 0 and e < len(bg):
            bg[s:e] = False
    return runs_1d(~bg)


def dominant_colors_of_pixels(px, q=8, top=2, min_share=0.05):
    qq = (px // q).astype(np.int32)
    key = qq[:, 0] * 4096 + qq[:, 1] * 64 + qq[:, 2]
    cnt = np.bincount(key)
    order = np.argsort(-cnt)[:top]
    res = []
    for k in order:
        share = cnt[k] / len(px)
        if share < min_share:
            continue
        sel = key == k
        res.append((np.median(px[sel], 0), share))
    return res


def line_uniformity(a, axis, tol):
    """For each row (axis=0) / column (axis=1): share of pixels close to the
    line's median colour, and that median colour."""
    n = a.shape[axis]
    shares = np.zeros(n)
    meds = np.zeros((n, 3))
    for i in range(n):
        px = a[i] if axis == 0 else a[:, i]
        med = np.median(px, 0)
        shares[i] = (np.abs(px - med).max(1) <= tol).mean()
        meds[i] = med
    return shares, meds


def candidate_bg_colors(a):
    H, W, _ = a.shape
    cands = []
    b = max(2, min(H, W) // 200)
    border = np.concatenate([
        a[:b].reshape(-1, 3), a[-b:].reshape(-1, 3),
        a[:, :b].reshape(-1, 3), a[:, -b:].reshape(-1, 3)])
    for col, share in dominant_colors_of_pixels(border, top=2, min_share=0.15):
        cands.append((col, "border", share))
    # uniform rows / columns anywhere
    for axis in (0, 1):
        shares, meds = line_uniformity(a, axis, tol=8)
        for s, e in runs_1d(shares > 0.9):
            if e - s < 3:
                continue
            mid = (s + e) // 2
            cands.append((meds[mid], "uniform-line", float(shares[mid])))
    # dedupe similar colours
    uniq = []
    for col, src, share in cands:
        if any(np.abs(col - u[0]).max() <= 10 for u in uniq):
            continue
        uniq.append((col, src, share))
    return uniq


def transition_profile(a, axis):
    """Mean colour change between consecutive rows (axis=0) / cols (axis=1)."""
    if axis == 0:
        d = np.sqrt(((a[1:] - a[:-1]) ** 2).sum(2))
    else:
        d = np.sqrt(((a[:, 1:] - a[:, :-1]) ** 2).sum(2))
    return d.mean(1 if axis == 0 else 0)


def snap_edge(trans, pos, lo, hi, radius=SNAP_RADIUS):
    """Snap boundary `pos` (between index pos-1 and pos) to the strongest
    transition within +-radius, restricted to (lo, hi)."""
    n = len(trans)  # transition i is between i and i+1 -> boundary i+1
    best, best_val = pos, -1.0
    for b in range(pos - radius, pos + radius + 1):
        if b <= lo or b >= hi or b - 1 < 0 or b - 1 >= n:
            continue
        v = trans[b - 1]
        if v > best_val:
            best, best_val = b, v
    # only move if the candidate edge is clearly stronger than at pos
    cur = trans[pos - 1] if 0 < pos <= n else 0.0
    if best_val > max(cur * 1.5, cur + 8):
        return best
    return pos


def aspect_score(w, h):
    if w <= 0 or h <= 0:
        return 0.0
    ar = w / h
    if ar < AR_MIN or ar > AR_MAX:
        return 0.0
    return float(np.exp(-((np.log(ar / TARGET_AR)) / 0.08) ** 2))


# ---------------------------------------------------------------- XY-cut
def xycut(fg, row_thr, min_sep):
    H, W = fg.shape
    r = smooth(fg.mean(1))
    bands = content_segments(r, row_thr, min_sep)
    rects = []
    for (y0, y1) in bands:
        c = smooth(fg[y0:y1].mean(0))
        cols = content_segments(c, row_thr, min_sep)
        for (x0, x1) in cols:
            # tighten the band vertically to this column's content
            rr = smooth(fg[:, x0:x1].mean(1))
            sub = content_segments(rr, row_thr, min_sep)
            yy0, yy1 = y0, y1
            best = None
            for (s, e) in sub:
                ov = min(e, y1) - max(s, y0)
                if ov > 0 and (best is None or ov > best[0]):
                    best = (ov, max(s, y0), min(e, y1))
            if best:
                yy0, yy1 = best[1], best[2]
            rects.append((x0, yy0, x1, yy1))
    return rects


def filter_tiles(rects, W, H):
    keep = []
    for (x0, y0, x1, y1) in rects:
        w, h = x1 - x0, y1 - y0
        if w < MIN_TILE_FRAC * W or h < MIN_TILE_FRAC * H:
            continue
        if aspect_score(w, h) <= 0:
            continue
        keep.append((x0, y0, x1, y1))
    # remove duplicates
    out = []
    for r in keep:
        if r not in out:
            out.append(r)
    return out


def overlap(a, b):
    ix = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    if inter == 0:
        return 0.0
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua


def dedupe_overlaps(rects):
    rects = sorted(rects, key=lambda r: -(r[2] - r[0]) * (r[3] - r[1]))
    out = []
    for r in rects:
        if all(overlap(r, o) < 0.3 for o in out):
            out.append(r)
    return out


def reading_order(rects):
    if not rects:
        return []
    rects = sorted(rects, key=lambda r: (r[1], r[0]))
    rows = []
    for r in rects:
        placed = False
        for row in rows:
            ry0 = min(x[1] for x in row); ry1 = max(x[3] for x in row)
            ov = min(ry1, r[3]) - max(ry0, r[1])
            if ov > 0.5 * min(ry1 - ry0, r[3] - r[1]):
                row.append(r); placed = True; break
        if not placed:
            rows.append([r])
    rows.sort(key=lambda row: min(x[1] for x in row))
    out = []
    for row in rows:
        out.extend(sorted(row, key=lambda r: r[0]))
    return out


def validate_solution(a, tiles, bg, tol=12):
    """Check a multi-tile gutter solution:
    - tiles have similar sizes
    - tiles sit on a regular grid (shared row/column boundaries)
    - the gaps between tiles (inside their union box) are gutter colour
    Returns (ok, info)."""
    H, W, _ = a.shape
    if len(tiles) < 2:
        return False, "single"
    ws = [t[2] - t[0] for t in tiles]
    hs = [t[3] - t[1] for t in tiles]
    uni = max(max(ws) / min(ws), max(hs) / min(hs))
    if uni > 1.12:
        return False, f"uneven sizes {uni:.2f}"
    # regular grid: boundaries cluster
    tolpx = max(4, int(0.01 * max(W, H)))
    def clusters(vals):
        vals = sorted(vals)
        groups = [[vals[0]]]
        for v in vals[1:]:
            if v - groups[-1][-1] <= tolpx:
                groups[-1].append(v)
            else:
                groups.append([v])
        return groups
    lefts = clusters([t[0] for t in tiles])
    rights = clusters([t[2] for t in tiles])
    tops = clusters([t[1] for t in tiles])
    bots = clusters([t[3] for t in tiles])
    ncols, nrows = len(lefts), len(tops)
    if ncols != len(rights) or nrows != len(bots):
        return False, "irregular grid"
    if ncols * nrows != len(tiles):
        return False, f"grid {nrows}x{ncols} != {len(tiles)} tiles"
    bgmask = np.sqrt(((a - bg) ** 2).sum(2)) <= tol
    X0 = min(t[0] for t in tiles); Y0 = min(t[1] for t in tiles)
    X1 = max(t[2] for t in tiles); Y1 = max(t[3] for t in tiles)
    cover = np.zeros((H, W), bool)
    for x0, y0, x1, y1 in tiles:
        cover[y0:y1, x0:x1] = True
    gap = np.zeros((H, W), bool)
    gap[Y0:Y1, X0:X1] = True
    gap &= ~cover
    gap_bg = float(bgmask[gap].mean()) if gap.any() else 0.0
    if gap_bg < 0.75:
        return False, f"gaps not gutter ({gap_bg:.2f})"
    return True, f"grid {nrows}x{ncols} gap_bg {gap_bg:.2f}"


def gutter_segmentation(a):
    H, W, _ = a.shape
    min_sep = max(3, int(round(min(H, W) * 0.004)))
    best = None
    seen = set()
    for col, src, share in candidate_bg_colors(a):
        d = np.sqrt(((a - col) ** 2).sum(2))
        for ctol in (6, 10):
            fg = d > ctol
            for thr in (0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.85):
                rects = xycut(fg, thr, min_sep)
                tiles = dedupe_overlaps(filter_tiles(rects, W, H))
                key0 = tuple(sorted(tiles))
                if len(tiles) < 2 or key0 in seen:
                    continue
                seen.add(key0)
                ok, why = validate_solution(a, tiles, col)
                if not ok:
                    continue
                score = sum(aspect_score(x1 - x0, y1 - y0) for x0, y0, x1, y1 in tiles)
                area = sum((x1 - x0) * (y1 - y0) for x0, y0, x1, y1 in tiles) / (W * H)
                key = (len(tiles), round(score, 3), round(area, 3))
                if best is None or key > best[0]:
                    best = (key, tiles, (col, ctol, thr, why))
    if best is None:
        return [], None
    return best[1], best[2]


# ---------------------------------------------------------------- fallback
def seam_strength(a, pos, axis, span=None):
    """Fraction of the line where pixels on both sides of boundary `pos`
    differ clearly. axis=0 -> horizontal boundary between rows pos-1,pos."""
    if axis == 0:
        A, B = a[max(pos - 2, 0):pos], a[pos:pos + 2]
        if len(A) == 0 or len(B) == 0:
            return 0.0
        d = np.sqrt(((np.median(A, 0) - np.median(B, 0)) ** 2).sum(-1))
    else:
        A, B = a[:, max(pos - 2, 0):pos], a[:, pos:pos + 2]
        if A.shape[1] == 0 or B.shape[1] == 0:
            return 0.0
        d = np.sqrt(((np.median(A, 1) - np.median(B, 1)) ** 2).sum(-1))
    d = np.convolve(d, np.ones(3) / 3, mode="same")
    return float((d > 20).mean())


def fallback_equal_grid(a):
    H, W, _ = a.shape
    options = [("2x2", 2, 2), ("1x2", 1, 2), ("2x1", 2, 1), ("3x1", 3, 1), ("1x3", 1, 3)]
    best = None
    for name, nr, nc in options:
        tw, th = W / nc, H / nr
        s = aspect_score(tw, th)
        if s <= 0:
            continue
        seams = []
        for i in range(1, nc):
            seams.append(seam_strength(a, int(round(W * i / nc)), 1))
        for i in range(1, nr):
            seams.append(seam_strength(a, int(round(H * i / nr)), 0))
        seam = min(seams) if seams else 0.0
        if seam < 0.35:
            continue
        tiles = []
        for r in range(nr):
            for c in range(nc):
                tiles.append((int(round(W * c / nc)), int(round(H * r / nr)),
                              int(round(W * (c + 1) / nc)), int(round(H * (r + 1) / nr))))
        key = (round(s, 3), round(seam, 3))
        if best is None or key > best[0]:
            best = (key, tiles, name)
    if best is None:
        return [(0, 0, W, H)], "single"
    return best[1], best[2]


# ---------------------------------------------------------------- main
def split(path):
    im = Image.open(path).convert("RGB")
    a = np.asarray(im).astype(float)
    H, W, _ = a.shape
    tiles, info = gutter_segmentation(a)
    method = "gutter"
    if len(tiles) <= 1:
        # nothing separated by gutters: maybe a no-gutter equal grid
        fb, name = fallback_equal_grid(a)
        if len(fb) > 1:
            tiles, method = fb, "no-gutter " + name
        elif not tiles:
            tiles, method = fb, "single"
    # snap edges to strong straight edges
    tr = transition_profile(a, 0)
    tc = transition_profile(a, 1)
    snapped = []
    for (x0, y0, x1, y1) in tiles:
        ny0 = snap_edge(tr, y0, -1, y1) if y0 > 0 else y0
        ny1 = snap_edge(tr, y1, ny0, H + 1) if y1 < H else y1
        nx0 = snap_edge(tc, x0, -1, x1) if x0 > 0 else x0
        nx1 = snap_edge(tc, x1, nx0, W + 1) if x1 < W else x1
        snapped.append((nx0, ny0, nx1, ny1))
    snapped = [r for r in snapped if aspect_score(r[2]-r[0], r[3]-r[1]) > 0] or snapped
    return im, reading_order(snapped), method


def main(argv):
    if len(argv) != 3:
        print(__doc__)
        return 2
    src, outdir = argv[1], argv[2]
    os.makedirs(outdir, exist_ok=True)
    im, tiles, method = split(src)
    print(f"input: {src} ({im.size[0]}x{im.size[1]}), method: {method}, tiles: {len(tiles)}")
    for i, (x0, y0, x1, y1) in enumerate(tiles, 1):
        w, h = x1 - x0, y1 - y0
        out = os.path.join(outdir, f"tile_{i}.jpg")
        im.crop((x0, y0, x1, y1)).save(out, "JPEG", quality=JPEG_QUALITY)
        print(f"tile_{i}: box=({x0}, {y0}, {x1}, {y1}) size={w}x{h} aspect={w / h:.3f}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

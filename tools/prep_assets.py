#!/usr/bin/env python3
"""설합 에셋 후처리.

assets/manifest.json을 읽어 assets/raw/<묶음>/<id>.(png|jpg|jpeg|webp)를 찾아
배경 지우기 → 여백 자르기 → 타일 잇기 → 크기 맞추기 → 저장 순서로 처리하고
assets/processed/<묶음>/<file>로 내보낸다.

사용법
    python tools/prep_assets.py                 # 전부
    python tools/prep_assets.py card-tab        # 일부만
    python tools/prep_assets.py --tolerance 70  # 배경색 허용 범위 조정 (기본 60)

필요한 것: Python 3.10+, pip install pillow numpy
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
RAW_EXTS = (".png", ".jpg", ".jpeg", ".webp")
TILE_QUALITY = 82
ALPHA_QUALITY = 90
TOTAL_BUDGET_BYTES = 1_500_000
TINT_MIN_LIGHTNESS = 0.85
# 선명하게 하기 (manifest의 `sharpen`, `oneX`): (세기 %, 반지름). 표시 크기 그대로의 그림은 더 강하게 한다
# (브라우저가 카드와 함께 기울여 그리면서 한 번 더 부드러워진다. 2026-12-02 꽃 클립으로 견줘 고름).
SHARPEN_MAIN = (120, 1.0)
SHARPEN_ONE_X = (160, 0.7)

# 구글 플로우가 그림 오른쪽 아래에 얹는 반투명한 흰 별(✦). 짧은 변에 비례해 늘 같은 자리·모양이다
# (2026-12-02, 1024×1024·1376×768·768×1376에서 잼: 짧은 변이 768일 때 가운데가 오른쪽·아래 끝에서 129, 폭 51, 불투명도 0.31).
# tools/flow-mark.png는 그 불투명도 지도(짧은 변 768 기준, 96×96, 가운데가 별의 가운데)다.
FLOW_MARK = ROOT / "tools" / "flow-mark.png"
FLOW_MARK_BASE = 768
FLOW_MARK_INSET = 129
# 예전 그림에는 별 대신 "AI" 배지가 있다 (짧은 변 1024일 때 가운데가 오른쪽 끝에서 58, 아래 끝에서 50, 지름 56쯤).
AI_BADGE_BASE = 1024
AI_BADGE_CENTER = (58, 50)
AI_BADGE_HALF = 34


def find_raw(group: str, asset_id: str) -> Path | None:
    for ext in RAW_EXTS:
        p = ASSETS / "raw" / group / f"{asset_id}{ext}"
        if p.exists():
            return p
    return None


def has_real_alpha(img: Image.Image) -> bool:
    if img.mode != "RGBA":
        return False
    lo, _hi = img.getchannel("A").getextrema()
    return lo < 250


def remove_flow_mark(img: Image.Image) -> tuple[Image.Image, bool]:
    """플로우의 별 표시를 지운다. 흰색을 불투명도 a로 얹은 것이므로 거꾸로 푼다: 원래 = (보이는 것 - 255a) / (1 - a).

    표시가 정말 있을 때만 (별 안쪽이 둘레보다 기대한 만큼 밝을 때만) 지운다.
    """
    if not FLOW_MARK.exists():
        return img, False
    mode = img.mode
    rgba = np.asarray(img.convert("RGBA"), dtype=np.float32)
    h, w = rgba.shape[:2]
    scale = min(w, h) / FLOW_MARK_BASE
    mark = Image.open(FLOW_MARK).convert("L")
    size = max(8, round(mark.width * scale))
    a = np.asarray(mark.resize((size, size), Image.LANCZOS), dtype=np.float32) / 255.0
    x0 = round(w - FLOW_MARK_INSET * scale - size / 2)
    y0 = round(h - FLOW_MARK_INSET * scale - size / 2)
    if x0 < 0 or y0 < 0 or x0 + size > w or y0 + size > h:
        return img, False

    region = rgba[y0:y0 + size, x0:x0 + size, :3]
    lum = region.mean(axis=2)
    inside, ring = a > 0.2, a == 0
    if not inside.any() or not ring.any():
        return img, False
    around = float(lum[ring].mean())
    lift = float(lum[inside].mean()) - around
    if lift < 0.4 * float(a[inside].mean()) * (255 - around):
        return img, False

    a3 = np.clip(a, 0.0, 0.9)[..., None]
    rgba[y0:y0 + size, x0:x0 + size, :3] = np.clip((region - 255 * a3) / (1 - a3), 0, 255)
    out = Image.fromarray(rgba.astype(np.uint8), "RGBA")
    return (out if mode == "RGBA" else out.convert("RGB")), True


def remove_ai_badge(img: Image.Image) -> tuple[Image.Image, bool]:
    """예전 그림의 "AI" 배지를 지운다. 배지 자리를 바로 위의 같은 크기 조각으로 덮는다 (고른 결의 타일에만 쓸 만하다).

    배지 자리가 바로 위보다 눈에 띄게 얼룩덜룩할 때만 덮는다.
    """
    mode = img.mode
    arr = np.asarray(img.convert("RGBA")).copy()
    h, w = arr.shape[:2]
    scale = min(w, h) / AI_BADGE_BASE
    half = round(AI_BADGE_HALF * scale)
    cx = round(w - AI_BADGE_CENTER[0] * scale)
    cy = round(h - AI_BADGE_CENTER[1] * scale)
    x0, x1 = max(0, cx - half), min(w, cx + half)
    y0, y1 = max(0, cy - half), min(h, cy + half)
    above = (y0 - (y1 - y0), y0)
    if above[0] < 0:
        return img, False
    spot = arr[y0:y1, x0:x1, :3].astype(np.float32).mean(axis=2)
    donor = arr[above[0]:above[1], x0:x1]
    ref = donor[..., :3].astype(np.float32).mean(axis=2)
    # 배지는 둘레와 확 다른 픽셀(밝은 알약, 어두운 글자)이 한 덩어리로 있다. 결이 거친 바탕에서도 그런 픽셀은 드물다.
    # 고른 바탕(종이)에서는 배지 자리의 얼룩덜룩함만으로도 드러난다.
    odd = np.abs(spot - ref.mean()) > 3 * ref.std() + 6
    if odd.mean() < 0.08 and spot.std() < 2 * ref.std() + 4:
        return img, False
    arr[y0:y1, x0:x1] = donor
    out = Image.fromarray(arr, "RGBA")
    return (out if mode == "RGBA" else out.convert("RGB")), True


def corner_color(rgb: np.ndarray, patch: int = 8) -> np.ndarray:
    """네 귀퉁이 작은 영역의 중앙값을 배경색으로 본다."""
    h, w, _ = rgb.shape
    p = max(1, min(patch, h // 4, w // 4))
    corners = np.concatenate([
        rgb[:p, :p].reshape(-1, 3), rgb[:p, -p:].reshape(-1, 3),
        rgb[-p:, :p].reshape(-1, 3), rgb[-p:, -p:].reshape(-1, 3),
    ])
    return np.median(corners, axis=0)


def key_out(img: Image.Image, tolerance: float, interior: bool) -> tuple[Image.Image, np.ndarray]:
    """단색 배경을 투명하게 만든다.

    interior=False: 가장자리와 이어진 배경만 지운다 (물건 안의 비슷한 색은 남긴다).
    interior=True : 배경색과 가까운 모든 픽셀을 지운다 (가운데가 뚫린 틀).
    """
    rgb = np.asarray(img.convert("RGB"), dtype=np.float32)
    bg = corner_color(rgb)
    dist = np.sqrt(((rgb - bg) ** 2).sum(axis=2))
    near = dist < tolerance * 2.2  # 배경 후보 (가장자리의 섞인 픽셀 포함)

    if interior:
        region = near
    else:
        # fromarray가 만든 이미지는 읽기 전용이라 floodfill이 먹지 않는다. 복사본에 칠한다.
        mask = Image.fromarray((near * 255).astype(np.uint8)).convert("L").copy()
        h, w = near.shape
        seeds = [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1),
                 (w // 2, 0), (w // 2, h - 1), (0, h // 2), (w - 1, h // 2)]
        for seed in seeds:
            if mask.getpixel(seed) == 255:
                ImageDraw.floodfill(mask, seed, 128)
        region = np.asarray(mask) == 128

    # 배경색에 가까울수록 투명. tolerance 안쪽은 완전히 투명, 2.2배 밖은 불투명.
    ramp = np.clip((dist - tolerance) / (tolerance * 1.2), 0.0, 1.0)
    alpha = np.where(region, ramp, 1.0)

    # 가장자리에 남는 배경색 번짐을 줄인다: 반투명 픽셀에서 배경색 성분을 뺀다.
    a3 = alpha[..., None]
    safe = np.maximum(a3, 0.05)
    despilled = np.clip((rgb - bg * (1.0 - a3)) / safe, 0, 255)
    out_rgb = np.where((a3 > 0) & (a3 < 1), despilled, rgb)

    # 물건 가장자리 3px 안에 남은 초록(배경에 그림자가 섞인 자리)을 마저 지우고, 덜 초록인 것은 초록 기만 뺀다.
    # 가장자리만 보므로 물건 안쪽의 초록(꽃 클립의 잎)은 건드리지 않는다.
    solid = Image.fromarray(((alpha > 0.5) * 255).astype(np.uint8), "L")
    inner = np.asarray(solid.filter(ImageFilter.MinFilter(7))) > 0
    band = (alpha > 0) & ~inner
    green_over = out_rgb[..., 1] - np.maximum(out_rgb[..., 0], out_rgb[..., 2])
    alpha = np.where(band & (green_over > 40), 0.0, alpha)
    out_rgb[..., 1] = np.where(band, np.minimum(out_rgb[..., 1], np.maximum(out_rgb[..., 0], out_rgb[..., 2]) + 12), out_rgb[..., 1])

    out = np.dstack([out_rgb, alpha * 255]).astype(np.uint8)
    result = Image.fromarray(out).convert("RGBA").copy()
    # 경계를 1px 안으로 당겨 배경색 테두리를 없애고, 살짝 다듬는다. 원래보다 넓어지지 않게 한다.
    a = result.getchannel("A").filter(ImageFilter.MinFilter(3))
    soft = a.filter(ImageFilter.GaussianBlur(0.6))
    result.putalpha(Image.fromarray(np.minimum(np.asarray(a), np.asarray(soft))).convert("L"))
    return result, bg


def trim(img: Image.Image) -> Image.Image:
    """투명한 여백을 잘라낸다."""
    bbox = img.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox()
    return img.crop(bbox) if bbox else img


def make_seamless(img: Image.Image, band_ratio: float = 0.12) -> Image.Image:
    """가장자리 띠를 반대쪽과 섞어 타일이 이어지게 만든다. 결과는 띠만큼 작아진다."""
    arr = np.asarray(img.convert("RGB"), dtype=np.float32)
    h, w, _ = arr.shape

    b = max(2, int(w * band_ratio))
    t = np.linspace(0.0, 1.0, b, dtype=np.float32)[None, :, None]
    out = arr[:, : w - b].copy()
    out[:, :b] = arr[:, :b] * t + arr[:, w - b:] * (1.0 - t)
    arr = out

    h, w, _ = arr.shape
    b = max(2, int(h * band_ratio))
    t = np.linspace(0.0, 1.0, b, dtype=np.float32)[:, None, None]
    out = arr[: h - b].copy()
    out[:b] = arr[:b] * t + arr[h - b:] * (1.0 - t)

    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).convert("RGB")


def fit_to(img: Image.Image, size: tuple[int, int], mode: str) -> Image.Image:
    tw, th = size
    if mode == "stretch":
        return img.resize((tw, th), Image.LANCZOS)
    sw, sh = img.size
    scale = max(tw / sw, th / sh) if mode == "cover" else min(tw / sw, th / sh)
    nw, nh = max(1, round(sw * scale)), max(1, round(sh * scale))
    resized = img.resize((nw, nh), Image.LANCZOS)
    if mode == "cover":
        left, top = (nw - tw) // 2, (nh - th) // 2
        return resized.crop((left, top, left + tw, top + th))
    canvas = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
    canvas.paste(resized, ((tw - nw) // 2, (th - nh) // 2))
    return canvas


def premultiplied(img: Image.Image) -> Image.Image:
    """색에 투명도를 곱해 둔다. 이렇게 줄여야 투명한 둘레의 색이 가장자리로 번지지 않는다."""
    a = np.asarray(img.convert("RGBA"), dtype=np.float32) / 255.0
    return Image.fromarray((np.dstack([a[..., :3] * a[..., 3:4], a[..., 3]]) * 255).round().astype(np.uint8), "RGBA")


def unpremultiplied(img: Image.Image) -> Image.Image:
    a = np.asarray(img, dtype=np.float32) / 255.0
    alpha = a[..., 3:4]
    rgb = np.where(alpha > 0, a[..., :3] / np.maximum(alpha, 1e-6), 0)
    return Image.fromarray((np.dstack([rgb, alpha[..., 0]]).clip(0, 1) * 255).round().astype(np.uint8), "RGBA")


def sharpened(img: Image.Image, percent: int, radius: float) -> Image.Image:
    """색만 선명하게 한다 (투명도는 그대로)."""
    rgb = img.convert("RGB").filter(ImageFilter.UnsharpMask(radius=radius, percent=percent, threshold=0))
    if img.mode == "RGBA":
        rgb.putalpha(img.getchannel("A"))
    return rgb


def one_x_path(path: Path) -> Path:
    return path.with_name(f"{path.stem}@1x{path.suffix}")


def mean_lightness(img: Image.Image) -> float:
    """불투명한 부분의 평균 밝기 (0~1)."""
    rgba = np.asarray(img.convert("RGBA"), dtype=np.float32) / 255.0
    weight = rgba[..., 3]
    if weight.sum() == 0:
        return 0.0
    luma = 0.2126 * rgba[..., 0] + 0.7152 * rgba[..., 1] + 0.0722 * rgba[..., 2]
    return float((luma * weight).sum() / weight.sum())


def seam_error(img: Image.Image) -> float:
    """타일을 이었을 때 이음매의 평균 색 차이 (0~255). 안쪽 이웃 픽셀 차이와 비교하는 용도."""
    arr = np.asarray(img.convert("RGB"), dtype=np.float32)
    seam = (np.abs(arr[:, 0] - arr[:, -1]).mean() + np.abs(arr[0] - arr[-1]).mean()) / 2
    inner = (np.abs(arr[:, 1:] - arr[:, :-1]).mean() + np.abs(arr[1:] - arr[:-1]).mean()) / 2
    return float(seam / max(inner, 1e-6))


def square_hole(img: Image.Image) -> tuple[Image.Image, int | None]:
    """가운데가 뚫린 틀의 구멍을 반듯한 네모로 만든다. 고친 픽셀 수를 함께 돌려준다 (구멍이 없으면 None).

    배경을 지우고 크기를 맞추고 나면 구멍 둘레에 반투명한 줄과 이가 빠진 픽셀이 남는다. 틀은 9분할로
    늘여 그리므로, 그 픽셀로 뒤의 바닥이 비쳐 구멍 가장자리에 밝은 줄이나 점선처럼 보인다
    (8단계에서 사용자가 발견). 구멍은 한가운데를 지나는 가로줄과 세로줄에서 투명한 구간으로 잡는다.
    구멍 밖은 모두 불투명하게 하고, 거의 투명했던 픽셀의 색은 구멍 반대쪽 이웃에서 가져온다.
    구멍 안은 모두 투명하게 한다.
    """
    a = np.asarray(img.convert("RGBA")).copy()
    alpha = a[..., 3]
    h, w = alpha.shape
    xs = np.nonzero(alpha[h // 2] <= 8)[0]
    ys = np.nonzero(alpha[:, w // 2] <= 8)[0]
    if len(xs) == 0 or len(ys) == 0:
        return img, None
    x0, x1, y0, y1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
    outside = np.ones((h, w), dtype=bool)
    outside[y0 : y1 + 1, x0 : x1 + 1] = False
    fixed = int((outside & (alpha < 255)).sum() + (~outside & (alpha > 0)).sum())

    # 색을 믿을 수 없는(거의 투명한) 픽셀은 구멍에서 먼 쪽 이웃의 색으로 채운다. 벽마다 바깥에서 안으로 훑는다.
    faint = alpha < 200
    for y in range(1, y0):  # 위쪽 벽: 위에서 아래로
        m = faint[y]
        a[y, m, :3] = a[y - 1, m, :3]
    for y in range(h - 2, y1, -1):  # 아래쪽 벽: 아래에서 위로
        m = faint[y]
        a[y, m, :3] = a[y + 1, m, :3]
    for x in range(1, x0):  # 왼쪽 벽: 왼쪽에서 오른쪽으로
        m = faint[y0 : y1 + 1, x]
        a[y0 : y1 + 1, x][m, :3] = a[y0 : y1 + 1, x - 1][m, :3]
    for x in range(w - 2, x1, -1):  # 오른쪽 벽: 오른쪽에서 왼쪽으로
        m = faint[y0 : y1 + 1, x]
        a[y0 : y1 + 1, x][m, :3] = a[y0 : y1 + 1, x + 1][m, :3]

    a[..., 3] = np.where(outside, 255, 0).astype(np.uint8)
    return Image.fromarray(a, "RGBA"), fixed


def process(asset: dict, group: str, tolerance: float) -> dict:
    row = {"id": asset["id"], "group": group, "status": "", "size": "", "bytes": 0, "warn": []}
    raw = find_raw(group, asset["id"])
    if raw is None:
        row["status"] = "원본 없음"
        return row

    img = Image.open(raw)
    img.load()
    target = tuple(asset["source"])
    want_alpha = bool(asset.get("alpha"))

    img, removed = remove_flow_mark(img)
    if removed:
        row["warn"].append("플로우 표시(✦)를 지웠어요. 그 자리를 눈으로 확인하세요")
    if not want_alpha:
        img, removed = remove_ai_badge(img)
        if removed:
            row["warn"].append("\"AI\" 배지를 위의 조각으로 덮었어요. 그 자리를 눈으로 확인하세요")

    if want_alpha:
        if has_real_alpha(img):
            img = img.convert("RGBA")
        else:
            img, bg = key_out(img, tolerance, bool(asset.get("keyInterior")))
            if np.asarray(img.getchannel("A")).min() > 8:
                row["warn"].append("배경이 지워지지 않았어요. 단색 배경인지 확인하세요")
        coverage = (np.asarray(img.getchannel("A")) > 8).mean()
        if coverage < 0.02:
            row["warn"].append("거의 전부 지워졌어요. 배경색이 물건 색과 너무 비슷해요")
        img = trim(img)
        # 바깥 변이 반듯해야 하는 틀(서랍 틀)은 반투명하게 남은 바깥 몇 줄을 잘라 내고, 가장 바깥 줄을 불투명하게 채운다.
        # 남겨 두면 그 줄로 뒤의 바탕(흰 화면)이 얇은 선처럼 비친다.
        edge = int(asset.get("solidEdge", 0))
        if edge:
            w, h = img.size
            img = img.crop((edge, edge, w - edge, h - edge))
            a = np.asarray(img.getchannel("A")).copy()
            a[0, :] = a[-1, :] = 255
            a[:, 0] = a[:, -1] = 255
            img.putalpha(Image.fromarray(a, "L"))
    else:
        img = img.convert("RGB")

    if asset.get("seamless"):
        img = make_seamless(img)

    src_ratio = img.size[0] / img.size[1]
    dst_ratio = target[0] / target[1]
    fit = asset.get("fit", "stretch")
    if fit == "stretch" and abs(src_ratio / dst_ratio - 1) > 0.15:
        row["warn"].append(f"비율이 목표와 {abs(src_ratio / dst_ratio - 1) * 100:.0f}% 달라 늘어나 보일 수 있어요")
    if img.size[0] < target[0] or img.size[1] < target[1]:
        row["warn"].append(f"원본({img.size[0]}×{img.size[1]})이 제작 크기보다 작아 흐릴 수 있어요")

    full = img
    img = fit_to(img, target, fit)
    # 가운데가 뚫린 틀(서랍 틀)은 구멍을 반듯한 네모로 만든다.
    if want_alpha and asset.get("solidHole"):
        img, fixed = square_hole(img)
        if fixed is None:
            row["warn"].append("가운데 구멍을 찾지 못했어요. 구멍 가장자리를 다듬지 않았어요")
        elif fixed:
            row["warn"].append(f"구멍 가장자리의 반투명·빠진 픽셀 {fixed}개를 메웠어요")
    # 아주 작게 그려지는 낱장(클립)은 줄이면서 뭉개지므로 선명하게 해 둔다.
    if asset.get("sharpen"):
        img = sharpened(img, SHARPEN_MAIN[0], SHARPEN_MAIN[1])

    if asset.get("seamless"):
        ratio = seam_error(img)
        if ratio > 3.0:
            row["warn"].append(f"이음매가 눈에 띌 수 있어요 (안쪽 대비 {ratio:.1f}배)")
    if asset.get("tintable"):
        light = mean_lightness(img)
        if light < TINT_MIN_LIGHTNESS:
            row["warn"].append(f"색을 입히기엔 어두워요 (밝기 {light * 100:.0f}%, 기준 {TINT_MIN_LIGHTNESS * 100:.0f}%)")

    out_dir = ASSETS / "processed" / group
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / asset["file"]
    if out.suffix == ".png":
        img.save(out, "PNG", optimize=True)
    else:
        img.save(out, "WEBP", quality=ALPHA_QUALITY if want_alpha else TILE_QUALITY, method=6)

    # 표시 크기 그대로의 그림 (`<이름>@1x`). 화면 배율 100%에서는 브라우저가 큰 그림을 줄이며 뭉개는 대신 이것을 그린다.
    # 원본에서 바로 줄이고(투명도를 곱한 채로) 강하게 선명하게 한다.
    small_path = one_x_path(out)
    if asset.get("oneX") and want_alpha and "display" in asset:
        small = unpremultiplied(fit_to(premultiplied(full), tuple(asset["display"]), fit))
        small = sharpened(small, SHARPEN_ONE_X[0], SHARPEN_ONE_X[1])
        if out.suffix == ".png":
            small.save(small_path, "PNG", optimize=True)
        else:
            small.save(small_path, "WEBP", lossless=True, method=6)
    elif small_path.exists():
        small_path.unlink()

    row["status"] = "완료"
    row["size"] = f"{img.size[0]}×{img.size[1]}"
    row["bytes"] = out.stat().st_size
    return row


def main() -> int:
    ap = argparse.ArgumentParser(description="설합 에셋 후처리")
    ap.add_argument("ids", nargs="*", help="처리할 에셋 id (비우면 전부)")
    ap.add_argument("--tolerance", type=float, default=60.0, help="배경색 허용 범위 (기본 60)")
    args = ap.parse_args()

    manifest = json.loads((ASSETS / "manifest.json").read_text(encoding="utf-8"))
    themes = manifest.get("themes", ["walnut"])
    rows = []
    for asset in manifest["assets"]:
        if args.ids and asset["id"] not in args.ids:
            continue
        if asset["kind"] == "sound":
            continue
        groups = themes if asset.get("themed") else ["common"]
        for group in groups:
            try:
                row = process(asset, group, args.tolerance)
            except Exception as exc:  # 한 파일이 실패해도 나머지는 계속
                row = {"id": asset["id"], "group": group, "status": f"실패: {exc}", "size": "", "bytes": 0, "warn": []}
            row["priority"] = asset.get("priority", "")
            rows.append(row)

    if not rows:
        print("처리할 에셋이 없어요. id를 확인하세요.")
        return 1

    print(f"{'우선':<4} {'묶음':<8} {'id':<16} {'상태':<10} {'크기':<12} {'용량':>8}")
    total = 0
    for r in rows:
        kb = f"{r['bytes'] / 1024:.0f}KB" if r["bytes"] else ""
        print(f"{r['priority']:<4} {r['group']:<8} {r['id']:<16} {r['status']:<10} {r['size']:<12} {kb:>8}")
        for w in r["warn"]:
            print(f"       ! {w}")
        total += r["bytes"]

    done = sum(1 for r in rows if r["status"] == "완료")
    missing_p0 = [r["id"] for r in rows if r["status"] == "원본 없음" and r["priority"] == "P0"]
    print(f"\n완료 {done}개 / 전체 {len(rows)}개, 합계 {total / 1024:.0f}KB (목표 {TOTAL_BUDGET_BYTES / 1_000_000:.1f}MB 이하)")
    if total > TOTAL_BUDGET_BYTES:
        print("! 합계가 목표를 넘었어요.")
    if missing_p0:
        print("아직 없는 P0: " + ", ".join(missing_p0))
    failed = any(r["status"].startswith("실패") for r in rows)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

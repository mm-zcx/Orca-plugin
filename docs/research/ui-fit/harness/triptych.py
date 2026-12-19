#!/usr/bin/env python3
"""UI-fit slice 4（规格 #47 §8.2 步骤 4）：每格「贴合前 | 改后 | 宿主参照」三联图。

输入三个目录：贴合前（`baseline/`，含 `shots/`、`host/`、`real/`）、改后（重拍输出目录，含 `shots/`）、输出目录；
宿主参照取哪一张按规格 8.1 表（下面的 PLAN）。格 id 按 `baseline.md` 的规则 `<surface>--<state>--w<width>--<theme>`。
- 1 倍像素：2 倍图（宽 = 2 × 格宽）缩小一半；每联宽度上限 400 px（600 宽的格按比例缩到 400，标题里写明倍率）。
- 每张图按自己的尺寸缩放；顶部一行小标题写格 id 与各联名称；没有宿主参照的格第三联留白并写「无宿主参照」。
- 宿主参照裁图：`host--<name>--<theme>.png` 在 `host/`，`real/<name>-<theme>.png` 在 `real/`；右缘贴边的条从右裁。
- 只读两个截图目录，重写自己的输出目录；截图与三联图都不进 git（仓库公开）。
  python3 docs/research/ui-fit/harness/triptych.py --before /tmp/orca-deck-ui/baseline --after /tmp/orca-deck-ui/impl-4/shots \
      --out /tmp/orca-deck-ui/impl-4/triptychs [--only list--content,w380]
"""
import argparse
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFont

# spec 8.1 → (core cells, state cells, host references). Widths are px; themes are light/dark.
W = lambda ws: [f"w{w}" for w in ws]
LD = ["light", "dark"]
L = ["light"]
PLAN = {
    # surface: (core states × widths × themes, state cells, host refs)
    "shell.tabs": ([("content", W([320, 380, 460, 600]), LD)], [], ["host--right-header", "host--deck-top", "host--tab-bar"]),
    "list": ([("content", W([320, 380, 600]), LD)], [("empty", W([320, 460]), LD), ("error", W([320, 460]), LD), ("loading", W([320, 460]), LD)], ["host--left-sidebar", "real/panel-w380", "real/panel-w460"]),
    "map": ([("content", W([320, 380, 600]), LD)], [("empty", W([320, 460]), LD), ("error", W([320, 460]), LD), ("loading", W([320, 460]), LD)], ["host--left-sidebar"]),
    "workroute.tickets": ([("content", W([320, 380, 460]), LD)], [("empty", W([320, 460]), LD), ("error", W([320, 460]), LD), ("loading", W([320, 460]), LD)], ["host--left-sidebar", "host--status-bar"]),
    "workroute.orchestration": ([("empty", W([320, 600]), LD), ("loading", W([320, 600]), LD)], [], ["host--left-sidebar", "host--status-bar"]),
    "skills": ([("content", W([320, 380, 460, 600]), LD)], [("empty", W([320, 460]), LD), ("error", W([320, 460]), LD)], ["host--left-sidebar"]),
    "checks": ([("content", W([320, 380, 460]), LD)], [("error", W([320, 460]), LD), ("loading", W([320, 460]), LD)], ["host--left-sidebar"]),
    "settings.prefs": ([("content", W([320, 380, 600]), LD)], [("error", W([320, 460]), LD), ("loading", W([320, 460]), LD)], ["host--left-sidebar"]),  # 贴合前没有 empty 格
    "settings.local": ([("content", W([320, 380, 600]), LD)], [("empty", W([320, 460]), LD), ("error", W([320, 460]), LD), ("loading", W([320, 460]), LD)], ["host--left-sidebar"]),
    "settings.logs": ([("content", W([320, 380, 600]), LD)], [("empty", W([320, 460]), LD), ("error", W([320, 460]), LD), ("loading", W([320, 460]), LD)], ["host--left-sidebar"]),
    "settings.all": ([("content", W([320, 380, 600]), LD)], [("empty", W([320, 460]), LD), ("error", W([320, 460]), LD), ("loading", W([320, 460]), LD)], ["host--left-sidebar"]),
    "confirm-dispatch": ([("content", W([320, 380, 600]), LD)], [("error", W([320, 380, 600]), LD)], ["host--composer", "host--right-header"]),
    "quick-dispatch-menu": ([("content", W([320, 380]), LD)], [], ["host--right-header"]),
    "quick-skill-float": ([("content", W([320, 380]), LD)], [("empty", W([320, 380]), LD)], ["host--left-sidebar"]),
    "notice": ([(s, W([380]), LD) for s in ["success", "warning", "danger", "info", "host-notice-info", "host-notice-warning", "host-notice-error"]], [], []),
    "onboarding": ([(s, W([380]), L) for s in ["stage-1", "stage-2", "stage-3", "stage-4", "capsule"]] + [("stage-1", W([380]), ["dark"]), ("capsule", W([380]), ["dark"])], [], ["host--deck-top"]),
    "status-capsule": ([("content", W([380]), LD)], [], ["real/status-bar"]),
    "shell": ([("boot-error", W([380]), LD)], [], []),
    "prefs-popover": ([("content", W([320, 380]), LD)], [], ["host--tab-bar"]),
}
# Host references that hang on the right edge of the window are cropped from the right.
RIGHT_ANCHORED = {"host--right-header", "host--status-bar", "real/status-bar"}
LABEL_H = 44
GAP = 12
MAX_COL = 400  # 每联宽度上限（规格 8.2 步骤 4）
BG = (246, 246, 248)


def font(size):
    for candidate in ["/System/Library/Fonts/Hiragino Sans GB.ttc", "/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/SFNS.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf", "/Library/Fonts/Arial.ttf"]:
        if os.path.exists(candidate):
            try:
                return ImageFont.truetype(candidate, size)
            except Exception:
                continue
    return ImageFont.load_default(size=size)


def cells():
    for surface, (core, states, hosts) in PLAN.items():
        for kind, group in (("必看核心", core), ("状态格", states)):
            for state, widths, themes in group:
                for width in widths:
                    for theme in themes:
                        yield f"{surface}--{state}--{width}--{theme}", surface, kind, theme, hosts


def load(path):
    return Image.open(path).convert("RGB") if os.path.exists(path) else None


def host_image(before_dir, ref, theme, col_w):
    # host--* files are <before>/host/<ref>--<theme>.png; real/* files are <before>/real/<name>-<theme>.png.
    if ref.startswith("real/"):
        name = f"{ref[len('real/'):]}-{theme}"
        rel = f"real/{name}"
    else:
        name = f"{ref}--{theme}"
        rel = f"host/{name}"
    img = load(os.path.join(before_dir, rel + ".png"))
    if img is None:
        return None, name
    col_w = min(col_w, MAX_COL)
    if img.width > col_w:
        x0 = img.width - col_w if ref in RIGHT_ANCHORED else 0
        img = img.crop((x0, 0, x0 + col_w, img.height))
    return img, name


def labelled(img, text, width, fnt):
    panel = Image.new("RGB", (width, img.height + LABEL_H), BG)
    draw = ImageDraw.Draw(panel)
    draw.rectangle((0, 0, width, LABEL_H - 1), fill=(232, 232, 236))
    draw.text((8, 8), text, fill=(20, 20, 20), font=fnt)
    panel.paste(img, (0, LABEL_H))
    return panel


def placeholder(text, width, height, fnt):
    panel = Image.new("RGB", (width, height + LABEL_H), BG)
    draw = ImageDraw.Draw(panel)
    draw.rectangle((0, 0, width, LABEL_H - 1), fill=(232, 232, 236))
    draw.text((8, 8), text, fill=(120, 120, 120), font=fnt)
    draw.text((12, LABEL_H + 12), "（无图 / missing）", fill=(160, 160, 160), font=fnt)
    return panel


def triptych(cell_id, surface, kind, theme, hosts, before_dir, after_dir, fnt):
    before = load(os.path.join(before_dir, "shots", cell_id + ".png"))
    after = load(os.path.join(after_dir, "shots", cell_id + ".png"))
    # After shots are 2x device pixels; the host references are 1x → compare at 1x.
    css_width = int(cell_id.split("--")[2][1:])
    if after is not None and after.width == 2 * css_width:
        after = after.resize((after.width // 2, after.height // 2), Image.LANCZOS)
    if before is not None and before.width == 2 * css_width:
        before = before.resize((before.width // 2, before.height // 2), Image.LANCZOS)
    scale_note = ""
    for name, img in (("before", before), ("after", after)):
        if img is not None and img.width > MAX_COL:  # 600 宽的格：整联按比例缩到 400，不再是一倍像素
            k = MAX_COL / img.width
            resized = img.resize((MAX_COL, round(img.height * k)), Image.LANCZOS)
            if name == "before":
                before = resized
            else:
                after = resized
            scale_note = f"（{k:.2f}×）"
    ref = before or after
    body_w = ref.width if ref else 380
    body_h = ref.height if ref else 760
    host_col_w = min(MAX_COL, max(600, body_w))
    host_panels = []
    for h in hosts:
        img, name = host_image(before_dir, h, theme, host_col_w)
        host_panels.append(labelled(img, f"宿主参照 host: {name}", img.width, fnt) if img else placeholder(f"宿主参照 host: {name}", host_col_w, 60, fnt))
    if not hosts:
        host_panels.append(placeholder("宿主参照 host: 无宿主参照（规格 8.1 未指定；真机由维护者拍）", host_col_w, 60, fnt))
    left = labelled(before, f"贴合前 before: {cell_id}{scale_note}", body_w, fnt) if before else placeholder(f"贴合前 before: {cell_id}", body_w, body_h, fnt)
    right = labelled(after, f"改后 after: {cell_id}{scale_note}", body_w, fnt) if after else placeholder(f"改后 after: {cell_id}", body_w, body_h, fnt)
    columns = [left, right] + host_panels
    width = sum(c.width for c in columns) + GAP * (len(columns) - 1)
    height = max(c.height for c in columns)
    sheet = Image.new("RGB", (width, height), (255, 255, 255))
    x = 0
    for c in columns:
        sheet.paste(c, (x, 0))
        x += c.width + GAP
    return sheet, before is not None, after is not None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--before", default="/tmp/orca-deck-ui/baseline", help="贴合前目录（含 shots/、host/、real/）")
    ap.add_argument("--after", default="/tmp/orca-deck-ui/impl-4/shots", help="改后重拍目录（含 shots/）")
    ap.add_argument("--out", default="/tmp/orca-deck-ui/impl-4/triptychs")
    ap.add_argument("--only", default="", help="只做格 id 含这些子串的格（逗号分隔）")
    ap.add_argument("--core-only", action="store_true", help="只做 8.1 的「必看核心」格")
    args = ap.parse_args()
    filters = [s for s in args.only.split(",") if s]
    os.makedirs(args.out, exist_ok=True)
    for old in os.listdir(args.out):
        if old.endswith(".png"):
            os.remove(os.path.join(args.out, old))
    fnt = font(20)
    index, missing, made = [], [], 0
    for cell_id, surface, kind, theme, hosts in cells():
        if filters and not any(s in cell_id for s in filters):
            continue
        if args.core_only and kind != "必看核心":
            continue
        sheet, has_before, has_after = triptych(cell_id, surface, kind, theme, hosts, args.before, args.after, fnt)
        if not has_before or not has_after:
            missing.append({"id": cell_id, "before": has_before, "after": has_after})
        sheet.save(os.path.join(args.out, cell_id + ".png"), optimize=True)
        made += 1
        index.append(f'<figure><figcaption>{cell_id} <small>{kind}</small></figcaption><img loading="lazy" src="{cell_id}.png"></figure>')
    with open(os.path.join(args.out, "index.html"), "w", encoding="utf-8") as fh:
        fh.write('<!doctype html><meta charset="utf-8"><title>UI-fit slice 4 triptychs</title>'
                 '<style>body{font:13px -apple-system,sans-serif;margin:16px;background:#fff}figure{margin:0 0 28px}'
                 'figcaption{font-weight:600;margin-bottom:4px}small{font-weight:400;color:#666}img{max-width:100%;border:1px solid #ddd}</style>'
                 f'<h1>UI-fit 切片 4 — 贴合前 | 改后 | 宿主参照（{made} 格）</h1>' + "\n".join(index))
    with open(os.path.join(args.out, "missing.json"), "w", encoding="utf-8") as fh:
        json.dump(missing, fh, ensure_ascii=False, indent=1)
    print(f"triptychs {made} → {args.out}")
    for m in missing:
        print(f"  missing {m['id']}: before={m['before']} after={m['after']}")
    return 0 if not missing else 1


if __name__ == "__main__":
    sys.exit(main())

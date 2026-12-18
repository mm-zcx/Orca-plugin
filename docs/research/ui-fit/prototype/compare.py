#!/usr/bin/env python3
"""compare.py — comparison images for the #46 prototype (throwaway, regenerate any time).

  python3 compare.py triptych  [--ids id ...] [--all]      # compare/<id>.png  贴合前 | 粗样 | 宿主参照
  python3 compare.py darkbg                                 # compare/darkbg--list--w{380,600}--dark.png
  python3 compare.py inorca  [--ids ...] [--all]           # compare/in-orca--<id>.png  (paste into real window shot)
  python3 compare.py index                                  # compare/index.md

Inputs: /tmp/orca-deck-ui/prototype/shots/*.png (2×), /tmp/orca-deck-ui/baseline/shots (2× before),
/tmp/orca-deck-ui/baseline/host/*.png (1× host crops), /tmp/orca-deck-ui/baseline/real/*.png (1× real window).
Nothing is painted or retouched: panels are only scaled (2× → 1×, LANCZOS) or pasted unmodified.
"""
import argparse, json, os, re, sys
from PIL import Image, ImageDraw, ImageFont

P = '/tmp/orca-deck-ui/prototype'
B = '/tmp/orca-deck-ui/baseline'
SHOTS = f'{P}/shots'
OUT = f'{P}/compare'
HOST = f'{B}/host'
GAP = 12
HEADER = 30
BACKDROP = {'light': (231, 231, 234), 'dark': (38, 38, 42)}
FG = {'light': (40, 40, 40), 'dark': (235, 235, 235)}

def font(size=15):
    for p in ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Medium.ttc', '/System/Library/Fonts/Hiragino Sans GB.ttc', '/System/Library/Fonts/Supplemental/Arial Unicode.ttf']:
        try:
            return ImageFont.truetype(p, size), 'cjk'
        except Exception:
            continue
    return ImageFont.load_default(), 'ascii'

FONT, FONT_MODE = font()

def label(d, text, x, y, w, theme, size=15):
    f, mode = FONT, FONT_MODE
    if mode == 'ascii':
        text = {'贴合前': 'BEFORE', '粗样': 'PROTOTYPE', '宿主参照': 'ORCA HOST', '示意：粗样贴入真机截图': 'ILLUSTRATION: prototype pasted into a real screenshot', '原底色': 'ORIGINAL BG', '改底色': 'NEW BG'}.get(text, text)
    f2 = f if size == 15 else font(size)[0]
    tw = d.textlength(text, font=f2)
    d.text((x + (w - tw) / 2, y + (HEADER - size) / 2 - 2), text, fill=FG[theme], font=f2)

def at_1x(path, w1=None):
    """Load a shot and bring it to 1× (2× renders are exactly 2·w1 wide)."""
    im = Image.open(path).convert('RGB')
    if (w1 is not None and abs(im.width - 2 * w1) <= 2) or (w1 is None and im.height == 1520):
        im = im.resize((im.width // 2, im.height // 2), Image.LANCZOS)
    return im

def crop_to_width(im, w, anchor='left', theme='light'):
    if im.width <= w:
        canvas = Image.new('RGB', (w, im.height), (10, 10, 10) if theme == 'dark' else (255, 255, 255))
        canvas.paste(im, ((w - im.width) // 2, 0) if anchor == 'center' else (0, 0))
        return canvas
    x0 = 0 if anchor == 'left' else (im.width - w if anchor == 'right' else (im.width - w) // 2)
    return im.crop((x0, 0, x0 + w, im.height))

def host_column(surface, width, height, theme):
    """Stack host crops vertically (1×, never scaled) to roughly the panel height."""
    regions = ['right-header', 'deck-top', 'tab-bar'] if surface == 'list' else ['composer']
    pieces = []
    for r in regions:
        im = Image.open(f'{HOST}/host--{r}--{theme}.png').convert('RGB')
        anchor = 'right' if r == 'tab-bar' else 'left'
        if r == 'composer':
            anchor = 'left' if width >= 730 else 'center'
        pieces.append(crop_to_width(im, width, anchor, theme))
    used = sum(p.height for p in pieces) + 4 * len(pieces)
    side = Image.open(f'{HOST}/host--left-sidebar--{theme}.png').convert('RGB')
    rest = max(0, height - used)
    side = side.crop((0, 0, side.width, min(side.height, rest)))
    pieces.append(crop_to_width(side, width, 'center', theme))
    col = Image.new('RGB', (width, height), (255, 255, 255) if theme == 'light' else (10, 10, 10))
    y = 0
    for p in pieces:
        col.paste(p, (0, y)); y += p.height + 4
    return col

def triptych(cell_id, before_override=None, before_label=None, out_name=None):
    m = re.match(r'^(list|console|map|skills|checks|settings\.prefs|workroute\.tickets)--([a-z0-9]+)--w(\d+)--(light|dark)(?:--([a-z0-9]+))?$', cell_id)
    if not m:
        raise SystemExit(f'bad id {cell_id}')
    surface, variant, width, theme, flag = m.group(1), m.group(2), int(m.group(3)), m.group(4), m.group(5) or ''
    after = at_1x(f'{SHOTS}/{cell_id}.png', width)
    height = after.size[1]
    assert after.size[0] == width, (cell_id, after.size)
    # BEFORE: matching baseline content shot (console: orchestration loading, labelled accordingly)
    if before_override:
        before_path, before_label = before_override
    elif surface == 'list':
        before_path, before_label = f'{B}/shots/list--content--w{width}--{theme}.png', '贴合前'
    elif surface == 'console':
        for st in ('loading', 'empty', 'content'):
            p = f'{B}/shots/workroute.orchestration--{st}--w{width}--{theme}.png'
            if os.path.exists(p):
                before_path, before_label = p, f'贴合前（基线{ "加载态" if st == "loading" else "空态" if st == "empty" else "内容态" }）'
                break
        else:
            before_path, before_label = None, '贴合前（无基线格）'
    elif surface == 'settings.prefs':
        before_path, before_label = f'{B}/shots/settings.prefs--content--w{width}--{theme}.png', '贴合前'
    else:
        before_path, before_label = f'{B}/shots/{surface}--content--w{width}--{theme}.png', '贴合前'
    before = at_1x(before_path, width) if before_path and os.path.exists(before_path) else Image.new('RGB', (width, height), (255, 255, 255))
    if before.size != (width, height):
        before = before.crop((0, 0, width, height))
    host = host_column(surface if surface in ('list', 'console') else 'list', width, height, theme)
    canvas = Image.new('RGB', (width * 3 + GAP * 2, height + HEADER), BACKDROP[theme])
    d = ImageDraw.Draw(canvas)
    canvas.paste(before, (0, HEADER)); canvas.paste(after, (width + GAP, HEADER)); canvas.paste(host, (width * 2 + GAP * 2, HEADER))
    label(d, before_label, 0, 0, width, theme)
    label(d, f'粗样 {variant}' + (f' ·{flag}' if flag else '') + f' · {width}px · {"亮" if theme == "light" else "暗"}', width + GAP, 0, width, theme)
    label(d, '宿主参照', width * 2 + GAP * 2, 0, width, theme)
    os.makedirs(OUT, exist_ok=True)
    out = f'{OUT}/{out_name or cell_id}.png'
    canvas.save(out)
    return out

# ── dark-background pair ────────────────────────────────────────────────────
def darkbg(width):
    orig = at_1x(f'{SHOTS}/list--v1--w{width}--dark--ob.png', width)
    new = at_1x(f'{SHOTS}/list--v1--w{width}--dark.png', width)
    w, h = orig.size
    host = crop_to_width(Image.open(f'{HOST}/host--deck-top--dark.png').convert('RGB'), w, 'left')
    col = Image.new('RGB', (w, h), (10, 10, 10)); col.paste(host, (0, 0))
    side = crop_to_width(Image.open(f'{HOST}/host--left-sidebar--dark.png').convert('RGB'), w, 'center', 'dark').crop((0, 0, w, h - host.height - 4))
    col.paste(side, (0, host.height + 4))
    canvas = Image.new('RGB', (w * 3 + GAP * 2, h + HEADER), BACKDROP['dark'])
    d = ImageDraw.Draw(canvas)
    canvas.paste(orig, (0, HEADER)); canvas.paste(new, (w + GAP, HEADER)); canvas.paste(col, (w * 2 + GAP * 2, HEADER))
    label(d, '原底色 --orca-background', 0, 0, w, 'dark'); label(d, '粗样 v1 · 改底色 --orca-card', w + GAP, 0, w, 'dark'); label(d, '宿主参照', w * 2 + GAP * 2, 0, w, 'dark')
    os.makedirs(OUT, exist_ok=True)
    out = f'{OUT}/darkbg--list--w{width}--dark.png'
    canvas.save(out)
    return out

# ── in-Orca composites ──────────────────────────────────────────────────────
def find_panel_box(window):
    """Locate the Deck panel area in the real window shot: contiguous panel-background region in the right sidebar."""
    px = window.load()
    W, H = window.size
    # the real panel's bg colour: sample the sidebar area right of x=1260, below the header (y>60)
    from collections import Counter
    c = Counter(px[x, y] for x in range(1300, 1880, 4) for y in range(200, 1000, 4))
    bg = c.most_common(1)[0][0]
    def is_bg(x, y):
        r, g, b = px[x, y][:3]
        return abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) < 6
    # horizontal extent at y=600 (scan from x=1260 rightwards)
    y = 600
    xs = [x for x in range(1200, W) if is_bg(x, y)]
    if not xs:
        raise SystemExit('panel region not found')
    # take the largest contiguous run
    runs, start = [], None
    for x in range(1200, W):
        if is_bg(x, y):
            start = start if start is not None else x
        elif start is not None:
            runs.append((start, x)); start = None
    if start is not None:
        runs.append((start, W))
    x0, x1 = max(runs, key=lambda r: r[1] - r[0])
    # vertical extent at x = middle: scan down from header (y=40) to find first bg row and last bg row
    xm = (x0 + x1) // 2
    ys = [yy for yy in range(40, H) if is_bg(xm, yy)]
    y0, y1 = (min(ys), max(ys)) if ys else (40, H)
    return (x0, y0, x1, y1), bg

BOX = (1260, 42, 1890, 1062)   # Deck panel area in real/window-*.png (630×1020 at 1×; calibrated from panel-w600-dark.png + row scan)

def inorca(cell_id, box=None, bg=None):
    m = re.match(r'^(list|console)--([a-z0-9]+)--w(\d+)--(light|dark)$', cell_id)
    surface, variant, width, theme = m.group(1), m.group(2), int(m.group(3)), m.group(4)
    window = Image.open(f'{B}/real/window-{theme}.png').convert('RGB')
    (x0, y0, x1, y1) = tuple(box) if box else BOX
    bw, bh = x1 - x0, y1 - y0
    # paste source = the w630 render at the box size (2× → 1×); the output is named after the 600px cell
    src = f'{SHOTS}/{surface}--{variant}--w{bw}--{theme}.png'
    if not os.path.exists(src):
        return None, (x0, y0, x1, y1)
    panel = at_1x(src, bw)
    if panel.size != (bw, bh):
        panel = panel.resize((bw, bh), Image.LANCZOS)
    canvas = window.copy()
    canvas.paste(panel, (x0, y0))
    d = ImageDraw.Draw(canvas)
    d.rectangle((x0, y0, x1 - 1, y1 - 1), outline=(255, 0, 0), width=1)
    label(d, '示意：粗样贴入真机截图', x0, 0, bw, theme, size=13)
    os.makedirs(OUT, exist_ok=True)
    out = f'{OUT}/in-orca--{cell_id}.png'
    canvas.save(out)
    return out, (x0, y0, x1, y1)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['triptych', 'darkbg', 'inorca', 'index', 'box'])
    ap.add_argument('--ids', nargs='*', default=[])
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--box', nargs=4, type=int, help='x0 y0 x1 y1 of the panel area in the window shot')
    a = ap.parse_args()
    if a.cmd == 'box':
        for theme in ('light', 'dark'):
            print(theme, find_panel_box(Image.open(f'{B}/real/window-{theme}.png').convert('RGB')))
        return
    if a.cmd == 'triptych':
        man = json.load(open(f'{P}/manifest.json'))
        ids = [r['id'] for r in man['rows'] if r['status'] == 'shot' and not r['id'].endswith('--ob') and r['id'] != 'x'] if a.all else a.ids
        for i in ids:
            if i.endswith('--menu'):
                print(triptych(i, out_name=i))
            elif i.startswith('console--'):
                print(triptych(i))
            else:
                print(triptych(i))
    elif a.cmd == 'darkbg':
        for w in (380, 600):
            print(darkbg(w))
    elif a.cmd == 'inorca':
        man = json.load(open(f'{P}/manifest.json'))
        ids = [f'{v}--{t}' for v in ('list--v1', 'list--c1', 'list--c2', 'list--c12', 'console--v1') for t in ('light', 'dark')] if a.all else a.ids
        for surface, variant, t in (v.split('--') for v in ids):
            out, bx = inorca(f'{surface}--{variant}--w630--{t}', tuple(a.box) if a.box else None)
            if out:
                final = out.replace('--w630--', '--w600--')
                os.replace(out, final); print(final, bx)
            else:
                print('no source for', v)
    elif a.cmd == 'index':
        write_index()

NOTE = {}

def write_index():
    man = json.load(open(f'{P}/manifest.json'))
    lines = ['# #46 粗样对比图索引', '', '每行：路径 · 页面 · variant · 宽度 · 主题 · 相对基线改了什么。三联图从左到右：贴合前（基线截图 2×→1×）| 粗样（同一渲染器 + fit.css + variant.js）| 宿主参照（真机裁片 1×，不缩放，竖向堆叠）。', '']
    rows = {r['id']: r for r in man['rows']}
    for f in sorted(os.listdir(OUT)):
        if not f.endswith('.png'):
            continue
        cid = f[:-4]
        m = re.match(r'^(?:in-orca--)?(list|console|map|skills|checks|settings\.prefs|workroute\.tickets)--([a-z0-9]+)--w(\d+)--(light|dark)(?:--([a-z0-9]+))?$', cid)
        if m:
            surface, variant, width, theme, flag = m.groups()
            lines.append(f'- `compare/{f}` · {surface} · {variant} · {width} · {"亮" if theme == "light" else "暗"}' + (f' · {flag}' if flag else '') + ' · ' + describe(surface, variant, flag, f.startswith('in-orca--')))
        elif cid.startswith('darkbg--'):
            lines.append(f'- `compare/{f}` · list · v1 · {cid.split("--")[2][1:]} · 暗 · 底色对比：左 = 保持 `--orca-background`（#0a0a0a），中 = 改为 `--orca-card`（#171717），右 = 宿主 deck-top / 左侧栏暗色裁片。')
    lines += ['', '备注：', f'- 字体：{FONT_MODE}（{"PingFang 不可加载，已回退 STHeiti" if "STHeiti" in getattr(FONT, "path", "") else "见脚本"})。', '- 真机窗口截图里当前激活的页签是「列表」；贴入 console 粗样时窗口里的页签与内容不一致，以示意为准。', '- 粗样面板贴入真机截图（in-orca-*）只是把未修改的渲染结果贴到窗口截图的面板区域，红框为贴入范围，不是真机渲染。']
    open(f'{OUT}/index.md', 'w', encoding='utf8').write('\n'.join(lines) + '\n')
    print(f'{OUT}/index.md')

def describe(surface, variant, flag, in_orca):
    base = {
        'list': {'v1': '令牌 + 控件改形（W-01…W-17），结构不变：顶栏六件套、页签凹槽胶囊、中性计数、按钮 28/32 r8、输入 r8、chip/徽标改 Badge、卡片 r14 + shadow-sm、去掉文字里的等宽字体。',
                 'c1': 'v1 + C1：工具栏四行 → 三行（去掉按钮行、「更新」并入顶栏刷新、「标签配色」改成标签行末的图标钮、两个「新建…」合成一颗拆分钮放在搜索行右端）。',
                 'c2': 'v1 + C2：去掉底部状态胶囊，计数挂到页签（环境检查 p/t、列表 可接数），刷新留在顶栏。',
                 'c12': 'v1 + C1 + C2 同时应用。'},
        'console': {'v1': '编排台内容态（harness 层 mock snapshot：2 个 run、3 个 worker、1 个待人工 gate）套 fit.css：Callout、Badge、卡片 r14、按钮 28/32。基线只能到「加载态 / 不可用」，左侧按实际存在的基线格标注。'},
    }
    d = base.get(surface, {}).get(variant, '令牌 + 控件改形套到该页（加拍，记录溢出 / 裁切 / 错位）。')
    if flag == 'menu':
        d += ' 顶栏 320 px 折叠：引导 + 快捷技能收进「···」菜单（宿主菜单样式），图为菜单打开。'
    if in_orca:
        d = '【' + '示意：粗样贴入真机截图' + '】' + d
    return d

if __name__ == '__main__':
    main()

"""Generates client/themes-data.ts, the Faro theme table: 16 paintings, each light and dark.

Run: python scripts/gen_themes.py client/themes-data.ts

The seven themes Faro already shipped keep their surfaces. Every other variant is a neutral base
tinted toward the painting, the way the prototype tints one glass over each painting. Then every
theme's text is pushed toward the ink until it reads on every surface it sits on (readable()).
"""
import itertools, json, math, sys

def hx(c):
    c = c.lstrip('#'); return [int(c[i:i+2], 16) for i in (0, 2, 4)]
def tohex(rgb):
    return '#%02X%02X%02X' % tuple(max(0, min(255, round(v))) for v in rgb)
def mix(a, b, t):
    a, b = hx(a), hx(b); return tohex([a[i] + (b[i] - a[i]) * t for i in range(3)])
def rgba(c, a):
    r, g, b = hx(c); return f"rgba({r}, {g}, {b}, {a:.2f})"

# key, painting, family, name, tagline, native appearance, display, swatch, accent light/dark, tint
FAMILIES = [
    ("seda", "Silk", "Silk ribbons, pastel and midnight", "GROTESK", ["#0B1230", "#E0434F", "#F6B9A0"], ["#D64535", "#FF7A6B"]),
    ("atardecer", "Sunset", "Mediterranean bay in oils", "EPILOGUE", ["#FFC9A8", "#D9C9FF", "#8FD3E0"], ["#5B43E8", "#9D8CFF"]),
    ("lavanda", "Lavender", "Lavender fields in oils", "SERIF", ["#D9C9FF", "#FFD1EC", "#C9F5E4"], ["#7C5CFF", "#A995FF"]),
    ("matcha", "Matcha", "Alpine valley in mist", "EPILOGUE", ["#CFE3B5", "#F6F0B0", "#BFE6DA"], ["#4E8A3E", "#8FCF7A"]),
    ("duna", "Dune", "Desert dunes at dawn", "SERIF", ["#F4C59A", "#E7A877", "#D9CBEF"], ["#B05A2A", "#F4A36B"]),
    ("sakura", "Sakura", "Cherry blossom in watercolour", "SERIF", ["#F7D3DA", "#EFA9B8", "#D7E6F2"], ["#C2456A", "#F59AB2"]),
    ("tinta", "Ink", "Ink-wash mountains, red sun", "SERIF", ["#F5F1E8", "#7D7A75", "#D9472B"], ["#C73A22", "#FF7A5C"]),
    ("glaciar", "Glacier", "Glacier in soft light", "EPILOGUE", ["#CFE4F5", "#9FD3E6", "#D9D3F2"], ["#2F6FDE", "#8DB8FF"]),
    ("aurora", "Aurora", "Fjord under the northern lights", "EPILOGUE", ["#1FD1A5", "#7B5CFF", "#2B6CFF"], ["#0F9F7C", "#7CF5D0"]),
    ("brasa", "Ember", "Dunes at dusk, lo-fi", "SERIF", ["#FF8A3D", "#FF4F7B", "#7A3CFF"], ["#D06A14", "#FF9F45"]),
    ("pixel", "Pixel", "Pixel-art lighthouse, green phosphor", "PIXEL", ["#B6F36B", "#2BD9A0", "#1E2923"], ["#4F8F16", "#B6F36B"]),
    ("marea", "Tide", "Night sea under the moon", "EPILOGUE", ["#0F5560", "#8FE3E8", "#0E2440"], ["#0E7C86", "#6FE3E8"]),
    ("nebula", "Nebula", "Violet nebula", "GROTESK", ["#5B2BC9", "#C2338F", "#3B6BE0"], ["#7A3CFF", "#C08BFF"]),
    ("prisma", "Prism", "Iridescent glass ribbon", "GROTESK", ["#5FE1F2", "#8E6BFF", "#FFB35C"], ["#1F86B5", "#7EE6F5"]),
    ("faro", "Beacon", "Lighthouse beam at night", "SERIF", ["#0D1530", "#F2A64A", "#2B3C6B"], ["#C9781F", "#F2B25C"]),
    ("grafito", "Graphite", "Plain, no painting", "GROTESK", ["#17171A", "#2A2A2F", "#A898FF"], ["#5B43E8", "#A898FF"]),
]
NATIVE = {"seda": "both", "atardecer": "light", "lavanda": "light", "matcha": "light", "duna": "light", "sakura": "light",
          "tinta": "light", "glaciar": "light", "aurora": "dark", "brasa": "dark", "pixel": "dark", "marea": "dark",
          "nebula": "dark", "prisma": "dark", "faro": "dark", "grafito": "dark"}
# Colour each neutral base leans toward.
TINT = {"seda": ("#E9B9A2", "#2A1838"), "atardecer": None, "lavanda": None, "matcha": None,
        "duna": ("#E7A877", "#7A4A2A"), "sakura": ("#EFA9B8", "#7A3550"), "tinta": ("#C9C0AE", "#5A4038"),
        "glaciar": ("#9FC3E6", "#2A4A78"), "aurora": ("#8FE0B8", None), "brasa": ("#FF9AA8", None),
        "pixel": ("#9FD86B", None), "marea": ("#7FB6D6", "#0F4A58"), "nebula": ("#B89AF0", "#4A2590"),
        "prisma": ("#8FD8EC", "#1F4A70"), "faro": ("#D9B98A", "#0F2A4A"), "grafito": ("#B0A8D8", None)}

# The seven shipped themes, exactly as in 1.11.
SHIPPED = {
    "atardecer": {"background": "#F8F6F1", "sidebar": "#F4F1EC", "sidebarHover": "#ECE8E1", "sidebarSelected": "#E4DFD7", "raised": "#FFFFFF", "control": "#F1EEE8", "surface3": "#EEEAE3", "surface4": "#E2DDD4", "border": "#E6E2DA", "foreground": "#303035", "mutedForeground": "#62626A", "foregroundExtraMuted": "#8E8E96", "accent": "#5B43E8", "ring": "#9B8AFB"},
    "lavanda": {"background": "#F8F6FF", "sidebar": "#F0ECFD", "sidebarHover": "#E8E2FB", "sidebarSelected": "#DDD5FA", "raised": "#FFFFFF", "control": "#EFEBFC", "surface3": "#E7DEFF", "surface4": "#D9CFF7", "border": "#E5DFF8", "foreground": "#1E1838", "mutedForeground": "#6F6890", "foregroundExtraMuted": "#8E87AE", "accent": "#7C5CFF", "ring": "#7C5CFF"},
    "matcha": {"background": "#F5F7EF", "sidebar": "#ECF0E2", "sidebarHover": "#E3E9D6", "sidebarSelected": "#D8E0C8", "raised": "#FDFEF9", "control": "#ECF0E3", "surface3": "#DEECCB", "surface4": "#D1DCBF", "border": "#E1E7D4", "foreground": "#1C2416", "mutedForeground": "#66715B", "foregroundExtraMuted": "#848D78", "accent": "#4E8A3E", "ring": "#9BC46B"},
    "aurora": {"background": "#090B14", "sidebar": "#06070E", "sidebarHover": "#10131F", "sidebarSelected": "#171B2B", "raised": "#10131E", "control": "#161A28", "surface3": "#1B2242", "surface4": "#252C45", "border": "#1C2133", "foreground": "#EEF0FF", "mutedForeground": "#9AA0BD", "foregroundExtraMuted": "#646A88", "accent": "#7CF5D0", "ring": "#8B7CF6"},
    "brasa": {"background": "#120E0D", "sidebar": "#0D0A09", "sidebarHover": "#1B1513", "sidebarSelected": "#261D19", "raised": "#1A1412", "control": "#221A17", "surface3": "#3A2419", "surface4": "#34271F", "border": "#2A201C", "foreground": "#F7EEE7", "mutedForeground": "#B39F92", "foregroundExtraMuted": "#7A675C", "accent": "#FF9F45", "ring": "#FF7A59"},
    "pixel": {"background": "#0E1311", "sidebar": "#0A0E0C", "sidebarHover": "#141B18", "sidebarSelected": "#1B2420", "raised": "#121915", "control": "#18211C", "surface3": "#1E2E23", "surface4": "#26352C", "border": "#1E2923", "foreground": "#E4F5E8", "mutedForeground": "#8FA897", "foregroundExtraMuted": "#5E7365", "accent": "#B6F36B", "ring": "#B6F36B"},
    "grafito": {"background": "#0F0F11", "sidebar": "#0B0B0C", "sidebarHover": "#161618", "sidebarSelected": "#1E1E21", "raised": "#17171A", "control": "#1E1E22", "surface3": "#1F1E27", "surface4": "#2A2A2F", "border": "#232327", "foreground": "#F3F3F5", "mutedForeground": "#A1A1A8", "foregroundExtraMuted": "#6C6C73", "accent": "#A898FF", "ring": "#8B7CF6"},
}
SHIPPED_ATMOS = {
    "atardecer": [["#FFC2A0", 8, 0, 62], ["#D7C6FF", 92, 6, 58], ["#BCE2F6", 88, 100, 64], ["#FFE6A6", 4, 96, 52]],
    "lavanda": [["#D6C5FF", 0, 0, 64], ["#FFCDEA", 100, 18, 56], ["#C6F3E2", 70, 104, 62], ["#E3DAFF", 0, 100, 48]],
    "matcha": [["#CDE2B0", 0, 0, 62], ["#F5EDA8", 96, 4, 52], ["#BCE5D8", 90, 100, 60], ["#DCEBC8", 6, 100, 50]],
    "aurora": [["rgba(31, 209, 165, 0.55)", 6, -6, 58], ["rgba(123, 92, 255, 0.60)", 96, 0, 60], ["rgba(43, 108, 255, 0.45)", 76, 108, 64], ["rgba(255, 79, 163, 0.22)", 0, 104, 48]],
    "brasa": [["rgba(255, 138, 61, 0.50)", 0, 104, 60], ["rgba(255, 79, 123, 0.38)", 100, 96, 54], ["rgba(122, 60, 255, 0.40)", 96, -4, 56], ["rgba(255, 180, 90, 0.16)", 8, 0, 44]],
    "pixel": [["rgba(182, 243, 107, 0.22)", 50, 112, 70], ["rgba(43, 217, 160, 0.20)", 100, 0, 50]],
}

LIGHT_BASE = {"background": "#F8F7F4", "sidebar": "#F3F1EC", "sidebarHover": "#EBE8E2", "sidebarSelected": "#E2DED7", "control": "#F1EFEA", "surface3": "#ECE9E3", "surface4": "#E0DCD4", "border": "#E7E4DE"}
LIGHT_PCT = {"background": .07, "sidebar": .09, "sidebarHover": .10, "sidebarSelected": .12, "control": .08, "surface3": .14, "surface4": .13, "border": .08}
DARK_BASE = {"background": "#111114", "sidebar": "#0C0C0F", "sidebarHover": "#17171B", "sidebarSelected": "#1F1F25", "raised": "#19191D", "control": "#1F1F24", "surface3": "#25252C", "surface4": "#2D2D34", "border": "#23232A"}
DARK_PCT = {"background": .16, "sidebar": .14, "sidebarHover": .17, "sidebarSelected": .20, "raised": .16, "control": .17, "surface3": .26, "surface4": .22, "border": .17}

def light(tint, accent, ring, f=1.0):
    c = {k: mix(v, tint, min(.6, LIGHT_PCT[k] * f)) for k, v in LIGHT_BASE.items()}
    c.update(raised="#FFFFFF", foreground=mix("#1D1D21", tint, .06), mutedForeground=mix("#64646C", tint, .1), foregroundExtraMuted=mix("#8C8C94", tint, .1), accent=accent, ring=ring)
    return c
def dark(tint, accent, ring, f=1.0):
    c = {k: mix(v, tint, min(.6, DARK_PCT[k] * f)) for k, v in DARK_BASE.items()}
    c.update(foreground=mix("#F4F4F6", tint, .04), mutedForeground=mix("#9C9CA4", tint, .12), foregroundExtraMuted=mix("#6C6C75", tint, .12), accent=accent, ring=ring)
    return c

def lum(c):
    def ch(v):
        v /= 255
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = (ch(v) for v in hx(c))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
def contrast(a, b):
    x, y = sorted((lum(a), lum(b)), reverse=True)
    return (x + 0.05) / (y + 0.05)
# WCAG 2.2 AA where text sits. Muted text is body text (4.5:1) on every surface, the selected and
# hovered rows and the sunken wells included; faint text (hints, times) is 3:1 on the planes it is
# used on; the accent is text too (links, the active tab), so 4.5:1 on the planes and 3:1 (a
# control's edge) on the wells, which also leaves white on an accent button at 4.5:1.
TEXT_ON = ["background", "sidebar", "sidebarHover", "sidebarSelected", "raised", "control", "surface3", "surface4"]
PLANES = ["background", "sidebar", "sidebarHover", "raised", "control"]
RULES = [
    ("mutedForeground", 4.6, TEXT_ON),
    ("foregroundExtraMuted", 3.05, PLANES + ["sidebarSelected"]),
    ("accent", 4.55, ["background", "sidebar", "raised"]),
    ("accent", 3.05, ["control", "surface3", "sidebarSelected"]),
    ("ring", 3.05, ["background", "raised"]),
]
def oklch(c):
    """sRGB hex to OKLCH (Björn Ottosson's OKLab, in polar form)."""
    def lin(v):
        v /= 255
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = (lin(v) for v in hx(c))
    l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
    m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
    s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
    L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    return L, math.hypot(A, B), math.atan2(B, A)
def from_oklch(L, C, h):
    """OKLCH back to hex; chroma comes down until the colour fits sRGB, so the hue never shifts."""
    def rgb(C):
        A, B = C * math.cos(h), C * math.sin(h)
        l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
        m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
        s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3
        lin = (4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
        return lin
    while C > 0 and not all(-1e-4 <= v <= 1 + 1e-4 for v in rgb(C)):
        C -= 0.002
    def enc(v):
        v = max(0.0, min(1.0, v))
        return 255 * (v * 12.92 if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055)
    return tohex([enc(v) for v in rgb(max(C, 0))])

# Colours with a hue (the accent, the focus ring) move in lightness alone, keeping their chroma: an
# orange deepens to a burnt orange instead of greying to brown. Greys just lean toward the ink.
HUED = {"accent", "ring"}
def readable(c):
    """Each text colour pushed toward the ink, a little at a time, until it clears every surface."""
    dark_ink = lum(c["background"]) > 0.2
    ink = "#000000" if dark_ink else "#FFFFFF"
    for k, need, on in RULES:
        if k in HUED:
            L, C, h = oklch(c[k])
            while min(contrast(c[k], c[s]) for s in on) < need and 0.02 < L < 0.98:
                L += -0.004 if dark_ink else 0.004
                c[k] = from_oklch(L, C, h)
            continue
        while min(contrast(c[k], c[s]) for s in on) < need:
            c[k] = mix(c[k], ink, .02)
    return c

ORDER = ["background", "sidebar", "sidebarHover", "sidebarSelected", "raised", "control", "surface3", "surface4", "border", "foreground", "mutedForeground", "foregroundExtraMuted", "accent", "ring"]

themes = []
for key, name, tagline, display, sw, acc in FAMILIES:
    native = NATIVE[key]
    for app in ("light", "dark"):
        # Key: the shipped key stays on its native appearance; the other side gets a suffix.
        if key == "seda":
            tkey, painting = ("seda", "seda") if app == "light" else ("medianoche", "medianoche")
        elif native == app:
            tkey, painting = key, key
        else:
            tkey, painting = f"{key}-{app}", key
        if key == "grafito":
            painting = None
        if tkey in SHIPPED:
            colors = SHIPPED[tkey]
        else:
            lt, dk = TINT.get(key) or (None, None)
            taken = [hx(t["colors"]["background"]) for t in themes] + [hx(v["background"]) for v in SHIPPED.values()]
            f = 1.0
            while True:
                if app == "light":
                    tint = lt or sw[0]
                    colors = light(tint, acc[0], acc[1] if key != "grafito" else "#8B7CF6", f)
                else:
                    tint = dk or mix(lt or sw[0], "#000000", .55)
                    colors = dark(tint, acc[1], acc[1], f)
                # Each background at least 4.5 from every other, so the 1.8 match never confuses two.
                if all(math.dist(hx(colors["background"]), o) >= 4.5 for o in taken) or f > 3:
                    break
                f += 0.08
        colors = readable(dict(colors))
        if tkey in SHIPPED_ATMOS:
            atmos = SHIPPED_ATMOS[tkey]
        elif key == "grafito":
            atmos = None
        else:
            pos = [(18, 22, 60), (82, 30, 55), (60, 90, 70)]
            order = [sw[1], sw[2], sw[0]]
            if app == "light":
                atmos = [[mix(col, "#FFFFFF", .35), x, y, s] for col, (x, y, s) in zip(order, pos)]
            else:
                atmos = [[rgba(col, .42), x, y, s] for col, (x, y, s) in zip(order, pos)]
        # The painting was made for one appearance; on the other, a veil keeps text readable.
        made = "dark" if tkey == "medianoche" else "light" if tkey == "seda" else native
        shade = None
        if painting and made != app:
            shade = "rgba(10, 10, 14, 0.50)" if app == "dark" else "rgba(250, 248, 245, 0.40)"
        themes.append(dict(key=tkey, family=key, name=name, tagline=tagline, appearance=app, display=display, swatch=sw,
                           scenery=painting, shade=shade, atmos=atmos, colors=colors, dither="rgba(182, 243, 107, 0.55)" if key == "pixel" else None))

# Every background must sit apart: the client finds the active theme by its surface colour.
bgs = [(t["key"], hx(t["colors"]["background"])) for t in themes]
worst = min(((math.dist(a[1], b[1]), a[0], b[0]) for a, b in itertools.combinations(bgs, 2)))
print("closest backgrounds:", worst, file=sys.stderr)
for d, a, b in sorted((math.dist(x[1], y[1]), x[0], y[0]) for x, y in itertools.combinations(bgs, 2))[:8]:
    print(f"  {d:.2f} {a} {b}", file=sys.stderr)

def ts_atmos(t):
    if not t["atmos"]:
        return "null"
    fields = ", ".join(f'["{c}", {x}, {y}, {s}]' for c, x, y, s in t["atmos"])
    extra = ""
    if t["dither"]:
        extra = f', dither: "{t["dither"]}", scanlines: true'
    return f"{{ fields: [{fields}]{extra} }}"

out = ["// Generated by scripts/gen_themes.py: 16 paintings, each light and dark. Edit the script, not this table.",
       'import type { FaroThemeSpec } from "./themes";', "",
       "export const THEME_TABLE: ReadonlyArray<FaroThemeSpec> = ["]
for t in themes:
    cols = ", ".join(f'{k}: "{t["colors"][k]}"' for k in ORDER)
    out.append("  {")
    out.append(f'    key: "{t["key"]}", family: "{t["family"]}", name: "{t["name"]}", tagline: "{t["tagline"]}", appearance: "{t["appearance"]}", display: "{t["display"]}",')
    out.append(f'    swatch: {json.dumps(t["swatch"])}, scenery: {json.dumps(t["scenery"])}, shade: {json.dumps(t["shade"])},')
    out.append(f"    atmosphere: {ts_atmos(t)},")
    out.append(f"    colors: {{ {cols} }},")
    out.append("  },")
out.append("];")
open(sys.argv[1], "w", encoding="utf-8", newline="\n").write("\n".join(out) + "\n")
print(len(themes), "themes", file=sys.stderr)

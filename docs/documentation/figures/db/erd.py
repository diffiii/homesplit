#!/usr/bin/env python3
"""Generate the HomeSplit database diagram in UML notation (A3) from PostgreSQL.

Pipeline:
  1. read tables, columns, primary/unique keys and foreign keys of the `public`
     schema from the PostgreSQL catalog (or from the snapshot `schema.json`),
  2. measure every label with LuaLaTeX, so the classes fit the report font,
  3. place the classes and the trunks as given in the hand-tuned `erd_layout.py`,
  4. route every foreign key as an orthogonal line (`erd_core.py`),
  5. write the TikZ source `erd.tex` and compile it to `erd.pdf`.

Notation (plain UML, no legend needed):
  * every table is a class with the stereotype «table»; attributes are written
    `name : type`, nullable columns get the multiplicity [0..1], key columns the
    stereotypes «PK» and «FK», unique columns the property {unique}; composite
    unique keys are constraints in a compartment of their own,
  * a foreign key with ON DELETE CASCADE is a composition (filled diamond at the
    referenced table), any other foreign key an association; both ends carry
    multiplicities,
  * the lines to organization.id, user.id and household_membership_history share
    trunks (UML shared target style).

Usage (from the repository root):

    # read the live database, refresh schema.json, write erd.tex and erd.pdf
    python3 docs/documentation/figures/db/erd.py
    # same, but from the committed snapshot (no database needed)
    python3 docs/documentation/figures/db/erd.py --offline
    # other database: PSQL="psql -h localhost -U postgres -d homesplit" python3 ...
"""

from __future__ import annotations

import argparse
import importlib
import re
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE))

import erd_core  # noqa: E402
from erd_core import (DIRS, E, OPP, W, Geometry, Grid, Port, Rail, Route, Router, P,  # noqa: E402
                 build_model, check_extent, corners, crossing, expand, f, group_frames,
                 load_schema, measure, segments, tex, trim_rail)


STYLE = r"""
\newcommand\UmlStereo{\fontsize{7}{8}\selectfont}
\newcommand\UmlName[1]{{\fontsize{8.5}{10}\selectfont\bfseries #1}}
\newcommand\UmlSize{\fontsize{7.5}{9}\selectfont}
\newcommand\UmlAttr[1]{{\UmlSize #1}}
\newcommand\UmlKey[1]{{\fontsize{6}{7}\selectfont\color{umlkey}«#1»}}
\newcommand\UmlMult[1]{{\fontsize{6.5}{7}\selectfont\color{umlmult}#1}}
\newcommand\ErdGroup[1]{{\fontsize{8.5}{10}\selectfont\bfseries #1}}
"""


# --------------------------------------------------------------------------- model

def classify(data, fks):
    """Mark cascading foreign keys as compositions."""
    ondelete = {c["name"]: c["ondelete"] for c in data["constraints"] if c["type"] == "f"}
    for fk in fks:
        fk.composition = ondelete[fk.name] == "c"


def key_tag(c) -> str:
    return ", ".join(t for t, on in (("PK", c.pk), ("FK", c.fk)) if on)


def constraint_labels(t) -> list[str]:
    """Composite unique keys as UML constraints, one compartment below the attributes."""
    lines = []
    for _, cols, expr in t.ukeys:
        if expr:
            parts = [p.strip() for p in re.split(r"(?<=\)),", expr.lower())]
            lines.append(r"\{unique (" + tex(parts[0]) + ",")
            lines += [r"\hspace{1.6em}" + tex(p) + "," for p in parts[1:-1]]
            lines.append(r"\hspace{1.6em}" + tex(parts[-1]) + r")\}")
        else:
            lines.append(r"\{unique (" + tex(", ".join(cols)) + r")\}")
    return [rf"\UmlAttr{{{l}}}" for l in lines]


def attr_label(c) -> str:
    s = rf"{tex(c.name)} : {tex(c.type)}"
    if not c.notnull:
        s += r" [0..1]"
    if c.unique and not c.pk:
        s += r" \{unique\}"
    return rf"\UmlAttr{{{s}}}"


def head_label(t) -> str:
    return rf"\UmlName{{{tex(t.name)}}}"


# --------------------------------------------------------------------------- layout

def place(tables, L, widths, g):
    x = None
    placed = set()
    cols = []
    for col in L.COLUMNS:
        need = 0.0
        for name, _ in col["tables"]:
            t = tables[name]
            for c in t.columns:
                need = max(need, 2 * g.pad_x + g.key_w + widths[attr_label(c)])
            for l in constraint_labels(t):
                need = max(need, 2 * g.pad_x + widths[l])
            need = max(need, widths[head_label(t)] + 2 * g.pad_x + 4)
        w = col["w"] or need
        if w + 1e-6 < need:
            sys.exit(f"error: column {len(cols) + 1} needs width {need:.1f} mm, has {w}")
        w = round(w * 2 + 0.49) / 2      # half millimetres keep the track grid tidy
        x = col["x"] if x is None else x + col["gap"]
        y = col["y"]
        for k, (name, gap) in enumerate(col["tables"]):
            t = tables[name]
            if isinstance(gap, str) and gap.startswith("+"):
                ref, d = gap[1:].split(":")         # below another table: "+table:gap"
                y = tables[ref].y + tables[ref].h + float(d)
            elif isinstance(gap, str):
                y = float(gap[1:])
            elif k:
                y += gap
            n_con = len(constraint_labels(t))
            t.x, t.y, t.w = x, y, w
            t.h = g.height(len(t.columns)) + (2 * g.body_pad + n_con * g.row_h if n_con else 0)
            y += t.h
            placed.add(name)
        cols.append((x, w, y))
        x += w
    missing = set(tables) - placed
    if missing:
        sys.exit(f"tables missing from the layout: {', '.join(sorted(missing))}")
    return cols


# --------------------------------------------------------------------------- build

def build(args):
    erd_core.STYLE = STYLE + r"\colorlet{umlkey}{black}\colorlet{umlmult}{black}"
    L = importlib.import_module(args.layout)
    build_dir = Path(args.build)
    build_dir.mkdir(parents=True, exist_ok=True)
    data = load_schema(args.offline, HERE / "schema.json")
    tables, fks = build_model(data)
    classify(data, fks)

    g = Geometry(row_h=L.ROW_H, head_h=L.HEAD_H, pad_x=L.PAD_X, key_w=0, gap=0,
                 body_pad=L.BODY_PAD)
    labels = {rf"\ErdGroup{{{gr['label']}}}" for gr in L.GROUPS}
    for t in tables.values():
        labels.add(head_label(t))
        labels |= set(constraint_labels(t))
        for c in t.columns:
            labels.add(attr_label(c))
            if key_tag(c):
                labels.add(rf"\UmlKey{{{key_tag(c)}}}")
    widths = measure(labels, build_dir)
    g.key_w = max(w for l, w in widths.items() if l.startswith(r"\UmlKey")) + 1.4
    cols = place(tables, L, widths, g)

    def gap_x(spec, dx=0.0):
        n = int(spec.split(":")[1])
        if spec.startswith("right:"):          # right of column n
            return round((cols[n][0] + cols[n][1] + dx) * 4) / 4
        x0 = cols[n][0] + cols[n][1]
        x1 = cols[n + 1][0]
        return round(((x0 + x1) / 2 + dx) * 4) / 4

    stub = L.STUB
    xs, ys = set(), set()
    for t in tables.values():
        xs |= {t.x - stub, t.x + t.w + stub}
        for i in range(len(t.columns)):
            ys.add(g.row_y(t, i))
    # trees: shared trunks of the lines to one key (UML shared target style)
    trees = []
    for sp in L.TREES:
        tr = Rail(sp["key"], sp["color"], [], [], sp.get("side", "right"))
        tr.composition = sp.get("composition", False)
        tr.only_associations = sp.get("only_associations", False)
        tr.sides = sp.get("sides", {})        # column index -> side the branches leave from
        vx = [gap_x(v[0], v[1]) for v in sp["v"]]
        tr.verticals = [(x, v[2], v[3]) for x, v in zip(vx, sp["v"])]
        tr.connectors = [(y, min(vx), max(vx)) for y in sp.get("h", [])]
        trees.append(tr)
        for (x, ya, yb) in tr.verticals:
            xs |= {x, x - L.RAIL_STUB, x + L.RAIL_STUB}
            ys |= {ya, yb}
        for (y, xa, xb) in tr.connectors:
            ys.add(y)
            xs |= {xa, xb}

    def tree_of(fk):
        for tr in trees:
            if fk.target == tr.key and not (tr.only_associations and fk.composition):
                return tr
        return None
    xs |= set(L.EXTRA_X)
    top_y = L.KEEP_TOP + getattr(L, "GRID_TOP", 3)
    for lo, hi, special in ((L.MARGIN, L.PAGE[0] - L.MARGIN, xs), (top_y, L.PAGE[1] - L.MARGIN, ys)):
        fixed = sorted(special)
        k = 0
        while lo + k * L.TRACK <= hi + 1e-6:
            v = lo + k * L.TRACK
            if all(abs(v - u) > 0.6 for u in fixed):
                special.add(v)
            k += 1

    rects_h, rects_v = [], []
    for t in tables.values():
        rects_h.append((t.x - 0.01, t.y - L.CLEAR, t.x + t.w + 0.01, t.y + t.h + L.CLEAR))
        zone = stub + L.SYMBOL_CLEAR
        rects_v.append((t.x - zone, t.y - L.CLEAR, t.x + t.w + zone, t.y + t.h + L.CLEAR))
    groups = group_frames(tables, L, widths)
    band = L.FRAME_CLEAR
    for gr in groups:
        tx0, ty0, tx1, ty1 = gr["tab"]
        rects_h.append((tx0 - 1, ty0 - 1, tx1 + 1, ty1 + 0.5))
        rects_v.append((tx0 - 1, ty0 - 1, tx1 + 1, ty1 + 0.5))
        # no line runs along a package frame
        x0, y0, x1, y1 = gr["box"]
        rects_v += [(x0 - band, y0, x0 + band, y1), (x1 - band, y0, x1 + band, y1)]
        rects_h += [(x0, y0 - band, x1, y0 + band), (x0, y1 - band, x1, y1 + band)]
    grid = Grid(xs, ys, rects_h, rects_v, L.MIN_SEP, [gr["box"] for gr in groups])

    for tree in trees:
        net = "rail:" + tree.key
        for (x, ya, yb) in tree.verticals:
            grid.occupy_path([(grid.X(x), grid.Y(ya)), (grid.X(x), grid.Y(yb))], net)
            for i, xx in enumerate(grid.xs):
                if 0 < abs(xx - x) < L.RAIL_SEP:
                    for j in range(grid.Y(ya), grid.Y(yb)):
                        grid.seg_v.setdefault((i, j), net)
        for (y, xa, xb) in tree.connectors:
            grid.occupy_path([(grid.X(xa), grid.Y(y)), (grid.X(xb), grid.Y(y))], net)
            for j, yy in enumerate(grid.ys):
                if 0 < abs(yy - y) < L.RAIL_SEP:
                    for i in range(grid.X(xa), grid.X(xb)):
                        grid.seg_h.setdefault((i, j), net)

    router = Router(grid, L.COST)

    def table_ports(t, col, sides=("left", "right")):
        ports = []
        y = g.row_y(t, t.row(col))
        j = grid.Y(y)
        for side in sides:
            if side == "left":
                xa, xn, d = t.x, t.x - stub, E
            else:
                xa, xn, d = t.x + t.w, t.x + t.w + stub, W
            i_n = grid.X(xn)
            step = 1 if d == E else -1
            stop = i_n
            while True:
                nxt = stop + step
                if nxt < 0 or nxt >= len(grid.xs):
                    break
                if (d == E and grid.xs[nxt] >= xa - 1e-6) or (d == W and grid.xs[nxt] <= xa + 1e-6):
                    break
                stop = nxt
            nodes = [(i, j) for i in range(i_n, stop + step, step)]
            ports.append(Port((i_n, j), nodes, d, (xa, y), (t.name, col, side)))
        return ports

    def rail_ports(tree):
        ports = []
        for (x, ya, yb) in tree.verticals:
            i = grid.X(x)
            for j in range(grid.Y(ya), grid.Y(yb) + 1):
                y = grid.ys[j]
                for sgn, d in ((-1, E), (1, W)):
                    xn = round(x + sgn * L.RAIL_STUB, 2)
                    if xn not in grid.xi:
                        continue
                    i_n = grid.X(xn)
                    step = 1 if d == E else -1
                    nodes = [(k, j) for k in range(i_n, i + step, step)]
                    ports.append(Port((i_n, j), nodes, d, (x, y), ("rail", tree.key, x, y)))
        return ports

    routes: list[Route] = []
    ends = []        # (table, row, side) of every line end at a table, with its kind

    def commit(net, res, fk):
        src, nodes, dst, cost = res
        full = list(reversed(src.stub)) + nodes[1:] + dst.stub[1:]
        cn = corners(full)
        grid.occupy_path(cn, net)
        router.used_ports.add(src.key)
        router.used_ports.add(dst.key)
        if dst.key[0] == "rail":
            router.rail_ends.setdefault(round(dst.attach[0], 2), []).append((dst.attach[1], dst.d))
            ax, ay = dst.attach
            for n in expand(cn):
                if abs(grid.ys[n[1]] - ay) < 1e-6 and abs(grid.xs[n[0]] - ax) <= L.RAIL_SYMBOL_CLEAR:
                    grid.node.setdefault(n, {})["x"] = net
        pts = [(grid.xs[i], grid.ys[j]) for i, j in cn]
        pts[0] = src.attach
        pts[-1] = dst.attach
        route = Route(fk, net, pts)
        route.child_dir = DIRS[OPP[src.d]]
        route.parent_dir = DIRS[OPP[dst.d]]
        route.src_key, route.dst_key = src.key, dst.key
        routes.append(route)
        return route

    for tree in trees:
        net = "rail:" + tree.key
        tname, cname = tree.key.split(".")
        res = router.route(net, table_ports(tables[tname], cname, (tree.stub_side,)), rail_ports(tree),
                           rail_targets=True)
        if not res:
            sys.exit(f"cannot connect the tree of {tree.key} to its table")
        tree.stub_route = commit(net, res, None)
        tree.attach.append(tree.stub_route.points[-1])

    order = {name: i for i, name in enumerate(getattr(L, "ORDER", []))}
    col_of = {name: n for n, col in enumerate(L.COLUMNS) for name, _ in col["tables"]}

    def fk_key(fk):
        return order.get(fk.name, len(order)), 0 if tree_of(fk) else 1, fk.name
    failures = []
    for fk in sorted(fks, key=fk_key):
        t = tables[fk.table]
        src_sides = L.SIDES.get(fk.name, ("left", "right"))
        if isinstance(src_sides, str):
            src_sides = (src_sides,)
        tree = tree_of(fk)
        if tree and col_of[fk.table] in tree.sides and fk.name not in L.SIDES:
            src_sides = (tree.sides[col_of[fk.table]],)
        srcs = table_ports(t, fk.scol, src_sides)
        if tree:
            res = router.route(f"fk:{fk.name}", srcs, rail_ports(tree), rail_targets=True)
        else:
            dst_sides = L.TARGET_SIDES.get(fk.name, ("left", "right"))
            if isinstance(dst_sides, str):
                dst_sides = (dst_sides,)
            parent = tables[fk.ftable]
            # the line may end at any row of the referenced class that is not a foreign key
            dsts = [p for c in parent.columns if not c.fk for p in table_ports(parent, c.name, dst_sides)]
            res = router.route(f"fk:{fk.name}", srcs, dsts, corridor=L.CORRIDORS.get(fk.name))
        if not res:
            failures.append(fk)
            continue
        rt = commit(f"fk:{fk.name}", res, fk)
        rt.tree = tree
        if tree:
            tree.attach.append(rt.points[-1])

    for rt in routes:
        bends = len(rt.points) - 2
        if rt.fk is not None and bends > (0 if rt.tree else 2):
            print(f"note: {rt.fk.name}: {bends} bends", file=sys.stderr)
    for fk in failures:
        print(f"warning: no route for {fk.name} ({fk.table}.{fk.scol} -> {fk.target})", file=sys.stderr)
    for tree in trees:
        trim_rail(tree)

    texsrc = emit(tables, routes, trees, groups, g, L, router.used_ports)
    name = "erd"
    (build_dir / f"{name}.tex").write_text(texsrc)
    run = subprocess.run(["lualatex", "-interaction=nonstopmode", "-halt-on-error", f"{name}.tex"],
                         cwd=build_dir, capture_output=True, text=True)
    if run.returncode:
        print(run.stdout[-3000:], file=sys.stderr)
        sys.exit("error: LuaLaTeX failed")
    check_extent(build_dir / f"{name}.log", L)
    shutil.copy(build_dir / f"{name}.pdf", HERE / f"{name}.pdf")
    shutil.copy(build_dir / f"{name}.tex", HERE / f"{name}.tex")
    if args.png:
        subprocess.run(["gs", "-q", "-dNOPAUSE", "-dBATCH", "-sDEVICE=png16m", f"-r{args.png}",
                        "-dTextAlphaBits=4", "-dGraphicsAlphaBits=4",
                        f"-sOutputFile={build_dir / (name + '-preview.png')}",
                        str(build_dir / f"{name}.pdf")], check=True)
    print(f"{len(tables)} tables, {len(fks)} foreign keys, {len(fks) - len(failures)} routed")
    if failures:
        sys.exit(1)


# --------------------------------------------------------------------------- TikZ

def diamond(p, d, color, L):
    dx, dy = d
    nx, ny = -dy, dx
    a, h = L.DIAMOND_LEN, L.DIAMOND_HALF
    pts = [p, (p[0] + dx * a / 2 + nx * h, p[1] + dy * a / 2 + ny * h),
           (p[0] + dx * a, p[1] + dy * a), (p[0] + dx * a / 2 - nx * h, p[1] + dy * a / 2 - ny * h)]
    return rf"\filldraw[{color}, line width={L.LINE_W}pt, line join=miter] " + \
        " -- ".join(P(q) for q in pts) + " -- cycle;"


def mult(p, d, text, above, skip=0.7):
    """Multiplicity next to a horizontal line end p; d points away from the table and
    the text starts `skip` mm from the table (behind a diamond)."""
    x = p[0] + d[0] * skip
    anchor = ("south " if above else "north ") + ("west" if d[0] > 0 else "east")
    y = p[1] + (-0.55 if above else 0.55)
    return rf"\node[anchor={anchor}, inner sep=0] at {P((x, y))} {{\UmlMult{{{text}}}}};"


def emit(tables, routes, trees, groups, g, L, used) -> str:
    out = [r"\documentclass[border=0pt]{standalone}", erd_core.PREAMBLE, r"\usepackage{tikz}", STYLE]
    for name, rgb in L.COLORS.items():
        out.append(rf"\definecolor{{{name}}}{{HTML}}{{{rgb}}}")
    scale = getattr(L, "SCALE", 1)
    out += [r"\begin{document}", rf"\scalebox{{{scale}}}{{%",
            r"\begin{tikzpicture}[x=1mm, y=-1mm, line join=miter]"]

    # packages
    for gr in groups:
        x0, y0, x1, y1 = gr["box"]
        out.append(rf"\fill[umlgroupfill] {P((x0, y0))} rectangle {P((x1, y1))};")
        out.append(rf"\draw[umlgroupline, line width=0.4pt] {P((x0, y0))} rectangle {P((x1, y1))};")
        out.append(rf"\node[anchor=south west, inner xsep=1.6mm, inner ysep=1.1mm, "
                   rf"draw=umlgroupline, fill=umlgrouptab, line width=0.4pt] at {P((x0, y0))} "
                   rf"{{\ErdGroup{{{gr['label']}}}}};")

    pt = 25.4 / 72.27
    drawn_segs: list[tuple[tuple, float]] = []
    tree_half = L.RAIL_W * pt / 2 + 0.05
    line_half = L.LINE_W * pt / 2 + 0.03

    def gaps(points, half):
        return []

    styles = {}
    for tree in trees:
        tree_style = rf"{tree.color}, line width={L.RAIL_W}pt"
        segs = [(x, ya, x, yb) for (x, ya, yb) in tree.verticals] + \
               [(xa, y, xb, y) for (y, xa, xb) in tree.connectors]
        for sg in segs:
            out.append(rf"\draw[{tree_style}, line cap=rect] {P(sg[:2])} -- {P(sg[2:])};")
        pts = tree.stub_route.points
        out.append(rf"\draw[{tree_style}] " + " -- ".join(P(p) for p in pts) + ";")
        segs += segments(pts)
        for sg in segs:
            drawn_segs.append((sg, tree_half))
            styles[id(sg)] = tree_style

    # which side of which row has a line end: multiplicities go where there is room
    def row_used(tname, i, side):
        t = tables[tname]
        if i < 0 or i >= len(t.columns):
            return False
        return (tname, t.columns[i].name, side) in used

    def above_ok(key):
        tname, col, side = key
        i = tables[tname].row(col)
        return not row_used(tname, i - 1, side) or row_used(tname, i + 1, side)

    symbols = []
    for rt in routes:
        if rt.fk is None:
            continue
        fk = rt.fk
        col = rt.tree.color if rt.tree else "umlline"
        out += gaps(rt.points, line_half)
        out.append(rf"\draw[{col}, line width={L.LINE_W}pt] " + " -- ".join(P(p) for p in rt.points) + ";")
        for sg in segments(rt.points):
            drawn_segs.append((sg, line_half))
            styles[id(sg)] = rf"{col}, line width={L.LINE_W}pt"
        symbols.append(mult(rt.points[0], rt.child_dir, "0..1" if fk.one_to_one else "0..*",
                            above_ok(rt.src_key)))
        if rt.tree and not fk.notnull:
            # a nullable key in a tree: its multiplicity at the junction with the trunk
            symbols.append(mult(rt.points[-1], rt.parent_dir, "0..1", True, 1.0))
        if not rt.tree:
            if fk.composition:
                symbols.append(diamond(rt.points[-1], rt.parent_dir, col, L))
            symbols.append(mult(rt.points[-1], rt.parent_dir, "1" if fk.notnull else "0..1",
                                above_ok(rt.dst_key),
                                L.DIAMOND_LEN + 0.4 if fk.composition else 0.7))
    # crossings: the vertical line gets a gap, the horizontal one stays whole
    for hs, hh in drawn_segs:
        if abs(hs[1] - hs[3]) > 1e-6:
            continue
        for vs, vh in drawn_segs:
            if abs(vs[0] - vs[2]) > 1e-6:
                continue
            c = crossing(hs, vs)
            if not c:
                continue
            dx, dy = vh + 0.12, hh + L.CROSS_GAP
            out.append(rf"\fill[white] {P((c[0] - dx, c[1] - dy))} rectangle {P((c[0] + dx, c[1] + dy))};")
            out.append(rf"\draw[{styles[id(hs)]}] {P((c[0] - dx - 0.2, c[1]))} -- {P((c[0] + dx + 0.2, c[1]))};")
    for tree in trees:
        p0, p1 = tree.stub_route.points[:2]
        d = (1 if p1[0] > p0[0] else -1, 0)
        if tree.composition:
            symbols.append(diamond(p0, d, tree.color, L))
        symbols.append(mult(p0, d, "1", True, L.DIAMOND_LEN + 0.4 if tree.composition else 0.7))
    out += symbols

    for t in tables.values():
        out += class_tex(t, g)

    out += [r"\pgfpointanchor{current bounding box}{south west}\pgfgetlastxy{\ErdXa}{\ErdYa}",
            r"\pgfpointanchor{current bounding box}{north east}\pgfgetlastxy{\ErdXb}{\ErdYb}",
            r"\typeout{ERDBBOX:\ErdXa:\ErdYa:\ErdXb:\ErdYb}",
            r"\pgfresetboundingbox",
            rf"\useasboundingbox (0,0) rectangle ({L.PAGE[0]},{L.PAGE[1]});",
            r"\end{tikzpicture}}", r"\end{document}"]
    return "\n".join(out) + "\n"


def class_tex(t, g):
    out = []
    x0, y0, x1, y1 = t.x, t.y, t.x + t.w, t.y + t.h
    out.append(rf"\fill[white] {P((x0, y0))} rectangle {P((x1, y1))};")
    out.append(rf"\fill[umlhead] {P((x0, y0))} rectangle {P((x1, y0 + g.head_h))};")
    out.append(rf"\draw[umlbox, line width=0.3pt] {P((x0, y0 + g.head_h))} -- {P((x1, y0 + g.head_h))};")
    cx = (x0 + x1) / 2
    out.append(rf"\node[anchor=base, inner sep=0] at {P((cx, y0 + 0.37 * g.head_h))} {{\UmlStereo «table»}};")
    out.append(rf"\node[anchor=base, inner sep=0] at {P((cx, y0 + 0.81 * g.head_h))} {{{head_label(t)}}};")
    for i, c in enumerate(t.columns):
        y = g.row_y(t, i)
        tag = key_tag(c)
        if tag:
            out.append(rf"\node[anchor=mid west, inner sep=0] at {P((x0 + g.pad_x, y))} {{\UmlKey{{{tag}}}}};")
        out.append(rf"\node[anchor=mid west, inner sep=0] at {P((x0 + g.pad_x + g.key_w, y))} "
                   rf"{{{attr_label(c)}}};")
    cons = constraint_labels(t)
    if cons:
        yc = y0 + g.height(len(t.columns))
        out.append(rf"\draw[umlbox, line width=0.3pt] {P((x0, yc))} -- {P((x1, yc))};")
        for i, l in enumerate(cons):
            out.append(rf"\node[anchor=mid west, inner sep=0] at "
                       rf"{P((x0 + g.pad_x, yc + g.body_pad + (i + 0.5) * g.row_h))} {{{l}}};")
    out.append(rf"\draw[umlbox, line width=0.5pt] {P((x0, y0))} rectangle {P((x1, y1))};")
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--offline", action="store_true", help="read schema.json instead of the database")
    ap.add_argument("--build", default="/tmp/erd-build", help="build directory (default: %(default)s)")
    ap.add_argument("--layout", default="erd_layout", help="layout module in this directory")
    ap.add_argument("--png", type=int, default=0, metavar="DPI", help="also render a PNG preview")
    build(ap.parse_args())


if __name__ == "__main__":
    main()

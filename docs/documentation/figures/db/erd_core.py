"""Shared core of the database diagram generator `erd.py`.

Reads tables, columns, primary/unique keys and foreign keys of the `public`
schema from the PostgreSQL catalog (or from the snapshot `schema.json`), builds
the model, measures labels with LuaLaTeX and routes orthogonal lines on a track
grid (A* search with penalties for bends and crossings; lines never pass
through tables). The notation and the TikZ output live in `erd.py`.

Dependencies: Python >= 3.10 (standard library only), LuaLaTeX with TikZ,
fontspec and the TeX Gyre Termes font (e.g. MacTeX) and, for reading a live
database, `psql` (by default run inside the `postgres` service of the
repository's compose.yaml).
"""

from __future__ import annotations

import hashlib
import heapq
import json
import os
import re
import shlex
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
DEFAULT_PSQL = (f"docker compose -f {REPO / 'compose.yaml'} exec -T postgres "
                "psql -U postgres -d homesplit_demo")

QUERY = r"""
select json_build_object(
  'columns', (
    select json_agg(json_build_object(
      'table', c.relname, 'name', a.attname,
      'type', format_type(a.atttypid, a.atttypmod), 'notnull', a.attnotnull
    ) order by c.relname, a.attnum)
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
  ),
  'constraints', (
    select json_agg(json_build_object(
      'name', con.conname, 'table', c.relname, 'type', con.contype, 'ftable', fc.relname,
      'ondelete', con.confdeltype,
      'cols', (select json_agg(att.attname order by k.ord)
               from unnest(con.conkey) with ordinality k(attnum, ord)
               join pg_attribute att on att.attrelid = con.conrelid and att.attnum = k.attnum),
      'fcols', (select json_agg(att.attname order by k.ord)
                from unnest(con.confkey) with ordinality k(attnum, ord)
                join pg_attribute att on att.attrelid = con.confrelid and att.attnum = k.attnum)
    ) order by c.relname, con.conname)
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_class fc on fc.oid = con.confrelid
    where n.nspname = 'public' and con.contype in ('p', 'f', 'u')
  ),
  'unique_indexes', (
    select json_agg(json_build_object(
      'name', ic.relname, 'table', c.relname, 'expression', i.indexprs is not null,
      'definition', pg_get_indexdef(i.indexrelid),
      'cols', (select json_agg(att.attname order by k.ord)
               from unnest(i.indkey::int2[]) with ordinality k(attnum, ord)
               join pg_attribute att on att.attrelid = i.indrelid and att.attnum = k.attnum),
      'expr_cols', (select json_agg(distinct att.attname order by att.attname)
                    from pg_depend d
                    join pg_attribute att on att.attrelid = d.refobjid and att.attnum = d.refobjsubid
                    where d.classid = 'pg_class'::regclass and d.objid = i.indexrelid
                      and d.refobjsubid > 0)
    ) order by c.relname, ic.relname)
    from pg_index i
    join pg_class c on c.oid = i.indrelid
    join pg_class ic on ic.oid = i.indexrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and i.indisunique and not i.indisprimary and i.indpred is null
      and not exists (select 1 from pg_constraint con where con.conindid = i.indexrelid)
  )
)
"""

TYPE_NAMES = {
    "timestamp with time zone": "timestamptz",
    "timestamp without time zone": "timestamp",
    "character varying": "varchar",
    "double precision": "float8",
}

# Columns that only scope a composite key to a household; a composite foreign
# key is drawn at its other (distinguishing) column.
SCOPE_COLUMNS = {"household_id", "organization_id"}


# --------------------------------------------------------------------------- schema

def load_schema(offline: bool, snapshot: Path) -> dict:
    if offline:
        return json.loads(snapshot.read_text())
    psql = shlex.split(os.environ.get("PSQL", DEFAULT_PSQL))
    out = subprocess.run([*psql, "-At", "-c", QUERY], check=True, capture_output=True, text=True)
    data = json.loads(out.stdout)
    snapshot.write_text(to_json(data) + "\n")
    return data


def to_json(value, indent: int = 0, prefix: int = 0) -> str:
    """JSON in the repository formatter's style: arrays of scalars stay on one line when they fit."""
    pad = "  " * (indent + 1)
    if isinstance(value, dict):
        if not value:
            return "{}"
        items = [f"{pad}{json.dumps(k, ensure_ascii=False)}: "
                 f"{to_json(v, indent + 1, len(pad) + len(json.dumps(k, ensure_ascii=False)) + 2)}"
                 for k, v in value.items()]
        return "{\n" + ",\n".join(items) + "\n" + "  " * indent + "}"
    if isinstance(value, list):
        if not value:
            return "[]"
        if not any(isinstance(v, (dict, list)) for v in value):
            flat = "[" + ", ".join(json.dumps(v, ensure_ascii=False) for v in value) + "]"
            if prefix + len(flat) + 1 <= 80:
                return flat
        items = [pad + to_json(v, indent + 1, len(pad)) for v in value]
        return "[\n" + ",\n".join(items) + "\n" + "  " * indent + "]"
    return json.dumps(value, ensure_ascii=False)


@dataclass
class Column:
    name: str
    type: str
    notnull: bool
    pk: bool = False
    fk: bool = False
    unique: bool = False                                   # single-column unique key
    ukeys: list[int] = field(default_factory=list)         # numbers of composite unique keys


@dataclass
class Table:
    name: str
    columns: list[Column]
    # composite unique keys: (number, columns, expression or None)
    ukeys: list = field(default_factory=list)
    # geometry (mm, y grows downwards), filled in by place()
    x: float = 0.0
    y: float = 0.0
    w: float = 0.0
    h: float = 0.0

    def col(self, name: str) -> Column:
        return next(c for c in self.columns if c.name == name)

    def row(self, name: str) -> int:
        return next(i for i, c in enumerate(self.columns) if c.name == name)


@dataclass
class ForeignKey:
    name: str
    table: str
    cols: list[str]
    ftable: str
    fcols: list[str]
    notnull: bool          # every referencing column is NOT NULL -> mandatory parent
    one_to_one: bool       # referencing columns are unique -> at most one child
    scol: str              # column where the line starts
    dcol: str              # referenced column where the line ends

    @property
    def target(self) -> str:
        return f"{self.ftable}.{self.dcol}"


def build_model(data: dict) -> tuple[dict[str, Table], list[ForeignKey]]:
    tables: dict[str, Table] = {}
    for c in data["columns"]:
        t = tables.setdefault(c["table"], Table(c["table"], []))
        typ = c["type"]
        for long, short in TYPE_NAMES.items():
            typ = typ.replace(long, short)
        t.columns.append(Column(c["name"], typ, c["notnull"]))

    uniques: dict[str, list[set[str]]] = {}
    pks: dict[str, set[str]] = {}
    fks: list[ForeignKey] = []
    raw_fks = []
    for con in data["constraints"] or []:
        t = tables[con["table"]]
        if con["type"] == "p":
            pks[t.name] = set(con["cols"])
            for n in con["cols"]:
                t.col(n).pk = True
        elif con["type"] == "u":
            uniques.setdefault(t.name, []).append(set(con["cols"]))
        elif con["type"] == "f":
            raw_fks.append(con)
    composite: dict[str, list[tuple[list[str], str | None]]] = {}
    for con in data["constraints"] or []:
        if con["type"] == "u" and len(con["cols"]) > 1:
            composite.setdefault(con["table"], []).append((con["cols"], None))
    for idx in data["unique_indexes"] or []:
        if idx["expression"]:
            expr = re.search(r"USING \w+ \((.*)\)$", idx["definition"]).group(1)
            composite.setdefault(idx["table"], []).append((idx["expr_cols"], expr))
        else:
            uniques.setdefault(idx["table"], []).append(set(idx["cols"]))
            if len(idx["cols"]) > 1:
                composite.setdefault(idx["table"], []).append((idx["cols"], None))
    for name, sets in uniques.items():
        for cols in sets:
            if len(cols) == 1:
                tables[name].col(next(iter(cols))).unique = True
    for name, keys in composite.items():
        t = tables[name]
        for n, (cols, expr) in enumerate(sorted(keys, key=lambda k: (len(k[0]), k[1] or "", k[0])), 1):
            t.ukeys.append((n, cols, expr))
            for c in cols:
                t.col(c).ukeys.append(n)

    for con in raw_fks:
        t = tables[con["table"]]
        cols, fcols = con["cols"], con["fcols"]
        for n in cols:
            t.col(n).fk = True
        pairs = list(zip(cols, fcols))
        distinct = [p for p in pairs if p[0] not in SCOPE_COLUMNS] or pairs
        scol, dcol = distinct[-1]
        colset = set(cols)
        fks.append(ForeignKey(
            name=con["name"], table=t.name, cols=cols, ftable=con["ftable"], fcols=fcols,
            notnull=all(t.col(n).notnull for n in cols),
            one_to_one=colset == pks.get(t.name) or colset in uniques.get(t.name, []),
            scol=scol, dcol=dcol))
    return tables, fks


# --------------------------------------------------------------------------- measuring

PREAMBLE = r"""
\usepackage{fontspec}
\setmainfont{texgyretermes}[Extension=.otf, UprightFont=*-regular, BoldFont=*-bold,
  ItalicFont=*-italic, BoldItalicFont=*-bolditalic]
\usepackage{xcolor}
"""

STYLE = ""   # label macros, set by the generator before measuring


def tex(s: str) -> str:
    return s.replace("_", r"\_")


def measure(labels: set[str], build: Path) -> dict[str, float]:
    """Width in mm of every LaTeX label, measured with LuaLaTeX (cached)."""
    key = hashlib.sha1((PREAMBLE + STYLE).encode()).hexdigest()[:12]
    cache_file = build / f"measure-cache-{key}.json"
    cache = json.loads(cache_file.read_text()) if cache_file.exists() else {}
    todo = sorted(l for l in labels if l not in cache)
    if todo:
        lines = [r"\documentclass{article}", PREAMBLE, r"\colorlet{erdkey}{black}", STYLE,
                 r"\begin{document}"]
        for i, l in enumerate(todo):
            lines.append(rf"\setbox0\hbox{{{l}}}\typeout{{MEASURE:{i}:\the\wd0}}")
        lines.append(r"\end{document}")
        (build / "measure.tex").write_text("\n".join(lines))
        subprocess.run(["lualatex", "-interaction=batchmode", "measure.tex"], cwd=build,
                       check=True, capture_output=True)
        log = (build / "measure.log").read_text(errors="replace")
        for m in re.finditer(r"MEASURE:(\d+):([\d.]+)pt", log):
            cache[todo[int(m.group(1))]] = float(m.group(2)) * 25.4 / 72.27
        cache_file.write_text(json.dumps(cache, indent=0))
    return {l: cache[l] for l in labels}


# --------------------------------------------------------------------------- geometry

@dataclass
class Geometry:
    row_h: float
    head_h: float
    pad_x: float
    key_w: float
    gap: float
    body_pad: float

    def row_y(self, t: Table, i: int) -> float:
        return t.y + self.head_h + self.body_pad + (i + 0.5) * self.row_h

    def height(self, n: int) -> float:
        return self.head_h + 2 * self.body_pad + n * self.row_h


# --------------------------------------------------------------------------- routing

E, W, S, N = 0, 1, 2, 3
DIRS = {E: (1, 0), W: (-1, 0), S: (0, 1), N: (0, -1)}
OPP = {E: W, W: E, S: N, N: S}


class Grid:
    """Orthogonal track grid. Lines run along tracks; nodes are track crossings."""

    def __init__(self, xs, ys, rects_h, rects_v, min_sep, slow=()):
        self.xs = sorted(set(round(x, 2) for x in xs))
        self.ys = sorted(set(round(y, 2) for y in ys))
        self.xi = {x: i for i, x in enumerate(self.xs)}
        self.yi = {y: j for j, y in enumerate(self.ys)}
        nx, ny = len(self.xs), len(self.ys)
        # free_h[i][j]: horizontal unit segment xs[i]..xs[i+1] at ys[j] avoids obstacles
        self.free_h = [[True] * ny for _ in range(nx - 1)]
        self.free_v = [[True] * (ny - 1) for _ in range(nx)]
        for (x0, y0, x1, y1) in rects_h:
            js = [j for j, y in enumerate(self.ys) if y0 < y < y1]
            for i in range(nx - 1):
                if self.xs[i + 1] > x0 and self.xs[i] < x1:
                    for j in js:
                        self.free_h[i][j] = False
        for (x0, y0, x1, y1) in rects_v:
            is_ = [i for i, x in enumerate(self.xs) if x0 < x < x1]
            for j in range(ny - 1):
                if self.ys[j + 1] > y0 and self.ys[j] < y1:
                    for i in is_:
                        self.free_v[i][j] = False
        # segments inside group frames (between tables) are expensive
        self.slow_h, self.slow_v = set(), set()
        for (x0, y0, x1, y1) in slow:
            for i in range(nx - 1):
                if x0 < (self.xs[i] + self.xs[i + 1]) / 2 < x1:
                    for j, y in enumerate(self.ys):
                        if y0 < y < y1:
                            self.slow_h.add((i, j))
            for j in range(ny - 1):
                if y0 < (self.ys[j] + self.ys[j + 1]) / 2 < y1:
                    for i, x in enumerate(self.xs):
                        if x0 < x < x1:
                            self.slow_v.add((i, j))
        # tracks closer than min_sep to each track (parallel lines must keep apart)
        self.near_x = [[k for k in range(nx) if k != i and abs(self.xs[k] - self.xs[i]) < min_sep]
                       for i in range(nx)]
        self.near_y = [[k for k in range(ny) if k != j and abs(self.ys[k] - self.ys[j]) < min_sep]
                       for j in range(ny)]
        self.seg_h: dict[tuple[int, int], str] = {}
        self.seg_v: dict[tuple[int, int], str] = {}
        # node use: 'h'/'v' = a line passes straight, 'x' = a line turns or ends here
        self.node: dict[tuple[int, int], dict[str, str]] = {}

    def X(self, x):
        return self.xi[round(x, 2)]

    def Y(self, y):
        return self.yi[round(y, 2)]

    # -- occupancy
    def seg_ok(self, i, j, d) -> bool:
        """Unit segment from node (i, j) in direction d is inside the grid, free and apart."""
        if d == E:
            if i + 1 >= len(self.xs) or not self.free_h[i][j]:
                return False
            k = (i, j)
            return k not in self.seg_h and all((i, jj) not in self.seg_h for jj in self.near_y[j])
        if d == W:
            return i > 0 and self.seg_ok(i - 1, j, E)
        if d == S:
            if j + 1 >= len(self.ys) or not self.free_v[i][j]:
                return False
            return (i, j) not in self.seg_v and all((ii, j) not in self.seg_v for ii in self.near_x[i])
        return j > 0 and self.seg_ok(i, j - 1, S)

    def occupy_path(self, nodes, net):
        """nodes: list of (i, j) along a path; registers its segments and nodes."""
        for a, b in zip(nodes, nodes[1:]):
            (i0, j0), (i1, j1) = a, b
            if j0 == j1:
                for i in range(min(i0, i1), max(i0, i1)):
                    self.seg_h[(i, j0)] = net
            else:
                for j in range(min(j0, j1), max(j0, j1)):
                    self.seg_v[(i0, j)] = net
        full = expand(nodes)
        for k, n in enumerate(full):
            use = self.node.setdefault(n, {})
            if k == 0 or k == len(full) - 1:
                use["x"] = net
                continue
            p, q = full[k - 1], full[k + 1]
            if p[1] == q[1]:
                use["h"] = net
            elif p[0] == q[0]:
                use["v"] = net
            else:
                use["x"] = net


def expand(nodes):
    """All grid nodes along a polyline given by its corner nodes."""
    out = [nodes[0]]
    for (i0, j0), (i1, j1) in zip(nodes, nodes[1:]):
        if j0 == j1:
            step = 1 if i1 > i0 else -1
            out += [(i, j0) for i in range(i0 + step, i1 + step, step)]
        else:
            step = 1 if j1 > j0 else -1
            out += [(i0, j) for j in range(j0 + step, j1 + step, step)]
    return out


@dataclass
class Port:
    """Start or end of a line: a grid node plus a straight stub that must stay free."""
    node: tuple[int, int]              # where the free routing starts/ends
    stub: list[tuple[int, int]]        # nodes from `node` to the attachment point
    d: int                             # direction of the stub, from node towards the attachment
    attach: tuple[float, float]        # attachment point (mm)
    key: tuple                         # identifies the table side / rail point used


@dataclass
class Route:
    fk: ForeignKey | None
    net: str
    points: list[tuple[float, float]]  # polyline in mm, from the child to the parent
    child_dir: tuple[int, int] | None = None
    parent_dir: tuple[int, int] | None = None


class Router:
    def __init__(self, grid: Grid, cost):
        self.g = grid
        self.c = cost
        self.used_ports: set[tuple] = set()
        self.rail_ends: dict[float, list[tuple[float, int]]] = {}

    def stub_ok(self, port: Port, allow_rail_end=False) -> bool:
        g = self.g
        nodes = port.stub
        for a, b in zip(nodes, nodes[1:]):
            if not g.seg_ok(a[0], a[1], port.d):
                return False
        for k, n in enumerate(nodes):
            use = g.node.get(n)
            if not use:
                continue
            if k == len(nodes) - 1 and allow_rail_end:
                # end on a rail: the rail passes straight, nothing else ends there
                if "x" in use:
                    return False
                if port.d in (E, W) and set(use) != {"v"}:
                    return False
                if port.d in (N, S) and set(use) != {"h"}:
                    return False
                continue
            return False
        if allow_rail_end:
            # branches ending on the same rail from opposite sides must not look like one line
            ax, ay = port.attach
            for (y2, d2) in self.rail_ends.get(round(ax, 2), ()):
                if d2 != port.d and abs(y2 - ay) < self.c["opposite_sep"]:
                    return False
        return port.key not in self.used_ports

    def route(self, net, sources: list[Port], targets: list[Port], rail_targets=False, corridor=None):
        """A* from any source port to any target port; returns (src, path nodes, dst, cost)."""
        g, c = self.g, self.c
        srcs = [p for p in sources if self.stub_ok(p)]
        tgt_by_node: dict[tuple[int, int], list[Port]] = {}
        for p in targets:
            tgt_by_node.setdefault(p.node, []).append(p)
        tgt_ok_cache: dict[int, bool] = {}

        def tgt_ok(p):
            k = id(p)
            if k not in tgt_ok_cache:
                tgt_ok_cache[k] = self.stub_ok(p, allow_rail_end=rail_targets)
            return tgt_ok_cache[k]

        tx = [g.xs[n[0]] for n in tgt_by_node]
        ty = [g.ys[n[1]] for n in tgt_by_node]
        if not srcs or not tx:
            return None
        bx0, bx1, by0, by1 = min(tx), max(tx), min(ty), max(ty)

        def h(n):
            x, y = g.xs[n[0]], g.ys[n[1]]
            return max(0.0, bx0 - x, x - bx1) + max(0.0, by0 - y, y - by1)

        heap = []
        best = {}
        parent = {}
        tick = 0
        for p in srcs:
            # the stub leaves the table in direction OPP[p.d]; continuing that way is free
            st = (p.node, OPP[p.d])
            best[st] = 0.0
            parent[st] = (None, p)
            heapq.heappush(heap, (h(p.node), tick, 0.0, st))
            tick += 1
        while heap:
            f, _, cost, st = heapq.heappop(heap)
            if cost > best.get(st, 1e18):
                continue
            node, d = st
            use = g.node.get(node, {})
            for p in tgt_by_node.get(node, ()):
                # arrive and turn into the stub direction
                if d == OPP[p.d] or not tgt_ok(p):
                    continue
                if d != p.d and use:
                    continue
                extra = 0.0 if d == p.d else c["bend"]
                return self._finish(st, p, cost + extra, parent)
            for nd in (E, W, S, N):
                if nd == OPP[d]:
                    continue
                turning = nd != d
                if turning and use:
                    continue
                if not turning and use:
                    # pass straight: only across a perpendicular line
                    axis = "h" if d in (E, W) else "v"
                    if "x" in use or axis in use:
                        continue
                if not g.seg_ok(node[0], node[1], nd):
                    continue
                if corridor and nd in (N, S) and not corridor[0] <= g.xs[node[0]] <= corridor[1]:
                    continue
                dx, dy = DIRS[nd]
                nxt = (node[0] + dx, node[1] + dy)
                step = abs(g.xs[nxt[0]] - g.xs[node[0]]) + abs(g.ys[nxt[1]] - g.ys[node[1]])
                ncost = cost + step
                if nd in (E, W):
                    if (min(node[0], nxt[0]), node[1]) in g.slow_h:
                        ncost += step * c["in_group"]
                elif (node[0], min(node[1], nxt[1])) in g.slow_v:
                    ncost += step * c["in_group"]
                if turning:
                    ncost += c["bend"]
                if not turning and use:
                    other = next(iter(use.values()))
                    ncost += c["cross_rail"] if other.startswith("rail:") else c["cross"]
                nst = (nxt, nd)
                if ncost < best.get(nst, 1e18):
                    best[nst] = ncost
                    parent[nst] = (st, None)
                    heapq.heappush(heap, (ncost + h(nxt), tick, ncost, nst))
                    tick += 1
        return None

    def _finish(self, st, tgt: Port, cost, parent):
        nodes = []
        cur = st
        src = None
        while cur is not None:
            prev, p = parent[cur]
            nodes.append(cur[0])
            if p is not None:
                src = p
            cur = prev
        nodes.reverse()
        return src, nodes, tgt, cost


def corners(nodes):
    """Reduce a node sequence to its corner nodes."""
    out = [nodes[0]]
    for a, b, c in zip(nodes, nodes[1:], nodes[2:]):
        if (a[0] == b[0] == c[0]) or (a[1] == b[1] == c[1]):
            continue
        out.append(b)
    if len(nodes) > 1:
        out.append(nodes[-1])
    # drop duplicates
    res = [out[0]]
    for n in out[1:]:
        if n != res[-1]:
            res.append(n)
    return res


# --------------------------------------------------------------------------- main build

@dataclass
class Rail:
    key: str                     # "table.column"
    color: str
    verticals: list              # (x, y0, y1)
    connectors: list             # (y, x0, x1)
    stub_side: str               # side of the key row the rail starts from
    attach: list = field(default_factory=list)   # (x, y) of branch junctions
    stub_route: Route | None = None              # line from the key row into the rail
    style: str = ""                              # TikZ style of the rail (default: colour, RAIL_W)
    line_color: str = ""                         # colour of the branches


def check_extent(log: Path, L):
    """Fail when anything is drawn in the keep-out zones (page title, page number, sides)."""
    m = re.search(r"ERDBBOX:([-\d.]+)pt:([-\d.]+)pt:([-\d.]+)pt:([-\d.]+)pt",
                  log.read_text(errors="replace"))
    if not m:
        sys.exit(f"error: extent of the drawing not found in {log.name}")
    k = 25.4 / 72.27
    xa, ya, xb, yb = (float(v) * k for v in m.groups())
    left, right, top, bottom = xa, xb, -yb, -ya      # the canvas y axis points up
    x0, y0, x1, y1 = allowed_area(L)
    tol = L.EXTENT_TOLERANCE       # TikZ leaves line widths out of the bounding box
    print(f"extent: x {left:.1f}..{right:.1f} mm, y {top:.1f}..{bottom:.1f} mm from the top "
          f"(allowed x {x0}..{x1}, y {y0}..{y1})")
    if left < x0 + tol or right > x1 - tol or top < y0 + tol or bottom > y1 - tol:
        sys.exit("error: the drawing enters a keep-out zone")


def trim_rail(r: Rail):
    """Shorten rail verticals and connectors to the junctions they actually serve."""
    pts = list(r.attach)
    # connectors keep the verticals they join; verticals keep the connectors they meet
    verts = [list(v) for v in r.verticals]
    cons = [list(c) for c in r.connectors]
    used_v = [[] for _ in verts]
    for k, (x, ya, yb) in enumerate(verts):
        used_v[k] = [y for (px, y) in pts if abs(px - x) < 1e-6 and ya - 1e-6 <= y <= yb + 1e-6]
    used_c = [[] for _ in cons]
    changed = True
    while changed:
        changed = False
        for ci, (y, xa, xb) in enumerate(cons):
            for k, (x, ya, yb) in enumerate(verts):
                if xa - 1e-6 <= x <= xb + 1e-6 and ya - 1e-6 <= y <= yb + 1e-6 and used_v[k]:
                    if x not in used_c[ci]:
                        used_c[ci].append(x)
                        changed = True
        for k, (x, ya, yb) in enumerate(verts):
            for ci, (y, xa, xb) in enumerate(cons):
                if len(used_c[ci]) >= 2 and xa - 1e-6 <= x <= xb + 1e-6 and y not in used_v[k] \
                        and ya - 1e-6 <= y <= yb + 1e-6 and x in used_c[ci]:
                    used_v[k].append(y)
                    changed = True
    r.verticals = [(x, min(u), max(u)) for (x, _, _), u in zip(verts, used_v) if u]
    r.connectors = [(y, min(u), max(u)) for (y, _, _), u in zip(cons, used_c) if len(u) >= 2]


def group_frames(tables, L, widths):
    out = []
    for gr in L.GROUPS:
        ts = [tables[n] for n in gr["tables"]]
        pad = L.GROUP_PAD
        x0 = min(t.x for t in ts) - pad
        y0 = gr.get("top", min(t.y for t in ts) - pad)
        x1 = max(t.x + t.w for t in ts) + pad
        y1 = max(t.y + t.h for t in ts) + pad
        if "box" in gr:
            x0, y0, x1, y1 = gr["box"]
        tab_w = widths[rf"\ErdGroup{{{gr['label']}}}"] + 3.2
        out.append({"label": gr["label"], "box": (x0, y0, x1, y1),
                    "tab": (x0, y0 - L.TAB_H, x0 + tab_w, y0)})
    return out


# --------------------------------------------------------------------------- TikZ

def f(v):
    return f"{v:.2f}".rstrip("0").rstrip(".")


def P(p):
    return f"({f(p[0])},{f(p[1])})"


def segments(points):
    """Axis-parallel segments of a polyline as (x0, y0, x1, y1)."""
    return [(a[0], a[1], b[0], b[1]) for a, b in zip(points, points[1:]) if a != b]


def crossing(s1, s2):
    """Interior crossing point of two perpendicular segments, or None."""
    h1 = abs(s1[1] - s1[3]) < 1e-6
    h2 = abs(s2[1] - s2[3]) < 1e-6
    if h1 == h2:
        return None
    hs, vs = (s1, s2) if h1 else (s2, s1)
    y, x = hs[1], vs[0]
    eps = 0.05
    if min(hs[0], hs[2]) + eps < x < max(hs[0], hs[2]) - eps and \
            min(vs[1], vs[3]) + eps < y < max(vs[1], vs[3]) - eps:
        return x, y
    return None


def allowed_area(L):
    """Rectangle (x0, y0, x1, y1) outside of which nothing may be drawn."""
    return (L.SIDE_MARGIN, L.KEEP_TOP, L.PAGE[0] - L.SIDE_MARGIN, L.PAGE[1] - L.KEEP_BOTTOM)


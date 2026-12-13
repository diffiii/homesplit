"""Hand-tuned layout of the database diagram (all values in mm, y grows downwards).

Only geometry lives here; tables, columns and foreign keys come from the database.
The drawing is laid out on a page 1/SCALE times larger than A3 and scaled down to A3.
"""

SCALE = 0.86
PAGE = (420 / SCALE, 297 / SCALE)
MARGIN = 15                # routing grid extent
# Keep-out zones: the report puts the appendix title above 24 mm from the top and the
# page number below 18 mm from the bottom of the A3 page. The build fails if anything
# is drawn there.
KEEP_TOP = 24 / SCALE
KEEP_BOTTOM = 18 / SCALE
SIDE_MARGIN = 12 / SCALE
EXTENT_TOLERANCE = 0.5     # line widths are not part of the measured extent
GRID_TOP = 1.0             # thin lines may run this far below the top keep-out zone

# class (table) geometry
ROW_H = 3.3
HEAD_H = 7.6               # «table» and the table name
BODY_PAD = 0.7
PAD_X = 1.5

# routing
TRACK = 1.75               # spacing of the routing tracks
MIN_SEP = 1.5              # minimum distance between parallel lines
STUB = 4.6                 # straight end at a table (diamond and multiplicity)
RAIL_STUB = 3.5            # straight end at a trunk
RAIL_SEP = 4.0             # lines running along a trunk keep this distance
RAIL_SYMBOL_CLEAR = 3.0    # no line crosses a branch this close to its trunk
CLEAR = 1.2                # lines keep this distance from table tops and bottoms
SYMBOL_CLEAR = 1.0         # vertical lines keep this distance from the end of STUB
COST = {"bend": 8.0, "cross": 6.0, "cross_rail": 3.0, "opposite_sep": 3.0, "in_group": 3.0}

# sides of the table where a line starts (SIDES) or ends (TARGET_SIDES), by constraint name
SIDES = {"receipts_suggested_category_id_expense_categories_id_fk": "left",
         "member_user_id_user_id_fk": "left"}
TARGET_SIDES = {"receipts_suggested_category_id_expense_categories_id_fk": "right",
                "receipts_expense_id_expenses_id_fk": "right",
                "expense_splits_expense_fk": "right"}
CORRIDORS = {}
EXTRA_X = []
# routed first, before the short lines take the free tracks
ORDER = ["household_membership_history_organization_id_organization_id_fk",
         "expenses_category_fk", "receipts_suggested_category_id_expense_categories_id_fk",
         "receipts_expense_id_expenses_id_fk", "expense_splits_expense_fk"]

# drawing
LINE_W = 0.5               # pt
RAIL_W = 1.1               # pt, trunks
DIAMOND_LEN = 3.0
DIAMOND_HALF = 0.95
GROUP_PAD = 7.0
FRAME_CLEAR = 0.7          # lines keep this distance from package frames
TAB_H = 4.6
CROSS_GAP = 0.55

COLORS = {
    "umlline": "3A3A3A",
    "umltree": "1F3A70",
    "umluser": "2F6B3A",
    "umlhmh": "8A4B12",
    "umlbox": "2B2B2B",
    "umlhead": "E9ECF0",
    "umlkey": "8C2F23",
    "umltype": "5A5A5A",
    "umlgroupfill": "F5F6F8",
    "umlgroupline": "AEB6C1",
    "umlgrouptab": "E4E8ED",
    "umlmult": "1A1A1A",
}

# Columns of tables: gap (mm) to the previous column, width (None: as needed), y of the
# first table and (table, gap above it, "@y" for an absolute position or "+table:gap"
# for a position below another table).
TOP = 50
COLUMNS = [
    {"gap": 0, "x": 30, "w": None, "y": TOP, "tables": [
        ("session", 0), ("account", 4), ("user", 4), ("friend_requests", 4),
        ("friendships", 4), ("verification", 4)]},
    {"gap": 26, "w": None, "y": TOP, "tables": [
        ("organization", 0), ("household_membership_history", 4), ("member", 4),
        ("invitation", 4), ("household_features", 4), ("ai_usage", 4)]},
    {"gap": 44, "w": None, "y": TOP, "tables": [
        ("expense_categories", 0), ("expenses", 4), ("settlements", 4),
        ("chores", "+settlements:23")]},
    {"gap": 32, "w": None, "y": TOP, "tables": [
        ("expense_payers", "@84"), ("expense_allocation_participants", 4),
        ("expense_splits", 4), ("shopping_items", "+settlements:23")]},
    {"gap": 36, "w": None, "y": TOP, "tables": [
        ("storage_object_deletions", 0), ("attachments", 4), ("expense_attachments", 4),
        ("receipts", 4), ("receipt_items", 4), ("receipt_item_assignments", 4)]},
]

# the same packages as in the class diagram
GROUPS = [
    {"label": "Konta i~znajomi", "tables": ["user", "session", "account", "verification",
                                            "friend_requests", "friendships"]},
    {"label": "Gospodarstwa", "tables": ["organization", "household_membership_history", "member",
                                         "invitation", "household_features", "ai_usage"]},
    {"label": "Wydatki i~rozliczenia", "tables": ["expense_categories", "expenses", "expense_payers",
                                                  "expense_allocation_participants",
                                                  "expense_splits", "settlements"]},
    {"label": "Pliki i~paragony", "tables": ["storage_object_deletions", "attachments",
                                             "expense_attachments", "receipts", "receipt_items",
                                             "receipt_item_assignments"]},
    {"label": "Obowiązki i~zakupy", "tables": ["chores", "shopping_items"]},
]

# Trunks shared by the lines to the three most referenced keys (UML shared target style):
# organization.id (compositions), user.id (associations of the person columns) and
# household_membership_history.user_id (composite keys of the person columns).
# Verticals: (gap right of column n, offset from the middle of the gap, y from, y to);
# "right:n" is measured from the right edge of column n. A person column has two keys
# (user and household_membership_history), so their branches leave from opposite sides
# ("sides": column index -> side).
T_USER, T_ORG, T_HMH_BOTTOM = 30.5, 35, 292
TREES = [
    {"key": "organization.id", "color": "umltree", "composition": True,
     "v": [("after:1", -3, T_ORG, 300), ("after:3", -5, T_ORG, 300)], "h": [T_ORG],
     "sides": {1: "right", 2: "left", 3: "right", 4: "left"}},
    {"key": "user.id", "color": "umluser", "only_associations": True,
     "v": [("after:0", 0, T_USER, 300), ("after:1", 8, T_USER, 300), ("after:3", 5, T_USER, 300)],
     "h": [T_USER], "sides": {1: "left", 2: "left", 3: "right", 4: "left"}},
    {"key": "household_membership_history.user_id", "color": "umlhmh",
     "v": [("after:1", -12, 60, T_HMH_BOTTOM), ("after:2", 0, 60, T_HMH_BOTTOM),
           ("right:4", 13, 60, T_HMH_BOTTOM)],
     "h": [T_HMH_BOTTOM], "sides": {2: "right", 3: "left", 4: "right"}},
]

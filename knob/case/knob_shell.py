#!/usr/bin/env python3
"""OR Box Knob - battery puck back shell, concept v0 (review only, nothing printed).
Frame: Z up = stack axis. Z=0 is the table. Module front (screen) faces +Z.
Module STEP (y up the stack, z toward viewer) maps to shell frame (X,Y,Z)=(x,-z,y).
USB-C port faces +Y. Run:  venv/bin/python knob_shell.py [--cell 103040|503040|803040] [--previews]
All dimensions mm. UNVERIFIED items are marked in MEASUREMENTS.md.
"""
import math, os, sys
import cadquery as cq

# ---------------- parameters ----------------
CELLS = {"103040": (40, 30, 10), "503040": (40, 30, 5), "803040": (40, 30, 8)}   # L, W, T
cell_name = "103040"
for i, a in enumerate(sys.argv):
    if a == "--cell": cell_name = sys.argv[i + 1]
cell_L, cell_W, cell_T = CELLS[cell_name]
pocket_L, pocket_W = cell_L + 2.0, cell_W + 2.0      # 42 x 32 (long axis along Y, leads exit +Y)
pocket_T = cell_T + 1.0                              # 11 for 103040
pocket_yc = -3.0                                     # pocket centre Y (keeps cell clear of J8 plug zone)
rib_t, rib_h = 2.0, 8.0                              # cell guide ribs
proto = 1.0                                          # plate-rear protrusions (measured 1.0)
disc_r, disc_h = 30.0, 7.0                           # module disc R30, y -7.7..-0.7
seat_clear = 0.4
R_seat = disc_r + seat_clear                         # 30.4 bore for module disc
wall = 2.4
R_out = R_seat + wall                                # 32.8 -> OD 65.6
R_led = 28.4                                         # cavity radius under plate (ledge R28.4..30.4)
floor_t = 3.2
recess_d, recess_h = 46.0, 1.0                       # bumper recess (floor left = 2.2)
Z_seat = floor_t + pocket_T + proto                  # plate rear face height (15.2)
rim_over = 1.5
Z_top = Z_seat + disc_h + rim_over                   # 23.7
hook_in, hook_over = 0.4, 0.4                        # snap: hook inner R = disc_r - hook_in
usb_x, usb_w, usb_h, usb_cham = 0.0, 12.5, 6.0, 1.0
usb_zc = Z_seat + 4.0                                # port centre: y=-3.7 -> 4.0 above plate rear
lug = True                                           # lanyard lug at -Y
lightpipe = False                                    # LED sits behind the opaque plate - cosmetic only

def cyl(r, z0, h): return cq.Workplane("XY").workplane(offset=z0).circle(r).extrude(h)
def box(cx, cy, z0, sx, sy, h):
    return cq.Workplane("XY").box(sx, sy, h, centered=(True, True, False)).translate((cx, cy, z0))
def wedge(a1, a2, r, z0, h):
    n = max(2, int((a2 - a1) / 4)); pts = [(0, 0)]
    for k in range(n + 1):
        a = math.radians(a1 + (a2 - a1) * k / n); pts.append((r * math.cos(a), r * math.sin(a)))
    return cq.Workplane("XY").polyline(pts).close().extrude(h).translate((0, 0, z0))
def rwire(cx, y, cz, w, h):
    p = [cq.Vector(cx - w / 2, y, cz - h / 2), cq.Vector(cx + w / 2, y, cz - h / 2),
         cq.Vector(cx + w / 2, y, cz + h / 2), cq.Vector(cx - w / 2, y, cz + h / 2)]
    return cq.Wire.makePolygon(p + [p[0]])

def build():
    b = cyl(R_out, 0, Z_top)
    b = b.faces(">Z").edges().fillet(0.6).faces("<Z").edges().fillet(2.0)    # smooth, wipeable
    if lug:
        l = box(0, -(R_out + 2.0), 0, 10, 8.5, 4.5).edges("|Z").fillet(2.0)
        b = b.union(l)
    b = b.cut(cyl(R_seat, Z_seat, Z_top))                                    # module seat bore
    b = b.cut(cyl(R_led, floor_t, Z_seat - floor_t + 0.01))                  # cavity under plate
    # hook ring (snap lip over disc front edge), revolved profile
    zh = Z_seat + disc_h + 0.1
    prof = [(R_seat + 0.2, zh), (disc_r - hook_in, zh), (disc_r - hook_in, zh + 0.6),
            (R_seat, Z_top), (R_seat + 0.2, Z_top)]
    hook = cq.Workplane("XZ").polyline(prof).close().revolve(360, (0, 0, 0), (0, 1, 0))
    b = b.union(hook)
    # cell pocket (cut into floor/ledge) with guide ribs
    pocket = box(0, pocket_yc, floor_t, pocket_W, pocket_L, pocket_T)
    b = b.cut(pocket)
    ribs = box(0, pocket_yc, floor_t, pocket_W + 2 * rib_t, pocket_L + 2 * rib_t, rib_h).cut(
        box(0, pocket_yc, floor_t - 0.1, pocket_W, pocket_L, rib_h + 0.2))
    ribs = ribs.intersect(cyl(R_out - 0.5, 0, Z_top))
    ribs = ribs.cut(box(-8, pocket_yc + pocket_L / 2 + rib_t / 2, floor_t - 0.1, 16, rib_t + 0.2, rib_h + 0.2))  # wire window +Y
    b = b.union(ribs)
    # strap slots (hook-and-loop strap, 2.5 wide) through floor+rib on both long sides
    for sx in (-1, 1):
        b = b.cut(box(sx * (pocket_W / 2 + 0.5), pocket_yc, -0.1, 2.5, 10, floor_t + rib_h + 0.2))
    # ledge notches clearing the 0.7 mm connector blocks that stand proud of the plate (B at 129 deg, C at 232 deg)
    for a1, a2 in ((120, 138), (224, 240)):
        b = b.cut(wedge(a1, a2, 40, Z_seat - 1.6, 1.7).intersect(cyl(R_seat, Z_seat - 1.6, 1.7)))
    # flex slits making 4 snap tabs
    for ang in (30, 150, 210, 330):
        s = box(31.5, 0, Z_seat, 6.0, 1.4, Z_top - Z_seat + 1).rotate((0, 0, 0), (0, 0, 1), ang)
        b = b.cut(s)
    # USB-C opening with 45 deg chamfer (loft), +Y side
    y0, y1 = R_out - 1.0, R_out + 1.5
    loft = cq.Solid.makeLoft([rwire(usb_x, y0, usb_zc, usb_w, usb_h),
                              rwire(usb_x, y1, usb_zc, usb_w + 2 * (y1 - y0), usb_h + 2 * (y1 - y0))])
    inner = box(usb_x, R_seat + 3, usb_zc - usb_h / 2, usb_w, 10, usb_h)
    b = b.cut(inner).cut(cq.Workplane("XY").add(loft))
    if lightpipe:
        lp = cq.Workplane("YZ").center(0, Z_seat + 5.7).circle(1.2).extrude(40).rotate((0, 0, 0), (0, 0, 1), 139)
        b = b.cut(lp)
    # bumper recess
    b = b.cut(cyl(recess_d / 2, -0.01, recess_h + 0.01))
    # lanyard hole
    if lug:
        b = b.cut(cq.Workplane("XY").workplane(offset=-0.1).center(0, -(R_out + 2.6)).circle(1.75).extrude(5))
    return b

def module_placed():
    from cadquery import importers
    m = importers.importStep(os.path.expanduser("~/crowpanel/elecrow146/3D file/1.46_Rotary_Display_asm_1_asm.stp"))
    c = cq.Compound.makeCompound(m.solids().vals())
    return c.rotate((0, 0, 0), (1, 0, 0), 90).translate((0, 0, Z_seat + 7.7))

if __name__ == "__main__":
    out = os.path.expanduser("~/crowpanel/case/out"); os.makedirs(out, exist_ok=True)
    shell = build(); s = shell.val()
    tag = "" if cell_name == "103040" else "_" + cell_name
    cq.exporters.export(shell, f"{out}/knob_shell{tag}.stl", tolerance=0.02, angularTolerance=0.1)
    cq.exporters.export(shell, f"{out}/knob_shell{tag}.step")
    bb = s.BoundingBox()
    print(f"cell {cell_name}  valid={s.isValid()} solids={len(shell.solids().vals())} vol={s.Volume()/1000:.2f} cm3")
    print(f"bbox x {bb.xmin:.1f}..{bb.xmax:.1f} y {bb.ymin:.1f}..{bb.ymax:.1f} z {bb.zmin:.1f}..{bb.zmax:.1f}")
    print(f"OD {2*R_out:.1f}  Z_seat {Z_seat:.1f}  Z_top {Z_top:.1f}  added height below plate {Z_seat:.1f}  module top Z {Z_seat+28.3:.1f}")
    if "--interf" in sys.argv:
        mod = module_placed()
        # per-solid interference
        from cadquery import importers
        for i, so in enumerate(mod.Solids()):
            v = s.intersect(so).Volume()
            if v > 0.01: print(f"  interference: module solid {i} vol {v:.2f} mm3 bbox z {so.BoundingBox().zmin:.1f}..{so.BoundingBox().zmax:.1f}")
        print("interference check done")

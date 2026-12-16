import os, sys
sys.argv=[sys.argv[0]]
import cadquery as cq, numpy as np, trimesh
import knob_shell as K
from render_lib import draw, step_mesh
out=os.path.expanduser("~/crowpanel/case/out")
shell=K.build(); sv=shell.val()
sm=step_mesh([sv],tol=0.08)
col=(0.35,0.62,0.78)
draw([(sm,col)],f"{out}/preview_iso.png",elev=28,azim=-55,title="knob_shell v0 - isometric (USB-C opening faces +Y, right-rear)")
draw([(sm,col)],f"{out}/preview_bottom.png",elev=-89,azim=-90,title="knob_shell v0 - bottom (bumper recess, strap slots, lanyard lug)")
cut=cq.Workplane("XY").box(100,100,100,centered=(False,True,False)).translate((0,0,-10))
sec=step_mesh([shell.cut(cut).val()],tol=0.08)
draw([(sec,col)],f"{out}/preview_section.png",elev=14,azim=0,title="knob_shell v0 - section at X=0, viewed from +X (USB side at right)")
mod=K.module_placed()
mm=step_mesh(mod.Solids(),tol=0.2)
draw([(sm,col),(mm,(0.75,0.75,0.78))],f"{out}/preview_assembly.png",elev=22,azim=-55,title="knob on shell (assembly, STEP module placed on top)",size=8)
mm2=mm.copy(); keep=mm2.triangles_center[:,0]<=0.0
mm2.update_faces(keep); mm2.remove_unreferenced_vertices()
draw([(sec,col),(mm2,(0.75,0.75,0.78))],f"{out}/preview_assembly_section.png",elev=10,azim=0,title="assembly section at X=0 from +X",size=8)
print("done")

import cadquery as cq
from cadquery import importers
d="/home/vinay/crowpanel/elecrow146/3D file/"
A=importers.importStep(d+"1.46_Rotary_Display_asm_1_asm.stp").solids().vals()
s=A[0]
import math
y=-4.6
while y<20.7:
    slab=cq.Solid.makeBox(100,0.2,100,pnt=cq.Vector(-50,y,-50))
    r=s.intersect(slab)
    bb=r.BoundingBox()
    # max radius & min radius from vertices
    pts=[(v.X,v.Z) for v in r.Vertices()]
    rr=[math.hypot(x,z) for x,z in pts] or [0]
    print("y=%.1f vol/0.2=%.0f mm2  bbx %.1f..%.1f  rmax %.1f"%(y,r.Volume()/0.2,bb.xmin,bb.xmax,max(rr)))
    y+=1.5

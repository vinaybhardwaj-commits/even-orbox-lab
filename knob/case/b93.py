import cadquery as cq, math
from cadquery import importers
d="/home/vinay/crowpanel/elecrow146/3D file/"
A=importers.importStep(d+"1.46_Rotary_Display_asm_1_asm.stp").solids().vals()
B=importers.importStep(d+"CrowPanel 1.46inch-HMI ESP32 Rotary Display(Base Plate).stp").solids().vals()
print("A solids with ymin<-6:")
for i,s in enumerate(A):
    b=s.BoundingBox()
    if b.ymin<-6.5: print(i,"y %.2f..%.2f"%(b.ymin,b.ymax),"x %.1f..%.1f z %.1f..%.1f"%(b.xmin,b.xmax,b.zmin,b.zmax),"vol %.1f"%s.Volume())
s=B[93]; bb=s.BoundingBox(); print("B93 y %.2f..%.2f"%(bb.ymin,bb.ymax))
for y in [-21.5,-20,-18,-15,-12,-9,-7,-5,-3,0,3,6,8,9]:
    slab=cq.Solid.makeBox(100,0.2,100,pnt=cq.Vector(-50,y,-50)); r=s.intersect(slab)
    b=r.BoundingBox(); print("y=%5.1f area %.0f  bbx %.1f..%.1f bbz %.1f..%.1f"%(y,r.Volume()/0.2,b.xmin,b.xmax,b.zmin,b.zmax))
# probe wall along rays at y=-15 : find solid extents along x at z=0 and along z at x=0
for y in (-15,-6):
  for (name,box) in (("x@z0",(100,0.2,0.2,-50,y,-0.1)),("z@x0",(0.2,0.2,100,-0.1,y,-50))):
    r=s.intersect(cq.Solid.makeBox(box[0],box[1],box[2],pnt=cq.Vector(*box[3:])))
    ivs=[]
    for so in r.Solids():
        b=so.BoundingBox(); ivs.append((round(b.xmin,1),round(b.xmax,1)) if name[0]=="x" else (round(b.zmin,1),round(b.zmax,1)))
    print(y,name,sorted(ivs))

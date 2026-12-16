import cadquery as cq
from cadquery import importers
from render_lib import *
d="/home/vinay/crowpanel/elecrow146/3D file/"
A=importers.importStep(d+"1.46_Rotary_Display_asm_1_asm.stp").solids().vals()
B=importers.importStep(d+"CrowPanel 1.46inch-HMI ESP32 Rotary Display(Base Plate).stp").solids().vals()
def R(m): # step Y(stack) -> plot z up: (x,y,z)->(x,-z,y)
    m=m.copy(); m.vertices=m.vertices[:,[0,2,1]]*np.array([1,-1,1]); return m
a=R(step_mesh(A)); b=R(step_mesh(B))
print("meshes",len(a.faces),len(b.faces))
draw([(a,(0.55,0.65,0.8))],"in_asm_back.png",elev=-35,azim=-60,title="assembly from back")
draw([(a,(0.55,0.65,0.8))],"in_asm_front.png",elev=30,azim=-60,title="assembly from front")
draw([(b,(0.8,0.6,0.5))],"in_base_back.png",elev=-35,azim=-60,title="base-plate file from back")
draw([(b,(0.8,0.6,0.5))],"in_base_front.png",elev=35,azim=-60,title="base-plate file from front")
